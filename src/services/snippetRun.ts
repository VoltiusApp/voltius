import { focusedWorkspaceWindow } from "@/stores/workspaceWindowScope";
import { useSessionStore } from "@/stores/sessionStore";
import { allConnections } from "@/stores/connectionStore";
import { useSnippetStore } from "@/stores/snippetStore";
import { broadcastSnippetInject, injectTargets } from "@/services/snippetInject";
import { buildDynamicContext, sharedInputsFor, resolveSnippetPayload, snippetTextFor, type SnippetPendingInject } from "@/services/snippetRunCore";
import { snippetScriptText } from "@/services/snippetSteps";
import { notifySnippets } from "@/services/snippetNotify";
import { targetBlock } from "@/services/snippetTargets";
import { sudoPasswordUse } from "@/services/sudoPassword";
import type { Snippet, TerminalSession } from "@/types";
import { refuseWhilePreviewing, snippetTarget } from "@/services/previewGuard";
import { isRunnableSession } from "@/utils/sessionType";

export { isRunnableSession };

/** The focused tab, when it can take an injection. No fallback to another tab:
 *  injecting into a terminal the user is not looking at is worse than nothing. */
export function getActiveRunnableSession(): TerminalSession | null {
  const { sessions, activeSessionId } = useSessionStore.getState();
  const s = sessions.find((x) => x.id === activeSessionId);
  return s && isRunnableSession(s) ? s : null;
}

export interface RunOpts {
  /** Called when the snippet has unfilled user variables; the surface shows a modal. */
  onNeedVars: (pending: SnippetPendingInject) => void;
}

/**
 * Resolve and inject a snippet into the given connected sessions. When user
 * variables need input, defers to `onNeedVars` (which must eventually inject the
 * resolved text into `pending.sessionIds`). Returns true if at least one target
 * was injected or deferred.
 */
export async function runSnippetIntoSessions(
  snippet: Snippet, sessionIds: string[], execute: boolean, opts: RunOpts,
): Promise<boolean> {
  if (refuseWhilePreviewing(snippetTarget(snippet.id))) return false;
  const windowId = focusedWorkspaceWindow()?.id ?? null;
  const all = useSessionStore.getState().sessions;
  const targets = sessionIds
    .map((id) => all.find((s) => s.id === id))
    .filter((s): s is TerminalSession => !!s && isRunnableSession(s));
  if (targets.length === 0) return false;

  const allConns = allConnections();
  const blocked = injectTargets(targets, true).map((s) => targetBlock(snippet, s.connectionId, allConns)).find(Boolean);
  if (blocked) {
    notifySnippets(blocked, "warning");
    return false;
  }

  if (sudoPasswordUse(snippet)) {
    useSnippetStore.getState().trackUsed(snippet.id);
    const { runSudoPasswordSnippet } = await import("@/services/sudoPasswordRun");
    await runSudoPasswordSnippet(snippet, targets, execute);
    return true;
  }

  const template = snippetScriptText(snippet);
  const r = resolveSnippetPayload(snippet, buildDynamicContext(targets[0], allConns, await sharedInputsFor(template, targets[0].id)));
  useSnippetStore.getState().trackUsed(snippet.id);

  if (r.missing.length > 0) {
    opts.onNeedVars({
      windowId,
      snippet, userVars: r.userVars, partialTemplate: r.partialTemplate,
      initialValues: r.initialValues, execute, sessionIds: targets.map((t) => t.id),
    });
    return true;
  }

  await broadcastSnippetInject(targets, snippetTextFor(template, r.initialValues, allConns), execute).catch(console.error);
  return true;
}

/**
 * Run a snippet into the active connected session (execute). `sessionId`
 * optionally targets a specific session. Variable snippets route through the
 * GLOBAL pending-inject modal (mounted in App.tsx).
 */
export function runSnippetIntoActiveSession(snippet: Snippet, sessionId?: string): boolean {
  if (refuseWhilePreviewing(snippetTarget(snippet.id))) return false;
  const sessions = useSessionStore.getState().sessions;
  const active = sessionId
    ? sessions.find((s) => s.id === sessionId && isRunnableSession(s))
    : getActiveRunnableSession();
  if (!active) return false;
  void runSnippetIntoSessions(snippet, [active.id], true, {
    onNeedVars: (p) => useSnippetStore.getState().setGlobalPendingInject(p),
  });
  return true;
}
