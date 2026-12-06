import { useUIStore, type NavItem } from "@/stores/uiStore";
import type { WindowScope } from "@/stores/workspaceWindowScope";

// The SFTP panel covers the page without changing activeNav, and its own keys must not reach it.
export function isNavPageVisible(navItem: NavItem, scope: WindowScope | null): boolean {
  const { activeNav, sftpPanelOpen } = scope ? useUIStore.forWindow(scope).getState() : useUIStore.getState();
  return activeNav === navItem && !sftpPanelOpen;
}
