import i18n from "@/i18n";
import { Channel, invoke } from "@/lib/invoke";
import { cancelConnect, withConnectPrompts } from "@/services/authPrompt";
import { notifySnippets } from "@/services/snippetNotify";
import type { HeadlessRun } from "@/services/snippetSequence";
import { dialAsLastHop } from "@/services/sftpTarget";
import { appendOutput, isRunning, useSnippetRunStore, type HostRun } from "@/stores/snippetRunStore";
import type { Connection, Snippet } from "@/types";

const FLUSH_MS = 100;

/** Runs `command` on `conn` with no terminal and no input; resolves to its exit status, if any. */
async function runCommand(conn: Connection, runId: string, command: string, stopped: () => boolean, onText: (text: string) => void): Promise<number | null> {
  const dial = await dialAsLastHop(conn, `ssh-step-${runId}`);
  if (stopped()) return null;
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
      invoke<number | null>("ssh_run_command", { runId, ...dial, command, onOutput }));
  } finally {
    pending += decoder.decode();
    flush();
  }
}

export function backgroundRun(snippet: Snippet): HeadlessRun {
  const store = useSnippetRunStore.getState;
  const hostRun = (host: Connection) => store().runs[snippet.id]?.hosts.find((h) => h.connection.id === host.id);
  const patch = (run: HostRun, change: (host: HostRun) => Partial<HostRun>) => store().patchHost(snippet.id, run.id, change);

  return {
    start: (hosts) => store().begin({
      snippetId: snippet.id,
      name: snippet.name,
      hosts: hosts.map((connection) => ({ id: crypto.randomUUID(), connection, status: "running", output: "", cut: false })),
    }),
    async script(host, content) {
      const run = hostRun(host);
      if (run?.status !== "running") return;
      const code = await runCommand(host, run.id, content, () => hostRun(host)?.status !== "running", (text) => patch(run, appendOutput(text)));
      if (code !== 0) throw new Error(code === null ? i18n.t("snippets.runs.noExitCode") : i18n.t("snippets.runs.exitCode", { code }));
    },
    settled(host, error) {
      const run = hostRun(host);
      if (run) patch(run, ({ status }) => (status === "running" ? { status: error ? "failed" : "done", error } : {}));
    },
    report() {
      const { runs, shownId, show } = store();
      if (shownId === snippet.id) return;
      const failed = runs[snippet.id]?.hosts.filter((h) => h.status === "failed").length ?? 0;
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
  void cancelConnect(run.id).catch(() => {});
}
