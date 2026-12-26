import {
  getAliases,
  isTabShortcutId,
  matchShortcutAlias,
  matchShortcutAliasExact,
  pluginShortcutAlias,
  useShortcutStore,
} from "@/stores/shortcutStore";
import { useLayoutStore, windowSplitTabs } from "@/stores/layoutStore";
import { useSessionStore } from "@/stores/sessionStore";
import { sessionsOfWindow, useTerminalWindows } from "@/stores/terminalWindowStore";
import { lastActiveSessionForHost } from "@/stores/lastActiveByHostStore";
import { getToggle } from "@/stores/toggleSettingsStore";
import { activateSessionTab, activateSplitTabPane } from "@/services/tabActivation";
import { shownMember, windowTitlebarItems, type TitlebarItem } from "@/utils/titlebarItems";
import type { WindowScope } from "@/stores/workspaceWindowScope";
import { isMobileShell } from "@/utils/platform";

/** Whether a non-tab shortcut matches this event exactly (no layout digit fallback). */
function otherShortcutMatchesExactly(e: KeyboardEvent): boolean {
  const state = useShortcutStore.getState();
  const exact = (alias: Parameters<typeof matchShortcutAliasExact>[0]) => matchShortcutAliasExact(alias, e);
  return state.shortcuts.some((sc) => !isTabShortcutId(sc.id) && (
    exact(sc) || exact(sc.secondary) || (getAliases(sc.id)?.some(exact) ?? false)
  )) || state.pluginShortcuts.some((def) => exact(pluginShortcutAlias(state, def)));
}

/** Which Tab 1..20 shortcut this event matches, if any. */
export function matchTabHotkey(e: KeyboardEvent): number | null {
  if (isMobileShell()) return null;
  // Every bindable tab chord carries Ctrl/Cmd/Alt or is a function key; reject
  // typing early so this runs on every keydown in the terminal at little cost.
  if (!e.ctrlKey && !e.metaKey && !e.altKey && !/^F([1-9]|1\d|2[0-4])$/.test(e.key)) return null;
  const state = useShortcutStore.getState();
  let fallback: number | null = null;
  for (const sc of state.shortcuts) {
    if (!isTabShortcutId(sc.id)) continue;
    if (matchShortcutAliasExact(sc, e) || matchShortcutAliasExact(sc.secondary, e)) return Number(sc.id.slice(4));
    if (fallback === null && (matchShortcutAlias(sc, e) || matchShortcutAlias(sc.secondary, e))) {
      fallback = Number(sc.id.slice(4));
    }
  }
  if (fallback === null) return null;
  // A physical-digit fallback must not steal an exact chord bound elsewhere.
  return otherShortcutMatchesExactly(e) ? null : fallback;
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
    const target = shownMember(item.members, activeId, lastActiveSessionForHost(item.groupKey, scope));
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

/** Handle a Tab 1..20 chord; true when a tab exists and the chord was claimed. */
export function handleTabHotkey(e: KeyboardEvent, scope: WindowScope | null = null): boolean {
  const index = matchTabHotkey(e);
  if (index === null) return false;
  const item = windowTabItems(scope)[index - 1];
  if (!item) return false;
  if (e.type === "keydown" && !e.repeat) activateTitlebarItem(item, scope);
  return true;
}
