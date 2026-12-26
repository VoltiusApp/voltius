import { interactionWindow, windowScope } from "@/stores/workspaceWindowScope";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { useUIStore } from "@/stores/uiStore";
import { isMobileShell } from "@/utils/platform";

/** Bring the terminal screen forward in whichever shell is running; the two navigate through different stores. */
export function showTerminalNav(scope = interactionWindow()): void {
  const ui = useUIStore.forWindow(scope && windowScope(scope.id)).getState();
  if (isMobileShell()) {
    ui.setNotificationCenterOpen(false);
    useMobileNavStore.getState().setTab("terminal");
    return;
  }
  ui.setSftpPanelOpen(false);
  ui.setActiveNav("terminal");
}
