import { useSessionStore } from "@/stores/sessionStore";
import { useSnippetRecentStore, type RecentTarget } from "@/stores/snippetRecentStore";
import { broadcastSnippetInject } from "@/services/snippetInject";
import { isRunnableSession } from "@/services/snippetRun";
import { snippetTextFor, type SnippetPendingInject } from "@/services/snippetRunCore";
import { snippetScriptText } from "@/services/snippetSteps";
import { allConnections } from "@/stores/connectionStore";
import { recordableRecentTargets } from "@/services/snippetRecentTargets";

/**
 * Inject the answer to a snippet variable prompt into its target sessions and
 * record the run in recents.
 *
 * The prompt is answered from the global modal, which outlives whichever
 * surface opened it — the session picker navigates to the terminal, so a
 * page-local modal would be unmounted before the user ever sees it.
 */
export async function injectPendingSnippet(
  pending: SnippetPendingInject,
  values: Record<string, string>,
  execute: boolean,
): Promise<void> {
  const all = useSessionStore.getState().sessions;
  const targets = pending.sessionIds.length > 0
    ? pending.sessionIds.map((id) => all.find((s) => s.id === id)).filter((s) => !!s)
    : all.filter(isRunnableSession).slice(0, 1);
  if (targets.length === 0) return;

  const text = snippetTextFor(snippetScriptText(pending.snippet), values, allConnections());
  await broadcastSnippetInject(targets, text, execute).catch(console.error);

  const recentTargets: RecentTarget[] = recordableRecentTargets(targets);
  if (recentTargets.length > 0) {
    useSnippetRecentStore.getState().add({
      snippetId: pending.snippet.id, targets: recentTargets, execute, timestamp: Date.now(),
    });
  }
}
