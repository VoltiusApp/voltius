import i18n from "@/i18n";
import { hasOpenTransaction, openTransactionCount, useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { getPaneSessionIds, useLayoutStore } from "@/stores/layoutStore";
import { useLockNudgeStore } from "@/stores/lockNudgeStore";
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useTeamSessionStore } from "@/stores/teamSessionStore";
import { useTransactionCloseStore } from "@/stores/transactionCloseStore";
import { useUnsavedCloseStore } from "@/stores/unsavedCloseStore";
import { paneHasUnsavedEdits } from "@/stores/editorStore";
import { useUIStore } from "@/stores/uiStore";
import { addQuitHold } from "@/services/appQuit";
import { isSessionLocked } from "@/services/tabLock";
import { activateSessionTab, activateSplitTabPane } from "@/services/tabActivation";

/** `asked`: the part of `kept` held for an open transaction until the user confirms. */
export interface CloseResult { closed: string[]; kept: string[]; asked: string[]; settled: Promise<void> }

/** Tear down a session: leave/stop any multiplayer connection, then disconnect and drop it. */
export function closeSession(sessionId: string): Promise<void> {
  const session = useSessionStore.getState().sessions.find((s) => s.id === sessionId);
  const mpConn = useTeamSessionStore.getState().connections[sessionId];
  if (mpConn) {
    if (mpConn.role === "host") useTeamSessionStore.getState().stopSharing(sessionId).catch(() => {});
    else useTeamSessionStore.getState().leaveSession(sessionId);
  }
  // disconnect() is async; removeSession() drops it synchronously so it can't linger as an ungrouped tab
  const disconnected = session?.type !== "multiplayer" && (session?.type === "local" || session?.status === "connected" || session?.status === "connecting")
    ? useSessionStore.getState().disconnect(sessionId)
    : Promise.resolve();
  useSessionStore.getState().removeSession(sessionId);
  return disconnected;
}

const holdWhere = (sessionIds: string[], held: (id: string) => boolean, ask: (ids: string[]) => void): string[] => {
  const holding = sessionIds.filter(held);
  if (holding.length > 0) ask(holding);
  return holding;
};

export const holdTransactions = (sessionIds: string[], quit = false): string[] =>
  holdWhere(sessionIds, hasOpenTransaction, (open) => useTransactionCloseStore.getState().ask(open, quit));

export const holdsTransactions = (sessionIds: string[]): boolean => holdTransactions(sessionIds).length > 0;

const withEditorPanes = (sessionIds: string[]): string[] => [
  ...sessionIds,
  ...useSessionStore.getState().sessions.filter((s) => s.type === "editor" && sessionIds.includes(s.editorFor ?? "") && !sessionIds.includes(s.id)).map((s) => s.id),
];

const hasUnsavedEdits = (sessionId: string): boolean =>
  useSessionStore.getState().sessions.some((s) => s.type === "editor" && (s.id === sessionId || s.editorFor === sessionId) && paneHasUnsavedEdits(s.id));

const holdUnsavedEdits = (sessionIds: string[]): string[] =>
  holdWhere(sessionIds, hasUnsavedEdits, (dirty) => useUnsavedCloseStore.getState().ask(dirty));

export const holdQuitForTransactions = (): boolean => holdTransactions(Object.keys(useDatabaseStore.getState().sessions), true).length > 0;

const anyOpenTransaction = (sessions: Record<string, DbSessionState>): boolean =>
  Object.values(sessions).some((s) => openTransactionCount(s) > 0);

/** Holds the app's quit to ask about open transactions, only while one is open. Returns the stop. */
export function holdQuitWhileTransactionsOpen(): () => void {
  let release: (() => void) | null = null;
  const sync = (open: boolean): void => {
    if (open && !release) release = addQuitHold(holdQuitForTransactions);
    else if (!open && release) {
      release();
      release = null;
    }
  };
  sync(anyOpenTransaction(useDatabaseStore.getState().sessions));
  const unsubscribe = useDatabaseStore.subscribe((state, prev) => {
    if (state.sessions !== prev.sessions) sync(anyOpenTransaction(state.sessions));
  });
  return () => {
    unsubscribe();
    sync(false);
  };
}

/** Locked tabs stay and nudge; without `force`, tabs with an open transaction or unsaved edits stay until the user confirms. */
export function closeSessionTabs(requested: string[], opts: { reportKept?: boolean; force?: boolean } = {}): CloseResult {
  const sessionIds = withEditorPanes(requested);
  const locked = sessionIds.filter(isSessionLocked);
  const unlocked = sessionIds.filter((id) => !locked.includes(id));
  const inTransaction = opts.force ? [] : holdTransactions(unlocked);
  const asked = opts.force ? [] : [...inTransaction, ...holdUnsavedEdits(unlocked.filter((id) => !inTransaction.includes(id)))];
  const kept = sessionIds.filter((id) => locked.includes(id) || asked.includes(id));
  const closed = sessionIds.filter((id) => !kept.includes(id));
  const teardowns = closed.map((id) => {
    const disconnected = closeSession(id);
    useLayoutStore.getState().removeSession(id);
    return disconnected;
  });
  if (locked.length > 0) {
    useLockNudgeStore.getState().nudge(locked);
    if (opts.reportKept) {
      useNotificationStore.getState().addToast({
        source: APP_SOURCE,
        type: "toast",
        message: i18n.t("layout.titleBar.lock.keptToast", { count: locked.length }),
        severity: "info",
        duration: 3000,
      });
    }
  }
  if (useSessionStore.getState().sessions.length === 0) useUIStore.getState().leaveTerminal();
  return { closed, kept, asked, settled: Promise.allSettled(teardowns).then(() => undefined) };
}

export function closeSplitTabSessions(tabId: string): CloseResult {
  const layout = useLayoutStore.getState();
  const wasActive = layout.splitTabActive && layout.activeSplitTabId === tabId;
  const tab = layout.splitTabs.find((candidate) => candidate.id === tabId);
  const result = closeSessionTabs(getPaneSessionIds(tab?.root ?? null), { reportKept: true });
  if (result.kept.length === 0) useLayoutStore.getState().closeSplitTab(tabId);
  else if (wasActive && useLayoutStore.getState().splitTabs.some((candidate) => candidate.id === tabId)) activateSplitTabPane(tabId);
  else if (wasActive) activateSessionTab(result.kept[0]);
  return result;
}
