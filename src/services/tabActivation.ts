import { focusWorkspaceWindow } from "./focusWorkspaceWindow";
import { findLeaf, findSessionPane, firstLeaf, mainLayoutStore, useLayoutStore } from "@/stores/layoutStore";
import { mainSessionStore, useSessionStore } from "@/stores/sessionStore";
import { ownerOfSession, useTerminalWindows } from "@/stores/terminalWindowStore";
import { interactionWindow, runInWindow, windowScope, type WindowScope } from "@/stores/workspaceWindowScope";
import { mainUIStore, useUIStore } from "@/stores/uiStore";

export function selectSessionLayout(sessionId: string, scope?: WindowScope) {
  const layout = useLayoutStore.forWindow(scope).getState();
  const pane = findSessionPane(layout.splitTabs, sessionId);
  if (!pane) {
    if (layout.splitTabActive) layout.setSplitTabActive(false);
    return;
  }
  const tab = layout.splitTabs.find((t) => t.id === pane.tabId)!;
  if (!layout.splitTabActive || layout.activeSplitTabId !== tab.id) layout.activateSplitTab(tab.id);
  if (tab.activePaneId !== pane.paneId) layout.setActivePane(pane.paneId);
  if (tab.maximizedPaneId && tab.maximizedPaneId !== pane.paneId) layout.setMaximized(pane.paneId);
}

function focusDetached(sessionId: string) {
  const owner = ownerOfSession(sessionId);
  if (!owner) return false;
  const scope = windowScope(owner.id);
  selectSessionLayout(sessionId, scope);
  const ui = useUIStore.forWindow(scope).getState();
  ui.setSftpPanelOpen(false);
  ui.setActiveNav("terminal");
  useTerminalWindows.getState().activate(owner.id, sessionId);
  void focusWorkspaceWindow(scope);
  return true;
}

export function activateSessionTab(sessionId: string): void {
  if (focusDetached(sessionId)) return;
  mainUIStore.getState().setSftpPanelOpen(false);
  mainLayoutStore.getState().setSplitTabActive(false);
  mainSessionStore.getState().setActive(sessionId);
  mainUIStore.getState().setActiveNav("terminal");
}

export function activateSplitTabPane(tabId: string, paneId?: string): void {
  const tab = mainLayoutStore.getState().splitTabs.find((item) => item.id === tabId);
  const target = tab && (findLeaf(tab.root, paneId ?? tab.activePaneId) ?? firstLeaf(tab.root));
  if (!target) return;
  if (focusDetached(target.sessionId)) return;
  selectSessionLayout(target.sessionId);
  mainSessionStore.getState().setActive(target.sessionId);
  mainUIStore.getState().setSftpPanelOpen(false);
  mainUIStore.getState().setActiveNav("terminal");
}

/** Bring a session forward wherever it lives: its own tab, or its pane in a split. */
export function revealSession(sessionId: string): void {
  if (interactionWindow() && !ownerOfSession(sessionId)) void focusWorkspaceWindow();
  const pane = findSessionPane(mainLayoutStore.getState().splitTabs, sessionId);
  if (pane) activateSplitTabPane(pane.tabId, pane.paneId);
  else activateSessionTab(sessionId);
}

/** Show sessions in a window: one as its tab, several side by side in a new split. */
export function surfaceSessions(sessionIds: string[], scope = interactionWindow()): void {
  if (sessionIds.length === 0) return;
  runInWindow(scope, () => {
    if (sessionIds.length === 1) return revealSession(sessionIds[0]);
    useUIStore.getState().setActiveNav("terminal");
    useLayoutStore.getState().openSessions(sessionIds);
    useSessionStore.getState().setActive(sessionIds[0]);
  });
}
