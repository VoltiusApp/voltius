import { useSessionStore } from "@/stores/sessionStore";
import { useUIStore } from "@/stores/uiStore";
import { buildQuickConnectConnection, buildWebQuickConnectConnection, type QuickConnectTarget } from "@/services/quickConnect";
import { connectionTarget, refuseWhilePreviewing } from "@/services/previewGuard";
import { matchShortcut } from "@/stores/shortcutStore";
import { isMobileShell } from "@/utils/platform";

/** Bring the terminal view forward, closing the panels that would cover it. */
export function goToTerminal(): void {
  const ui = useUIStore.getState();
  ui.setSidebarOpen(false);
  ui.setSftpPanelOpen(false);
  ui.setActiveNav("terminal");
}

/** Connect to a saved host by id, then switch to the terminal view. */
export function launchHost(connectionId: string): void {
  if (refuseWhilePreviewing(connectionTarget(connectionId))) return;
  useSessionStore.getState().connect(connectionId).catch(() => {});
  goToTerminal();
}

/** Launch an SSH/web/serial/local quick-connect intent, then switch to the terminal view. */
export function launchQuickConnect(intent: QuickConnectTarget): void {
  if (refuseWhilePreviewing()) return;
  const s = useSessionStore.getState();
  if (intent.kind === "ssh") {
    s.connectDirect(buildQuickConnectConnection(intent)).catch(() => {});
  } else if (intent.kind === "web") {
    s.connectDirect(buildWebQuickConnectConnection(intent)).catch(() => {});
  } else if (intent.kind === "serial") {
    s.connectSerialEphemeral(intent.port).catch(() => {});
  } else {
    if (intent.shell) s.beginLocalSession(intent.shell);
    else s.connectLocal().catch(() => {});
  }
  goToTerminal();
}

/** Open a plain local shell, then switch to the terminal view. */
export function launchLocal(): void {
  if (refuseWhilePreviewing()) return;
  useSessionStore.getState().connectLocal().catch(() => {});
  goToTerminal();
}

/** Shared by the window handler and xterm's key handler. Returns true when the event was the shortcut. */
export function handleLocalTerminalShortcut(e: KeyboardEvent): boolean {
  if (isMobileShell() || !matchShortcut("open-local-terminal", e)) return false;
  if (e.type === "keydown" && !e.repeat) launchLocal();
  return true;
}

/**
 * Open a local terminal for a specific shell path (e.g. /bin/zsh). Falls back
 * to the preferred/default shell when no path is given.
 */
export function launchLocalShell(shellPath?: string): void {
  if (refuseWhilePreviewing()) return;
  const s = useSessionStore.getState();
  if (shellPath) s.beginLocalSession(shellPath);
  else s.connectLocal().catch(() => {});
  goToTerminal();
}
