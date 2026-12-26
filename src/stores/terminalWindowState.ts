import { isPageNav, type NavItem, type PageNavItem } from "./navItems.ts";
import type { RightPanelSection } from "./uiStore";

// Window membership is keyed by live session IDs. Split trees and tab ordering
// stay in the existing layout store, so moving a split never copies its panes.
export interface WindowPlacement {
  monitor: string | null;
  monitorX: number;
  monitorY: number;
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

export interface WindowView {
  activeNav: NavItem;
  lastPageNav: PageNavItem;
  homeView: boolean;
  sftpPanelOpen: boolean;
  selectedVaultIds: string[];
  rightPanelOpen?: boolean;
  rightPanelSection?: RightPanelSection;
  rightPanelWidth?: number;
  sideTabWidth?: number;
  sideTabCollapsed?: boolean;
  hostPanelPinned?: boolean;
  hostTreeOpen?: boolean;
  hostTreeWidth?: number;
}

export function readWindowView(raw: unknown): WindowView | undefined {
  if (!raw || typeof raw !== "object") return;
  const v = raw as WindowView;
  if (!isPageNav(v.lastPageNav) || (v.activeNav !== "terminal" && !isPageNav(v.activeNav))) return;
  return { activeNav: v.activeNav, lastPageNav: v.lastPageNav, homeView: v.homeView === true,
    sftpPanelOpen: v.sftpPanelOpen === true, selectedVaultIds: Array.isArray(v.selectedVaultIds)
      ? v.selectedVaultIds.filter((id) => typeof id === "string") : ["personal"],
    ...(typeof v.rightPanelOpen === "boolean" && { rightPanelOpen: v.rightPanelOpen }),
    ...(typeof v.rightPanelSection === "string" && { rightPanelSection: v.rightPanelSection }),
    ...(Number.isFinite(v.rightPanelWidth) && { rightPanelWidth: v.rightPanelWidth }),
    ...(Number.isFinite(v.sideTabWidth) && { sideTabWidth: v.sideTabWidth }),
    ...(typeof v.sideTabCollapsed === "boolean" && { sideTabCollapsed: v.sideTabCollapsed }),
    ...(typeof v.hostPanelPinned === "boolean" && { hostPanelPinned: v.hostPanelPinned }),
    ...(typeof v.hostTreeOpen === "boolean" && { hostTreeOpen: v.hostTreeOpen }),
    ...(Number.isFinite(v.hostTreeWidth) && { hostTreeWidth: v.hostTreeWidth }) };
}

export interface SavedTerminalWindow {
  id: string;
  sessionIds: string[];
  activeSessionId: string | null;
  view?: WindowView;
  placement?: WindowPlacement;
}

function readPlacement(value: unknown): WindowPlacement | undefined {
  if (!value || typeof value !== "object") return;
  const p = value as WindowPlacement;
  if (![p.monitorX, p.monitorY, p.x, p.y, p.width, p.height].every(Number.isFinite)
    || p.width <= 0 || p.height <= 0) return;
  return { monitor: typeof p.monitor === "string" ? p.monitor : null, monitorX: p.monitorX, monitorY: p.monitorY,
    x: p.x, y: p.y, width: p.width, height: p.height, maximized: p.maximized === true };
}

export function readTerminalWindows(raw: unknown, sessions: Set<string>): SavedTerminalWindow[] {
  if (!Array.isArray(raw)) return [];
  const claimed = new Set<string>();
  const windowIds = new Set<string>();
  const windows: SavedTerminalWindow[] = [];
  for (const w of raw) {
    if (!w || typeof w.id !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(w.id)
      || windowIds.has(w.id) || !Array.isArray(w.sessionIds)) continue;
    const ids: string[] = [];
    for (const id of w.sessionIds) {
      if (sessions.has(id) && !claimed.has(id)) { ids.push(id); claimed.add(id); }
    }
    const view = readWindowView(w.view);
    if (!ids.length && w.sessionIds.length && !view) continue;
    windowIds.add(w.id);
    const placement = readPlacement(w.placement);
    windows.push({ id: w.id, sessionIds: ids, activeSessionId: ids.includes(w.activeSessionId) ? w.activeSessionId : ids[0] ?? null,
      ...(view && { view }), ...(placement && { placement }) });
  }
  return windows;
}
