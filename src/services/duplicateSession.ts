import { findSessionPane, useLayoutStore, type SplitPosition } from "@/stores/layoutStore";
import { useSessionStore } from "@/stores/sessionStore";
import { findAnyConnection } from "@/stores/connectionStore";
import { useTerminalCwdStore } from "@/stores/terminalCwdStore";
import { runSessionShortcut, type SessionShortcut } from "@/stores/shortcutStore";
import { goToTerminal } from "@/services/launch";
import type { TerminalSession } from "@/types";
import { refuseWhilePreviewing } from "@/services/previewGuard";

export type DuplicateTarget = "tab" | SplitPosition;

/** A serial port takes one session, multiplayer is joined not owned, and a container exec is not a host shell. */
export function canDuplicateSession(session: TerminalSession | undefined): boolean {
  if (!session || session.containerExec || session.localCommand) return false;
  return session.type === "ssh" || session.type === "local";
}

/** Where a split duplicate attaches. Defaults to the duplicated session's own pane. */
export type DuplicateAnchor = { paneId: string } | { sessionId: string };

export function placeSplit(anchor: DuplicateAnchor, newSessionId: string, position: SplitPosition): void {
  const layout = useLayoutStore.getState();
  if ("paneId" in anchor) {
    layout.splitPane(anchor.paneId, newSessionId, position);
    return;
  }
  const existing = findSessionPane(layout.splitTabs, anchor.sessionId);
  if (!existing) {
    layout.createSplitTab(anchor.sessionId, newSessionId, position);
    return;
  }
  if (existing.tabId !== layout.activeSplitTabId) layout.activateSplitTab(existing.tabId);
  useLayoutStore.getState().splitPane(existing.paneId, newSessionId, position);
}

/**
 * Directory the duplicate opens in: the source session's, as last reported by
 * OSC 7 (so it needs shell integration). Undefined falls back to the host's
 * default directory. A full-screen program holds the shell past its last prompt,
 * so the value is where it was launched from — which is what a duplicate wants.
 */
function inheritedCwd(sessionId: string): string | undefined {
  return useTerminalCwdStore.getState().cwds[sessionId];
}

/** Second session on the same host. Returns the new session id, or null when it can't be duplicated. */
export function duplicateSession(sessionId: string, target: DuplicateTarget, anchor?: DuplicateAnchor): string | null {
  const store = useSessionStore.getState();
  const session = store.sessions.find((s) => s.id === sessionId);
  if (!session || !canDuplicateSession(session) || refuseWhilePreviewing()) return null;

  const cwd = inheritedCwd(sessionId);

  // begin* return synchronously so the pane appears before the SSH handshake.
  const savedLocal = session.type === "local"
    && session.connectionId !== "local"
    && findAnyConnection(session.connectionId)?.connection_type === "local";
  const newSessionId = savedLocal
    ? store.beginSession(session.connectionId, cwd)
    : session.type === "local"
      ? store.beginLocalSession(session.localShell, cwd)
      : store.beginSession(session.connectionId, cwd);

  if (target === "tab") useLayoutStore.getState().setSplitTabActive(false);
  else placeSplit(anchor ?? { sessionId }, newSessionId, target);

  store.setActive(newSessionId);
  goToTerminal();
  return newSessionId;
}

const DUPLICATE_SHORTCUTS: readonly SessionShortcut[] = [
  ["duplicate-session", (id) => duplicateSession(id, "tab")],
  ["duplicate-session-split", (id) => duplicateSession(id, "right")],
];

/** Shared by the window handler and xterm's key handler. Returns true when the event was a duplicate shortcut. */
export function handleDuplicateShortcut(e: KeyboardEvent, sessionId: string | null): boolean {
  return runSessionShortcut(DUPLICATE_SHORTCUTS, e, sessionId);
}
