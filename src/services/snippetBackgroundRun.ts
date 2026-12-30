import i18n from "@/i18n";
import { Channel, invoke } from "@/lib/invoke";
import { cancelConnect, withConnectPrompts } from "@/services/authPrompt";
import { notifySnippets } from "@/services/snippetNotify";
import type { HeadlessRun } from "@/services/snippetSequence";
import { dialAsLastHop } from "@/services/sftpTarget";
import { appendOutput, isRunning, useSnippetRunStore, type HostRun } from "@/stores/snippetRunStore";
import type { Connection, Snippet } from "@/types";
import { assertNotAborted } from "@/utils/abort";
import { envPairs } from "@/utils/envPairs";

const FLUSH_MS = 100;

/** By the id of the host run, for as long as it goes. */
const stops = new Map<string, AbortController>();

/** Runs `command` on `conn` with no terminal and no input; resolves to its exit status, if any. */
async function runCommand(conn: Connection, runId: string, command: string, signal: AbortSignal, onText: (text: string) => void): Promise<number | null> {
  const dial = await dialAsLastHop(conn, `ssh-step-${runId}`);
  assertNotAborted(signal);
  const decoder = new TextDecoder();
  let pending = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (pending) onText(pending);
    pending = "";
  };
  const onOutput = new Channel<ArrayBuffer>((chunk) => {
    pending += decoder.decode(chunk, { stream: true });
    timer ??= setTimeout(flush, FLUSH_MS);
  });
  try {
    return await withConnectPrompts("ssh-auth-prompt", runId, conn, false, () =>
      invoke<number | null>("ssh_run_command", { runId, ...dial, envVars: envPairs(conn), command, onOutput }));
  } finally {
    pending += decoder.decode();
    flush();
  }
}

export function backgroundRun(snippet: Snippet): HeadlessRun {
  const store = useSnippetRunStore.getState;
  // Kept here, as the store may already hold a newer run of the same snippet.
  const started = new Map<string, { id: string; signal: AbortSignal }>();
  const patch = (id: string, change: (host: HostRun) => Partial<HostRun>) => store().patchHost(snippet.id, id, change);

  return {
    start(hosts) {
      // Again, as another run may have started while this one asked for its variables.
      if (showIfRunning(snippet.id)) return false;
      const runs = hosts.map((connection): HostRun => ({ id: crypto.randomUUID(), connection, status: "running", output: "", cut: false }));
      for (const { id, connection } of runs) {
        const stop = new AbortController();
        stops.set(id, stop);
        started.set(connection.id, { id, signal: stop.signal });
      }
      store().begin({ snippetId: snippet.id, name: snippet.name, hosts: runs });
      return true;
    },
    signal: (host) => started.get(host.id)?.signal,
    async script(host, content) {
      const run = started.get(host.id);
      if (!run) return;
      assertNotAborted(run.signal);
      const code = await runCommand(host, run.id, content, run.signal, (text) => patch(run.id, appendOutput(text)));
      if (code !== 0) throw new Error(code === null ? i18n.t("snippets.runs.noExitCode") : i18n.t("snippets.runs.exitCode", { code }));
    },
    settled(host, error) {
      const run = started.get(host.id);
      if (!run) return;
      stops.delete(run.id);
      patch(run.id, ({ status }) => (status === "running" ? { status: error ? "failed" : "done", error } : {}));
    },
    report() {
      const { runs, shownId, show } = store();
      const ids = new Set([...started.values()].map((run) => run.id));
      const hosts = runs[snippet.id]?.hosts.filter((h) => ids.has(h.id)) ?? [];
      if (shownId === snippet.id || hosts.every((h) => h.status === "stopped")) return;
      const failed = hosts.filter((h) => h.status === "failed").length;
      notifySnippets(
        failed > 0 ? i18n.t("snippets.runs.toastFailed", { name: snippet.name, count: failed }) : i18n.t("snippets.runs.toastDone", { name: snippet.name }),
        failed > 0 ? "warning" : "success",
        8000,
        { label: i18n.t("snippets.runs.show"), onClick: () => show(snippet.id) },
      );
    },
  };
}

/** Shows the results of a run that is still going, instead of starting it twice. */
export function showIfRunning(snippetId: string): boolean {
  const { runs, show } = useSnippetRunStore.getState();
  if (!isRunning(runs[snippetId])) return false;
  show(snippetId);
  return true;
}

export function stopHostRun(snippetId: string, run: HostRun): void {
  if (run.status !== "running") return;
  useSnippetRunStore.getState().patchHost(snippetId, run.id, () => ({ status: "stopped" }));
  stops.get(run.id)?.abort();
  void cancelConnect(run.id).catch(() => {});
}
