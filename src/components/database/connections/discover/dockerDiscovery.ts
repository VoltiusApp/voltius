// Runs the discovery command over a saved SSH host and saves chosen results.
import { invoke } from "@/lib/invoke";
import {
  classifyDockerFailure,
  discoveryCommand,
  failureDetail,
  parseInspect,
  type DiscoveredDatabase,
  type DockerFailure,
} from "@/lib/database/discovery";
import { saveConnection, type SavedConnection } from "@/lib/database/profiles";
import type { Environment } from "@/lib/database/types";
import { findAnyConnection } from "@/stores/connectionStore";
import type { DetailsWithMeta } from "../meta";
import { ensureSshSession } from "../openConnection";

const EXEC_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

interface HostExecResult {
  stdout: string;
  stderr: string;
  code: number | null;
  timedOut: boolean;
  truncated: boolean;
  cancelled: boolean;
}

export type DiscoveryFailure = DockerFailure | "timeout" | "tooLarge";

export class DockerDiscoveryError extends Error {
  readonly failure: DiscoveryFailure;
  readonly detail: string;
  constructor(failure: DiscoveryFailure, detail: string) {
    super(detail || failure);
    this.name = "DockerDiscoveryError";
    this.failure = failure;
    this.detail = detail;
  }
}

/** Folder suggestion when a container carries no Coolify project. */
export function hostFolderName(hostId: string): string {
  const host = findAnyConnection(hostId);
  return host?.name?.trim() || host?.host || hostId;
}

export function hostUser(hostId: string): string {
  return findAnyConnection(hostId)?.username ?? "";
}

/** Connects the SSH host in the background, then lists its database containers. */
export async function discoverDatabases(
  hostId: string,
  onStep: (step: "ssh" | "docker") => void,
): Promise<DiscoveredDatabase[]> {
  onStep("ssh");
  const sessionId = await ensureSshSession(hostId);
  onStep("docker");
  const result = await invoke<HostExecResult>("host_exec", {
    request: {
      execId: crypto.randomUUID(),
      sessionId,
      command: discoveryCommand(),
      stream: false,
      isRemote: true,
      localShell: null,
      stdin: null,
      timeoutMs: EXEC_TIMEOUT_MS,
      maxBytes: MAX_OUTPUT_BYTES,
    },
  });
  if (result.timedOut) throw new DockerDiscoveryError("timeout", "");
  if (result.truncated) throw new DockerDiscoveryError("tooLarge", "");
  if (result.code !== 0) {
    const failure = classifyDockerFailure(result.stderr, result.code);
    throw new DockerDiscoveryError(failure, failureDetail(result.stderr));
  }
  return parseInspect(result.stdout, hostFolderName(hostId));
}

export interface DiscoveryChoice {
  selected: boolean;
  name: string;
  environment: Environment;
  folder: string;
}

export function detailsForDiscovered(
  found: DiscoveredDatabase,
  choice: DiscoveryChoice,
  hostId: string,
): DetailsWithMeta | null {
  if (!found.engine) return null;
  const tags = found.coolify ? ["docker", "coolify"] : ["docker"];
  return {
    id: "",
    revision: 0,
    name: choice.name.trim() || found.name,
    // The SSH tunnel encrypts up to the host. TLS is only switched off when the
    // last hop (host → container) cannot leave that machine.
    profile: {
      engine: found.engine,
      host: found.host,
      port: found.port,
      database: found.database,
      user: found.user,
      tlsMode: found.trafficStaysOnHost ? "disable" : "require",
      disableTls: found.trafficStaysOnHost,
    },
    sshHost: hostId,
    identityId: null,
    sqliteFile: null,
    meta: { environment: choice.environment, color: "", readOnly: false, folder: choice.folder.trim(), tags },
  };
}

export interface SaveOutcome {
  saved: SavedConnection[];
  /** Container ids whose profile was saved. */
  savedIds: string[];
  failed: { name: string; error: string }[];
}

/** Saves each chosen container as a profile; passwords only when `storePasswords`. */
export async function saveDiscovered(
  items: { found: DiscoveredDatabase; choice: DiscoveryChoice }[],
  hostId: string,
  scope: string,
  storePasswords: boolean,
): Promise<SaveOutcome> {
  const outcome: SaveOutcome = { saved: [], savedIds: [], failed: [] };
  for (const { found, choice } of items) {
    const details = detailsForDiscovered(found, choice, hostId);
    if (!details) continue;
    const password = storePasswords && found.password ? found.password : "";
    try {
      const row = await saveConnection(
        scope,
        details,
        password ? { mode: "set", value: password } : { mode: "forget" },
        false,
        { mode: "forget" },
      );
      if (row) {
        outcome.saved = [...outcome.saved, row];
        outcome.savedIds = [...outcome.savedIds, found.containerId];
      }
    } catch (e) {
      outcome.failed = [...outcome.failed, { name: details.name, error: e instanceof Error ? e.message : String(e) }];
    }
  }
  return outcome;
}
