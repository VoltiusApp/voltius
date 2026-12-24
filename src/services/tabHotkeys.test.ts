// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { useShortcutStore } from "@/stores/shortcutStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useLayoutStore, type SplitTab } from "@/stores/layoutStore";
import { useTerminalWindows } from "@/stores/terminalWindowStore";
import { useToggleSettingsStore } from "@/stores/toggleSettingsStore";
import { useUIStore } from "@/stores/uiStore";
import { activateTabIndex, handleTabHotkey, matchTabHotkey, windowTabItems } from "./tabHotkeys";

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
  useTerminalWindows.setState({ windows: [] });
  useToggleSettingsStore.setState({ values: {} });
  useUIStore.setState({ activeNav: "hosts", sftpPanelOpen: false });
  useSessionStore.setState({ sessions: [session("s1"), session("s2"), session("s3")], activeSessionId: "s1" });
  useLayoutStore.setState({
    splitTabs: [], activeSplitTabId: null, root: null, activePaneId: null, maximizedPaneId: null,
    broadcastActive: false, splitTabActive: false, titlebarOrder: [], pinnedKeys: [],
  });
});

afterEach(() => {
  useShortcutStore.getState().resetAll();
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

  test("out-of-range positions do nothing and consume the chord", () => {
    const event = key("9");
    expect(handleTabHotkey(event)).toBe(true);
    expect(useSessionStore.getState().activeSessionId).toBe("s1");
    expect(activateTabIndex(99)).toBe(false);
  });

  test("a non-matching chord is left alone", () => {
    expect(handleTabHotkey(key("q"))).toBe(false);
  });
});
