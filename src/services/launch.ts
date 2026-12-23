import { useSessionStore } from "@/stores/sessionStore";
import { goToTerminal } from "@/stores/uiStore";
import { buildAddressQuickConnectConnection, buildQuickConnectConnection, type QuickConnectTarget } from "@/services/quickConnect";
import { connectionTarget, refuseWhilePreviewing } from "@/services/previewGuard";
import { runDesktopShortcut } from "@/stores/shortcutStore";

export { goToTerminal };

/** Connect to a saved host by id, then switch to the terminal view. */
export function launchHost(connectionId: string): void {
  if (refuseWhilePreviewing(connectionTarget(connectionId))) return;
  useSessionStore.getState().connect(connectionId).catch(() => {});
  goToTerminal();
}

/** Launch an SSH/web/remote desktop/Telnet/serial/local quick-connect intent, then switch to the terminal view. */
export function launchQuickConnect(intent: QuickConnectTarget): void {
  if (refuseWhilePreviewing()) return;
  const s = useSessionStore.getState();
  if (intent.kind === "ssh") {
    s.connectDirect(buildQuickConnectConnection(intent)).catch(() => {});
  } else if (intent.kind === "web" || intent.kind === "desktop" || intent.kind === "telnet") {
    s.connectDirect(buildAddressQuickConnectConnection(intent)).catch(() => {});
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
  return runDesktopShortcut("open-local-terminal", e, launchLocal);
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
