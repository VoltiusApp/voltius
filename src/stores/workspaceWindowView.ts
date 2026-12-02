import { clampRightPanelWidth, useUIStore } from "./uiStore";
import { useVaultStore } from "./vaultStore";
import type { WindowView } from "./terminalWindowState";
import type { WindowScope } from "./workspaceWindowScope";

export function currentWindowView(scope?: WindowScope): WindowView {
  const { activeNav, lastPageNav, homeView, sftpPanelOpen, rightPanelOpen, rightPanelSection, rightPanelWidth, hostPanelPinned } =
    useUIStore.forWindow(scope).getState();
  const { selectedVaultIds } = useVaultStore.forWindow(scope).getState();
  return { activeNav, lastPageNav, homeView, sftpPanelOpen, selectedVaultIds, rightPanelOpen, rightPanelSection, rightPanelWidth, hostPanelPinned };
}

export function applyWindowView(view: WindowView, scope?: WindowScope) {
  const { selectedVaultIds, rightPanelWidth, ...ui } = view;
  useUIStore.forWindow(scope).setState({ ...ui, ...(rightPanelWidth !== undefined && { rightPanelWidth: clampRightPanelWidth(rightPanelWidth) }) });
  useVaultStore.forWindow(scope).setState({ selectedVaultIds });
}
