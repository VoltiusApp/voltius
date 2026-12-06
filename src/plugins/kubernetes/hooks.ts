import { useCallback, useEffect, useRef, useState } from "react";
import type { HostStreamHandle, PluginAPI } from "@/plugins/api";
import type { KubernetesPodRef } from "@/types";
import {
  CONTEXT_COMMAND,
  applyEvents,
  deleteCommand,
  failureOf,
  jsonObjectSplitter,
  lastLine,
  listCommand,
  logsCommand,
  parseList,
  watchCommand,
  type Failure,
  type Pod,
  type PodMap,
  type Scope,
  type WatchEvent,
} from "./kubectl";

const MAX_LIST_BYTES = 32 * 1024 * 1024;
const RETRY_MS = 10_000;
const WATCH_RESTART_MS = 1_000;
const RELIST_MS = 5 * 60_000;
const AGE_TICK_MS = 30_000;
const LOG_TAIL = 200;
const MAX_LOG_LINES = 2000;
const NOTICE_MS = 6000;

export type Load =
  | { kind: "loading" }
  | { kind: "ready"; pods: PodMap }
  | { kind: "error"; reason: Failure | "timedOut" | "tooLarge"; message: string };

/** One list, then a watch from that point. A periodic relist catches events lost between the two. */
export function usePods(api: PluginAPI, sessionId: string) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [scope, setScope] = useState<Scope>("cluster");
  const [context, setContext] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    let alive = true;
    api.host.exec(sessionId, CONTEXT_COMMAND, { timeoutMs: 10_000 }).then(
      (r) => alive && setContext(r.code === 0 ? r.stdout.trim() || null : null),
      () => alive && setContext(null),
    );
    return () => {
      alive = false;
    };
  }, [api, sessionId, generation]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), AGE_TICK_MS);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    let alive = true;
    let watch: HostStreamHandle | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let relistTimer: ReturnType<typeof setTimeout> | undefined;
    const fail = (reason: Extract<Load, { kind: "error" }>["reason"], message = "", retry = true) => {
      setLoad({ kind: "error", reason, message });
      if (retry) retryTimer = setTimeout(cycle, RETRY_MS);
    };

    const startWatch = () => {
      let batch: WatchEvent[] = [];
      const split = jsonObjectSplitter((text) => {
        try {
          batch.push(JSON.parse(text) as WatchEvent);
        } catch {
          // A malformed document only loses that one event; the next relist repairs it.
        }
      });
      const handle = api.host.stream(sessionId, watchCommand(scope), {
        onStdout: (chunk) => {
          split(chunk);
          if (batch.length === 0) return;
          const events = batch;
          batch = [];
          setLoad((prev) => (prev.kind === "ready" ? { kind: "ready", pods: applyEvents(prev.pods, events) } : prev));
        },
      });
      watch = handle;
      const restart = () => {
        if (alive && watch === handle) retryTimer = setTimeout(cycle, WATCH_RESTART_MS);
      };
      handle.done.then(restart, restart);
      relistTimer = setTimeout(() => handle.cancel(), RELIST_MS);
    };

    const cycle = async () => {
      clearTimeout(relistTimer);
      watch = null;
      let r;
      try {
        r = await api.host.exec(sessionId, listCommand(scope), { timeoutMs: 20_000, maxBytes: MAX_LIST_BYTES });
      } catch (e) {
        if (alive) fail("other", String(e));
        return;
      }
      if (!alive) return;
      if (r.timedOut) return fail("timedOut");
      if (r.truncated) return fail("tooLarge", "", false);
      if (r.code !== 0) {
        const reason = failureOf(r.code, r.stderr);
        if (reason === "forbidden" && scope === "cluster") return setScope("context");
        return fail(reason, lastLine(r.stderr || r.stdout));
      }
      try {
        setLoad({ kind: "ready", pods: parseList(r.stdout) });
      } catch (e) {
        return fail("other", String(e));
      }
      startWatch();
    };

    setLoad((prev) => (prev.kind === "ready" ? prev : { kind: "loading" }));
    void cycle();
    return () => {
      alive = false;
      clearTimeout(retryTimer);
      clearTimeout(relistTimer);
      watch?.cancel();
    };
  }, [api, sessionId, scope, generation]);

  const refresh = useCallback(() => setGeneration((g) => g + 1), []);
  return { load, scope, context, now, refresh };
}

export interface LogLine {
  id: number;
  text: string;
  err: boolean;
}

export function usePodLogs(api: PluginAPI, sessionId: string, ref: KubernetesPodRef, previous: boolean, enabled = true) {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [ended, setEnded] = useState<"ended" | { error: string } | null>(null);
  const nextId = useRef(0);
  const { namespace, pod, container } = ref;

  useEffect(() => {
    if (!enabled) return;
    setLines([]);
    setEnded(null);
    const push = (chunk: string, err: boolean) => {
      const parts = chunk.split("\n");
      if (parts[parts.length - 1] === "") parts.pop();
      setLines((prev) => {
        const next = prev.concat(parts.map((text) => ({ id: nextId.current++, text, err })));
        return next.length > MAX_LOG_LINES ? next.slice(next.length - MAX_LOG_LINES) : next;
      });
    };
    let handle: HostStreamHandle;
    try {
      handle = api.host.stream(sessionId, logsCommand({ namespace, pod, container }, LOG_TAIL, previous), {
        onStdout: (c) => push(c, false),
        onStderr: (c) => push(c, true),
      });
    } catch (e) {
      setEnded({ error: String(e) });
      return;
    }
    handle.done.then(
      (r) => !r.cancelled && setEnded("ended"),
      (e) => setEnded({ error: String(e) }),
    );
    return () => handle.cancel();
  }, [api, sessionId, namespace, pod, container, previous, enabled]);

  return { lines, ended };
}

export function useFollowScroll<E extends HTMLElement>(content: unknown) {
  const ref = useRef<E>(null);
  const follow = useRef(true);
  useEffect(() => {
    const el = ref.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [content]);
  const onScroll = useCallback(() => {
    const el = ref.current;
    if (el) follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 20;
  }, []);
  return { ref, onScroll };
}

export function usePodActions(api: PluginAPI, sessionId: string, t: PluginAPI["i18n"]["t"], afterShell: () => void) {
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Pod | null>(null);

  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(id);
  }, [notice]);

  const openShell = (pod: Pod, container: string) => {
    setNotice(null);
    api.kubernetes.exec
      .open(sessionId, { namespace: pod.namespace, pod: pod.name, container })
      .then(afterShell, (e) => setNotice(t("shellFailed", { error: String(e) })));
  };

  const remove = async () => {
    const pod = confirm;
    setConfirm(null);
    if (!pod) return;
    try {
      const r = await api.host.exec(sessionId, deleteCommand(pod.namespace, pod.name), { timeoutMs: 30_000 });
      setNotice(r.code === 0 ? t("deleted", { name: pod.name }) : t("deleteFailed", { error: lastLine(r.stderr || r.stdout) || t("noOutput") }));
    } catch (e) {
      setNotice(t("deleteFailed", { error: String(e) }));
    }
  };

  return { notice, confirm, setConfirm, openShell, remove };
}
