// @vitest-environment jsdom
import "@/test/macUserAgent";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const platform = vi.hoisted(() => ({ os: null as string | null }));
vi.mock("@/utils/platform", async () => {
  const actual = await vi.importActual<typeof import("@/utils/platform")>("@/utils/platform");
  return { ...actual, getPlatformSync: () => platform.os, isMobileShell: () => actual.isMobilePlatform(platform.os) };
});
vi.mock("@/services/closeSession", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/closeSession")>()),
  closeSessionTabs: vi.fn(),
}));

import { useShortcutStore } from "@/stores/shortcutStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useLayoutStore, type SplitTab } from "@/stores/layoutStore";
import { useTerminalWindows, type TerminalWindow } from "@/stores/terminalWindowStore";
import { createWindowScope, disposeWindowScope } from "@/stores/workspaceWindowScope";
import { useToggleSettingsStore } from "@/stores/toggleSettingsStore";
import { useUIStore } from "@/stores/uiStore";
import { lastActiveSessionForHost, touchLastActiveByHost, useLastActiveByHostStore } from "@/stores/lastActiveByHostStore";
import { closeSessionTabs } from "@/services/closeSession";
import { activateTabIndex, handleTabActionShortcut, handleTabHotkey, matchTabHotkey, windowTabItems } from "./tabHotkeys";

const session = (id: string, connectionId = id) => ({
  id, connectionId, connectionName: connectionId, status: "connected" as const, type: "ssh" as const,
});

const splitTab = (): SplitTab => ({
  id: "split-1",
  root: {
    type: "split", id: "node-1", direction: "h", ratio: 0.5,
    first: { type: "leaf", id: "pane-1", sessionId: "s2" },
    second: { type: "leaf", id: "pane-2", sessionId: "s1" },
  },
  activePaneId: "pane-1",
  maximizedPaneId: null,
  broadcastActive: false,
});

beforeEach(() => {
  useShortcutStore.getState().resetAll();
  vi.mocked(closeSessionTabs).mockClear();
  useTerminalWindows.setState({ windows: [] });
  useToggleSettingsStore.setState({ values: {} });
  useUIStore.setState({ activeNav: "hosts", sftpPanelOpen: false });
  useLastActiveByHostStore.setState({ byWindow: {} });
  useSessionStore.setState({ sessions: [session("s1"), session("s2"), session("s3")], activeSessionId: "s1" });
  useLayoutStore.setState({
    splitTabs: [], activeSplitTabId: null, root: null, activePaneId: null, maximizedPaneId: null,
    broadcastActive: false, splitTabActive: false, titlebarOrder: [], pinnedKeys: [],
  });
});

afterEach(() => {
  useShortcutStore.getState().resetAll();
  platform.os = null;
});

const key = (k: string, mods: KeyboardEventInit = {}) => new KeyboardEvent("keydown", { key: k, ctrlKey: true, bubbles: true, cancelable: true, ...mods });

