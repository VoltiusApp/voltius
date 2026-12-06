import type { KubernetesPodRef } from "@/types";
import { checkedPodRef } from "@/utils/kubernetesNames";

export type Scope = "cluster" | "context";

export const CONTEXT_COMMAND = "kubectl config current-context";

const where = (scope: Scope) => (scope === "cluster" ? " --all-namespaces" : "");

export function listCommand(scope: Scope): string {
  return `kubectl get pods${where(scope)} --output=json --request-timeout=15s`;
}

export function watchCommand(scope: Scope): string {
  return `kubectl get pods${where(scope)} --output=json --watch-only --output-watch-events`;
}

export function logsCommand(ref: KubernetesPodRef, tail: number, previous: boolean): string {
  const { namespace, pod, container } = checkedPodRef(ref);
  const lines = Math.max(0, Math.min(10_000, Math.floor(tail)));
  return `kubectl logs ${previous ? "--previous" : "--follow"} --tail=${lines} --namespace=${namespace} ${pod} --container=${container}`;
}

export function deleteCommand(namespace: string, pod: string): string {
  checkedPodRef({ namespace, pod });
  return `kubectl delete pod --namespace=${namespace} ${pod} --wait=false`;
}

export interface PodContainer {
  name: string;
  restarts: number;
  init: boolean;
}

export interface Pod {
  namespace: string;
  name: string;
  status: string;
  tone: "ok" | "pending" | "bad" | "done";
  ready: number;
  total: number;
  restarts: number;
  createdAt: string | null;
  node: string | null;
  containers: PodContainer[];
}

interface ContainerStatus {
  name?: string;
  ready?: boolean;
  restartCount?: number;
  state?: {
    waiting?: { reason?: string };
    running?: Record<string, unknown>;
    terminated?: { reason?: string; exitCode?: number; signal?: number };
  };
}

export interface RawPod {
  metadata?: { name?: string; namespace?: string; creationTimestamp?: string; deletionTimestamp?: string };
  spec?: { nodeName?: string; containers?: { name?: string }[]; initContainers?: { name?: string }[] };
  status?: { phase?: string; reason?: string; containerStatuses?: ContainerStatus[]; initContainerStatuses?: ContainerStatus[] };
}

function exitReason(t: { exitCode?: number; signal?: number }, prefix: string): string {
  return t.signal ? `${prefix}Signal:${t.signal}` : `${prefix}ExitCode:${t.exitCode ?? 0}`;
}

/** STATUS, READY and RESTARTS the way kubectl's pod printer derives them. */
function summarize(raw: RawPod, initTotal: number): { status: string; ready: number; restarts: number } {
  let status = raw.status?.reason || raw.status?.phase || "Unknown";
  let restarts = 0;
  let ready = 0;
  let initializing = false;

  const inits = raw.status?.initContainerStatuses ?? [];
  for (let i = 0; i < inits.length; i++) {
    const c = inits[i];
    restarts += c.restartCount ?? 0;
    const term = c.state?.terminated;
    const waiting = c.state?.waiting;
    if (term && (term.exitCode ?? 0) === 0 && !term.signal) continue;
    initializing = true;
    if (term) status = term.reason ? `Init:${term.reason}` : exitReason(term, "Init:");
    else if (waiting?.reason && waiting.reason !== "PodInitializing") status = `Init:${waiting.reason}`;
    else status = `Init:${i}/${initTotal}`;
    break;
  }

  if (!initializing) {
    restarts = 0;
    let running = false;
    const containers = raw.status?.containerStatuses ?? [];
    for (let i = containers.length - 1; i >= 0; i--) {
      const c = containers[i];
      restarts += c.restartCount ?? 0;
      const term = c.state?.terminated;
      if (c.state?.waiting?.reason) status = c.state.waiting.reason;
      else if (term?.reason) status = term.reason;
      else if (term) status = exitReason(term, "");
      else if (c.ready && c.state?.running) {
        running = true;
        ready++;
      }
    }
    if (status === "Completed" && running) status = "Running";
  }

  if (raw.metadata?.deletionTimestamp) status = raw.status?.reason === "NodeLost" ? "Unknown" : "Terminating";
  return { status, ready, restarts };
}

const PENDING = new Set(["Pending", "ContainerCreating", "PodInitializing", "Terminating"]);

function toneOf(status: string, ready: number, total: number): Pod["tone"] {
  if (status === "Completed" || status === "Succeeded") return "done";
  if (status === "Running") return ready === total ? "ok" : "pending";
  if (PENDING.has(status) || /^Init:\d+\/\d+$/.test(status)) return "pending";
  return "bad";
}

