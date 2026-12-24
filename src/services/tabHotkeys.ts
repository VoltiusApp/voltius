import { isTabShortcutId, matchShortcutAlias, useShortcutStore } from "@/stores/shortcutStore";
import { useLayoutStore, windowSplitTabs } from "@/stores/layoutStore";
import { useSessionStore } from "@/stores/sessionStore";
import { sessionsOfWindow, useTerminalWindows } from "@/stores/terminalWindowStore";
import { getToggle } from "@/stores/toggleSettingsStore";
import { activateSessionTab, activateSplitTabPane } from "@/services/tabActivation";
import { windowTitlebarItems, type TitlebarItem } from "@/utils/titlebarItems";
import type { WindowScope } from "@/stores/workspaceWindowScope";

/** Which Tab 1..20 shortcut this event matches, if any. */
export function matchTabHotkey(e: KeyboardEvent): number | null {
  // Every bindable tab chord carries Ctrl/Cmd/Alt or is a function key; reject
  // typing early so this runs on every keydown in the terminal at little cost.
  if (!e.ctrlKey && !e.metaKey && !e.altKey && !/^F([1-9]|1\d|2[0-4])$/.test(e.key)) return null;
  for (const sc of useShortcutStore.getState().shortcuts) {
    if (!isTabShortcutId(sc.id)) continue;
    if (matchShortcutAlias(sc, e) || matchShortcutAlias(sc.secondary, e)) return Number(sc.id.slice(4));
  }
  return null;
}

/** The tabs of a workspace window in the same order the titlebar renders them. */
export function windowTabItems(scope: WindowScope | null): TitlebarItem[] {
  const sessions = sessionsOfWindow(
    useSessionStore.forWindow(scope).getState().sessions,
    useTerminalWindows.getState().windows,
    scope?.id ?? null,
  );
  const layout = useLayoutStore.forWindow(scope).getState();
  const splitTabs = windowSplitTabs(layout.splitTabs, sessions);
  return windowTitlebarItems(
    sessions,
    splitTabs,
    layout.titlebarOrder,
    layout.pinnedKeys,
    getToggle("group-tabs-by-host"),
  );
}

function activateTitlebarItem(item: TitlebarItem, scope: WindowScope | null): void {
  if (item.type === "split") {
    activateSplitTabPane(item.tab.id);
    return;
  }
  if (item.type === "stack") {
    const activeId = useSessionStore.forWindow(scope).getState().activeSessionId;
    const target = item.members.find((m) => m.id === activeId) ?? item.members[0];
    if (target) activateSessionTab(target.id);
    return;
  }
  activateSessionTab(item.session.id);
}

/** Activate the visual tab at 1-based `index`; false when fewer tabs exist. */
export function activateTabIndex(index: number, scope: WindowScope | null = null): boolean {
  if (!Number.isInteger(index) || index < 1) return false;
  const item = windowTabItems(scope)[index - 1];
  if (!item) return false;
  activateTitlebarItem(item, scope);
  return true;
}

/** Handle a Tab 1..20 chord; true when one matched (even if the position is empty). */
export function handleTabHotkey(e: KeyboardEvent, scope: WindowScope | null = null): boolean {
  const index = matchTabHotkey(e);
  if (index === null) return false;
  if (e.type === "keydown" && !e.repeat) activateTabIndex(index, scope);
  return true;
}