describe("Tab N hotkeys", () => {
  test("matches default digit chords and user secondary chords", () => {
    expect(matchTabHotkey(key("2"))).toBe(2);
    expect(matchTabHotkey(key("0"))).toBe(10);
    useShortcutStore.getState().setKey("tab-3", "j", true, false, true, 2);
    expect(matchTabHotkey(key("j", { ctrlKey: true, altKey: true }))).toBe(3);
  });

  test("follows the titlebar visual order, including pinned tabs first", () => {
    useLayoutStore.setState({
      titlebarOrder: ["session:s3", "session:s1", "session:s2"],
      pinnedKeys: ["session:s2"],
    });
    expect(windowTabItems(null).map((item) => item.key)).toEqual(["session:s2", "session:s3", "session:s1"]);
    expect(activateTabIndex(2)).toBe(true);
    expect(useSessionStore.getState().activeSessionId).toBe("s3");
    expect(useUIStore.getState().activeNav).toBe("terminal");
  });

  test("activates a split tab at its visual position", () => {
    useLayoutStore.setState({
      splitTabs: [splitTab()],
      titlebarOrder: ["session:s3", "split:split-1"],
    });
    expect(windowTabItems(null).map((item) => item.key)).toEqual(["session:s3", "split:split-1"]);
    expect(activateTabIndex(2)).toBe(true);
    const layout = useLayoutStore.getState();
    expect(layout.splitTabActive).toBe(true);
    expect(layout.activeSplitTabId).toBe("split-1");
    expect(layout.activePaneId).toBe("pane-1");
    expect(useSessionStore.getState().activeSessionId).toBe("s2");
  });

  test("a grouped host tab opens the same member a click would", () => {
    useToggleSettingsStore.setState({ values: { "group-tabs-by-host": true } });
    const sessions = [session("w1", "web"), session("w2", "web"), session("db", "db")];
    useSessionStore.setState({ sessions, activeSessionId: "db" });
    useLayoutStore.setState({ titlebarOrder: ["session:w1", "session:w2", "session:db"] });
    touchLastActiveByHost(null, sessions[1], sessions);
    touchLastActiveByHost(null, sessions[2], sessions);
    expect(windowTabItems(null).map((item) => item.key)).toEqual(["stack:web", "session:db"]);
    expect(activateTabIndex(1)).toBe(true);
    expect(useSessionStore.getState().activeSessionId).toBe("w2");
  });

  test("last-active host memory is kept per window", () => {
    useToggleSettingsStore.setState({ values: { "group-tabs-by-host": true } });
    const mainSessions = [session("w1", "web"), session("w2", "web")];
    const detached = session("db", "db");
    const scope = createWindowScope("detached-last-active", document);
    useTerminalWindows.setState({
      windows: [{ id: scope.id, sessionIds: [detached.id], activeSessionId: detached.id } as unknown as TerminalWindow],
    });
    try {
      useSessionStore.setState({ sessions: [...mainSessions, detached], activeSessionId: detached.id });
      useLayoutStore.setState({ titlebarOrder: ["session:w1", "session:w2"] });
      touchLastActiveByHost(null, mainSessions[1], mainSessions);
      touchLastActiveByHost(scope, detached, [detached]);
      expect(lastActiveSessionForHost("web", null)).toBe("w2");
      expect(lastActiveSessionForHost("db", scope)).toBe("db");
      expect(activateTabIndex(1, null)).toBe(true);
      expect(useSessionStore.getState().activeSessionId).toBe("w2");
    } finally {
      disposeWindowScope(scope.id);
    }
  });

  test("matches digits by physical Digit code on non-QWERTY layouts", () => {
    expect(matchTabHotkey(new KeyboardEvent("keydown", { key: "&", code: "Digit1", ctrlKey: true }))).toBe(1);
    expect(matchTabHotkey(new KeyboardEvent("keydown", { key: "1", code: "Digit1", ctrlKey: true, shiftKey: true }))).toBe(1);
  });

  test("does not claim Ctrl+Shift+digit symbols on QWERTY", () => {
    expect(matchTabHotkey(new KeyboardEvent("keydown", { key: "@", code: "Digit2", ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(matchTabHotkey(new KeyboardEvent("keydown", { key: "^", code: "Digit6", ctrlKey: true, shiftKey: true }))).toBeNull();
  });

  test("an exact binding wins over the physical-digit fallback", () => {
    useShortcutStore.getState().setKey("sidebar", "1", true, true, false);
    expect(matchTabHotkey(new KeyboardEvent("keydown", { key: "1", code: "Digit1", ctrlKey: true, shiftKey: true }))).toBeNull();
  });

  test("out-of-range positions pass the chord through", () => {
    expect(handleTabHotkey(key("9"))).toBe(false);
    expect(useSessionStore.getState().activeSessionId).toBe("s1");
    expect(activateTabIndex(99)).toBe(false);
  });

  test("declines on mobile with a hardware keyboard", () => {
    platform.os = "android";
    expect(matchTabHotkey(key("1"))).toBeNull();
    expect(handleTabHotkey(key("1"))).toBe(false);
  });

  test("a non-matching chord is left alone", () => {
    expect(handleTabHotkey(key("q"))).toBe(false);
  });
});

describe("Close / Next / Previous Tab", () => {
  const close = (init: KeyboardEventInit = {}) => new KeyboardEvent("keydown", {
    key: "w", ctrlKey: true, bubbles: true, cancelable: true, ...init,
  });
  const held = (init: KeyboardEventInit = {}) => {
    const event = close(init);
    Object.defineProperty(event, "repeat", { value: true });
    return event;
  };

  test("closes the active tab outside a terminal on every platform", () => {
    platform.os = "windows";
    expect(handleTabActionShortcut(close())).toBe(true);
    expect(closeSessionTabs).toHaveBeenCalledWith(["s1"]);
  });

  test("leaves the default Ctrl+W to the shell in a terminal on Windows and Linux", () => {
    platform.os = "linux";
    expect(handleTabActionShortcut(close(), null, { inTerminal: true })).toBe(false);
    expect(closeSessionTabs).not.toHaveBeenCalled();
  });

  test("closes on Cmd+W in a terminal on macOS", () => {
    platform.os = "macos";
    expect(handleTabActionShortcut(close({ ctrlKey: false, metaKey: true }), null, { inTerminal: true })).toBe(true);
    expect(closeSessionTabs).toHaveBeenCalledWith(["s1"]);
  });

  test("a chord the user picked closes the tab from a terminal too", () => {
    platform.os = "linux";
    useShortcutStore.getState().setKey("close-tab", "q", true, true, false);
    expect(handleTabActionShortcut(key("q", { shiftKey: true }), null, { inTerminal: true })).toBe(true);
    expect(closeSessionTabs).toHaveBeenCalledWith(["s1"]);
  });

  test("a second Close Tab binding is not handed to the shell", () => {
    platform.os = "linux";
    useShortcutStore.setState((state) => ({
      shortcuts: state.shortcuts.map((sc) => sc.id === "close-tab"
        ? { ...sc, secondary: { key: "q", ctrl: true, shift: false, alt: true } }
        : sc),
    }));
    const second = new KeyboardEvent("keydown", { key: "q", ctrlKey: true, altKey: true });
    expect(handleTabActionShortcut(second, null, { inTerminal: true })).toBe(true);
    expect(closeSessionTabs).toHaveBeenCalledWith(["s1"]);
  });

  test("closes once while Close Tab is held", () => {
    platform.os = "macos";
    const chord = { ctrlKey: false, metaKey: true };
    expect(handleTabActionShortcut(close(chord), null, { inTerminal: true })).toBe(true);
    expect(handleTabActionShortcut(held(chord), null, { inTerminal: true })).toBe(true);
    expect(closeSessionTabs).toHaveBeenCalledTimes(1);
  });

  test("Next Tab follows the titlebar order and leaves a split", () => {
    useLayoutStore.setState({ splitTabs: [splitTab()], titlebarOrder: ["split:split-1", "session:s3"] });
    expect(handleTabActionShortcut(key("Tab"))).toBe(true);
    expect(useSessionStore.getState().activeSessionId).toBe("s3");
    expect(useLayoutStore.getState().splitTabActive).toBe(false);
  });

  test("Previous Tab re-enters a split through its active pane", () => {
    useLayoutStore.setState({ splitTabs: [splitTab()], titlebarOrder: ["split:split-1", "session:s3"] });
    useSessionStore.setState({ activeSessionId: "s3" });
    expect(handleTabActionShortcut(key("Tab", { shiftKey: true }))).toBe(true);
    expect(useLayoutStore.getState().splitTabActive).toBe(true);
    expect(useLayoutStore.getState().activeSplitTabId).toBe("split-1");
    expect(useSessionStore.getState().activeSessionId).toBe("s2");
  });

  test("claims a released or repeated chord without switching again", () => {
    useLayoutStore.setState({ titlebarOrder: ["session:s1", "session:s2", "session:s3"] });
    expect(handleTabActionShortcut(key("Tab"))).toBe(true);
    expect(useSessionStore.getState().activeSessionId).toBe("s2");
    expect(handleTabActionShortcut(new KeyboardEvent("keyup", { key: "Tab", ctrlKey: true }))).toBe(true);
    expect(handleTabActionShortcut(held({ key: "Tab" }))).toBe(true);
    expect(useSessionStore.getState().activeSessionId).toBe("s2");
  });

  test("leaves other chords alone, and declines on mobile", () => {
    expect(handleTabActionShortcut(key("q"))).toBe(false);
    platform.os = "android";
    expect(handleTabActionShortcut(key("Tab"))).toBe(false);
  });
});
