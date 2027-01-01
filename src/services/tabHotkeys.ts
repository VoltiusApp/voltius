import {
  defaultChordGoesToShell,
  getAliases,
  isTabShortcutId,
  matchShortcut,
  matchShortcutAlias,
  matchShortcutAliasExact,
  pluginShortcutAlias,
  useShortcutStore,
} from "@/stores/shortcutStore";
import { getPaneSessionIds, useLayoutStore, windowSplitTabs } from "@/stores/layoutStore";
import { useSessionStore } from "@/stores/sessionStore";
import { sessionsOfWindow, sessionWindowScope, useTerminalWindows } from "@/stores/terminalWindowStore";
import { lastActiveSessionForHost } from "@/stores/lastActiveByHostStore";
import { getToggle } from "@/stores/toggleSettingsStore";
import { activateSessionTab, activateSplitTabPane } from "@/services/tabActivation";
import { closeSessionTabs } from "@/services/closeSession";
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

/** The titlebar item showing `sessionId` — a solo tab, a stack member or a split pane. */
function itemHoldingSession(items: TitlebarItem[], sessionId: string | null): TitlebarItem | undefined {
  if (!sessionId) return undefined;
  return items.find((item) => {
    if (item.type === "session") return item.session.id === sessionId;
    if (item.type === "stack") return item.members.some((member) => member.id === sessionId);
    return getPaneSessionIds(item.tab.root).includes(sessionId);
  });
}

/** Activate the titlebar item `step` places away from the active one. */
function stepTabItem(step: 1 | -1, scope: WindowScope | null): void {
  const items = windowTabItems(scope);
  if (items.length < 2) return;
  const activeId = useSessionStore.forWindow(scope).getState().activeSessionId;
  const current = itemHoldingSession(items, activeId);
  const index = current ? items.indexOf(current) : -1;
  activateTitlebarItem(items[(index + step + items.length) % items.length], scope);
}

interface TabActionOptions {
  /** A focused terminal is asking: its unchanged Ctrl-based chord belongs to the shell. */
  inTerminal?: boolean;
  /** False when a text field on a page that covers the terminal owns the close chord. */
  allowClose?: boolean;
}

/**
 * Close / next / previous tab chords; true when the chord was claimed.
 *
 * Called both from the window listener and from a focused terminal's custom key
 * handler: xterm cancels Ctrl+Tab itself and stops it from bubbling, so the
 * window listener alone never sees it. Actions run on keydown only; repeats,
 * keyup and keypress are still claimed so xterm does not encode them.
 */
export function handleTabActionShortcut(
  e: KeyboardEvent,
  scope: WindowScope | null = null,
  { inTerminal = false, allowClose = true }: TabActionOptions = {},
): boolean {
  if (isMobileShell()) return false;

  if (matchShortcut("close-tab", e)) {
    // A text field on a page that covers the terminal keeps the chord for itself.
    if (!allowClose) return false;
    // Ctrl+W is the shell's word-erase on Windows and Linux. Only Cmd+W on
    // macOS and a chord the user picked may close a tab from a terminal.
    if (inTerminal && defaultChordGoesToShell("close-tab", e)) return false;
    if (e.type === "keydown" && !e.repeat) {
      const { activeSessionId } = useSessionStore.getState();
      if (activeSessionId) closeSessionTabs([activeSessionId]);
    }
    return true;
  }

  const step = matchShortcut("next-tab", e) ? 1 : matchShortcut("prev-tab", e) ? -1 : 0;
  if (step === 0) return false;
  if (e.type === "keydown" && !e.repeat) stepTabItem(step, scope);
  return true;
}

/** Claim a tab chord inside a terminal pane, where xterm would otherwise cancel it. */
export function claimTerminalTabChord(e: KeyboardEvent, sessionId: string): boolean {
  const scope = sessionWindowScope(sessionId) ?? null;
  return handleTabHotkey(e, scope) || handleTabActionShortcut(e, scope, { inTerminal: true });
}