function containersOf(specs: { name?: string }[] | undefined, statuses: ContainerStatus[] | undefined, init: boolean): PodContainer[] {
  const restarts = new Map((statuses ?? []).map((s) => [s.name, s.restartCount ?? 0]));
  return (specs ?? [])
    .map((c) => c.name)
    .filter((name): name is string => !!name)
    .map((name) => ({ name, restarts: restarts.get(name) ?? 0, init }));
}

export function toPod(raw: RawPod): Pod | null {
  const name = raw.metadata?.name;
  const namespace = raw.metadata?.namespace;
  if (!name || !namespace) return null;
  const main = containersOf(raw.spec?.containers, raw.status?.containerStatuses, false);
  const init = containersOf(raw.spec?.initContainers, raw.status?.initContainerStatuses, true);
  const total = main.length || (raw.status?.containerStatuses ?? []).length;
  const { status, ready, restarts } = summarize(raw, init.length || (raw.status?.initContainerStatuses ?? []).length);
  return {
    namespace,
    name,
    status,
    tone: toneOf(status, ready, total),
    ready,
    total,
    restarts,
    createdAt: raw.metadata?.creationTimestamp ?? null,
    node: raw.spec?.nodeName ?? null,
    containers: [...init, ...main],
  };
}

export const podKey = (p: { namespace: string; name: string }) => `${p.namespace}/${p.name}`;

export type PodMap = ReadonlyMap<string, Pod>;

export function parseList(json: string): PodMap {
  const list = JSON.parse(json) as { items?: RawPod[] };
  const pods = new Map<string, Pod>();
  for (const raw of list.items ?? []) {
    const pod = toPod(raw);
    if (pod) pods.set(podKey(pod), pod);
  }
  return pods;
}

export interface WatchEvent {
  type?: string;
  object?: RawPod;
}

export function applyEvents(pods: PodMap, events: WatchEvent[]): PodMap {
  const next = new Map(pods);
  for (const event of events) {
    const pod = event.object && toPod(event.object);
    if (!pod) continue;
    if (event.type === "DELETED") next.delete(podKey(pod));
    else if (event.type === "ADDED" || event.type === "MODIFIED") next.set(podKey(pod), pod);
  }
  return next;
}

export function sortedPods(pods: PodMap): Pod[] {
  return [...pods.values()].sort((a, b) => a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name));
}

export function jsonObjectSplitter(onObject: (text: string) => void): (chunk: string) => void {
  let buffer = "";
  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;
  return (chunk) => {
    const offset = buffer.length;
    buffer += chunk;
    let consumed = 0;
    for (let i = offset; i < buffer.length; i++) {
      const c = buffer[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === "{") {
        if (depth++ === 0) start = i;
      } else if (c === "}" && depth > 0 && --depth === 0) {
        onObject(buffer.slice(start, i + 1));
        consumed = i + 1;
      }
    }
    if (depth === 0) buffer = "";
    else if (consumed > 0) {
      buffer = buffer.slice(start);
      start = 0;
    }
  };
}

/** kubectl's AGE column (its HumanDuration): 45s, 5m30s, 12m, 5h3m, 20h, 3d4h, 12d, 2y. */
export function age(createdAt: string | null, now: number): string {
  if (!createdAt) return "";
  const total = Math.floor((now - Date.parse(createdAt)) / 1000);
  if (Number.isNaN(total)) return "";
  const s = Math.max(0, total);
  const m = Math.floor(s / 60);
  const h = Math.floor(s / 3600);
  const d = Math.floor(h / 24);
  if (s < 120) return `${s}s`;
  if (m < 10) return s % 60 === 0 ? `${m}m` : `${m}m${s % 60}s`;
  if (m < 180) return `${m}m`;
  if (h < 8) return m % 60 === 0 ? `${h}h` : `${h}h${m % 60}m`;
  if (h < 48) return `${h}h`;
  if (h < 192) return h % 24 === 0 ? `${d}d` : `${d}d${h % 24}h`;
  if (h < 24 * 365 * 2) return `${d}d`;
  return `${Math.floor(d / 365)}y`;
}

export type Failure = "noKubectl" | "noCluster" | "forbidden" | "other";

export function failureOf(code: number | null, stderr: string): Failure {
  if (code === 127 || /kubectl'? is not recognized|kubectl: (command )?not found|command not found: kubectl|unknown command:? '?kubectl/i.test(stderr)) return "noKubectl";
  if (/\(Forbidden\)|is forbidden/i.test(stderr)) return "forbidden";
  if (/current-context is not set|no configuration has been provided|refused|Unable to connect to the server|couldn't get current server|deadline exceeded|i\/o timeout|no such host/i.test(stderr)) return "noCluster";
  return "other";
}

export function lastLine(text: string): string {
  const lines = text.trim().split("\n");
  return (lines[lines.length - 1] ?? "").slice(0, 500);
}
