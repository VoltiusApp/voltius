import { clampRightPanelWidth, clampSideTabWidth, clampWidth, HOST_TREE_WIDTH, useUIStore } from "./uiStore";
import { useVaultStore } from "./vaultStore";
import type { WindowView } from "./terminalWindowState";
import type { WindowScope } from "./workspaceWindowScope";

export function currentWindowView(scope?: WindowScope): WindowView {
  const {
    activeNav, lastPageNav, homeView, sftpPanelOpen, rightPanelOpen, rightPanelSection, rightPanelWidth,
    sideTabWidth, sideTabCollapsed, hostPanelPinned, hostTreeOpen, hostTreeWidth,
  } = useUIStore.forWindow(scope).getState();
  const { selectedVaultIds } = useVaultStore.forWindow(scope).getState();
  return {
    activeNav, lastPageNav, homeView, sftpPanelOpen, selectedVaultIds, rightPanelOpen, rightPanelSection, rightPanelWidth,
    sideTabWidth, sideTabCollapsed, hostPanelPinned, hostTreeOpen, hostTreeWidth,
  };
}

export function applyWindowView(view: WindowView, scope?: WindowScope) {
  const { selectedVaultIds, rightPanelWidth, sideTabWidth, hostTreeWidth, ...ui } = view;
  useUIStore.forWindow(scope).setState({
    ...ui,
    ...(rightPanelWidth !== undefined && { rightPanelWidth: clampRightPanelWidth(rightPanelWidth) }),
    ...(sideTabWidth !== undefined && { sideTabWidth: clampSideTabWidth(sideTabWidth) }),
    ...(hostTreeWidth !== undefined && { hostTreeWidth: clampWidth(hostTreeWidth, HOST_TREE_WIDTH) }),
  });
  useVaultStore.forWindow(scope).setState({ selectedVaultIds });
}
