import i18n from "@/i18n";
import { allConnections, findAnyConnection } from "@/stores/connectionStore";
import { inBroadcastSplit } from "@/stores/layoutStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useSnippetRecentStore } from "@/stores/snippetRecentStore";
import { useSnippetStore } from "@/stores/snippetStore";
import { interactionWindow, runInWindow } from "@/stores/workspaceWindowScope";
import { canConnect } from "@/services/permissionsFromStores";
import { refuseWhilePreviewing, snippetTarget } from "@/services/previewGuard";
import type { RunTarget } from "@/services/sftpTarget";
import { backgroundRun, showIfRunning } from "@/services/snippetBackgroundRun";
import { notifySnippets, reportSequenceResult, runSnippetSequence, type HeadlessRun } from "@/services/snippetSequence";
import { savedTargetHosts } from "@/services/snippetTargets";
import { shellState, sudoPasswordUse } from "@/services/sudoPassword";
import { runSudoPasswordSnippet } from "@/services/sudoPasswordRun";
import { surfaceSessions } from "@/services/tabActivation";
import type { Connection, Snippet } from "@/types";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { isRunnableSession } from "@/utils/sessionType";

const TABS_WITHOUT_ASKING = 10;

/** An open tab is reused only at its own host's prompt: elsewhere the text would reach another program or host. */
async function runTargets(hosts: Connection[]): Promise<RunTarget[]> {
  const { cursorAtPasswordPrompt, getCommandRegions, onFirstHost } = await import("@/hooks/useTerminal");
  const { sessions } = useSessionStore.getState();
  return hosts.map((connection) => {
    const tab = sessions.find((s) => s.connectionId === connection.id && isRunnableSession(s) && !inBroadcastSplit(s.id) && onFirstHost(s.id)
      && shellState(getCommandRegions(s.id), cursorAtPasswordPrompt(s.id)) === "prompt");
    return tab ? { kind: "session", sessionId: tab.id, sessionType: tab.type } : { kind: "connection", connection };
  });
}

/** The hosts as they are now: one may have been edited while the variables were filled in. */
function withoutTabs(hosts: Connection[]): RunTarget[] {
  return hosts.map((host) => ({ kind: "connection", connection: findAnyConnection(host.id) ?? host }));
}

export async function runOnSavedTargets(snippet: Snippet, execute: boolean): Promise<void> {
  if (refuseWhilePreviewing(snippetTarget(snippet.id))) return;
  const scope = interactionWindow();
  const saved = savedTargetHosts(snippet, allConnections());
  const allowed = await Promise.all(saved.map((c) => canConnect(c.vault_id, c.id)));
  const hosts = saved.filter((_, i) => allowed[i]);
  if (hosts.length === 0) return notifySnippets(i18n.t("snippets.targets.noneLeft"), "error");

  const start = async (targets: RunTarget[], headless?: HeadlessRun) => {
    useSnippetStore.getState().trackUsed(snippet.id);
    useSnippetRecentStore.getState().add({
      snippetId: snippet.id, execute, timestamp: Date.now(),
      targets: hosts.map((c) => ({ connectionId: c.id, connectionName: connectionDisplayName(c), sessionType: "ssh" })),
    });
    surfaceSessions(targets.flatMap((target) => (target.kind === "session" ? [target.sessionId] : [])), scope);
    const options = { execute, headless, retarget: async () => (headless ? withoutTabs(hosts) : runTargets(hosts)) };
    const result = await runSnippetSequence(snippet, targets, useSnippetStore.getState().enqueuePendingSequence, undefined, options);
    if (result !== "prompting") reportSequenceResult(result);
  };

  if (sudoPasswordUse(snippet)) {
    const ids = new Set(hosts.map((c) => c.id));
    const open = useSessionStore.getState().sessions.filter((s) => ids.has(s.connectionId) && isRunnableSession(s));
    if (open.length === 0) return notifySnippets(i18n.t("terminal.shared.noActiveSession"), "warning");
    // The prompt can be that of an ssh to another host.
    const { isTerminalShown, onFirstHost } = await import("@/hooks/useTerminal");
    return runSudoPasswordSnippet(snippet, open, execute, (id) => !isTerminalShown(id) || !onFirstHost(id));
  }

  if (execute && snippet.targets?.background) {
    if (showIfRunning(snippet.id)) return;
    return start(withoutTabs(hosts), backgroundRun(snippet));
  }

  const targets = await runTargets(hosts);
  const newTabs = targets.filter((target) => target.kind === "connection").length;
  const startThere = (picked: RunTarget[]) => runInWindow(scope, () => start(picked));
  if (newTabs <= TABS_WITHOUT_ASKING) return startThere(targets);
  notifySnippets(i18n.t("snippets.targets.manyTabs", { count: newTabs }), "warning", 15000, {
    label: i18n.t(execute ? "snippets.card.execute" : "snippets.card.insert"),
    onClick: () => void runTargets(hosts).then(startThere),
  });
}
