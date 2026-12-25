// @vitest-environment jsdom
import "@/test/macUserAgent";
import { afterEach, beforeEach, test, expect } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { useKeyboard } from "./useKeyboard";
import { useShortcutStore } from "@/stores/shortcutStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useLayoutStore } from "@/stores/layoutStore";
import { useUIStore } from "@/stores/uiStore";
import { useTerminalWindows } from "@/stores/terminalWindowStore";

const session = (id: string) => ({
  id, connectionId: id, connectionName: id, status: "connected" as const, type: "local" as const,
});

beforeEach(() => {
  useShortcutStore.getState().resetAll();
  useTerminalWindows.setState({ windows: [] });
  useUIStore.setState({ activeNav: "terminal", sftpPanelOpen: false });
  useSessionStore.setState({ sessions: [session("s1"), session("s2"), session("s3")], activeSessionId: "s1" });
  useLayoutStore.setState({ titlebarOrder: ["session:s2", "session:s1", "session:s3"], pinnedKeys: [], splitTabs: [], splitTabActive: false });
});

afterEach(cleanup);

test("switches to the visual tab at the pressed position", () => {
  renderHook(() => useKeyboard());
  const event = new KeyboardEvent("keydown", { key: "1", ctrlKey: true, bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  expect(useSessionStore.getState().activeSessionId).toBe("s2");
  expect(event.defaultPrevented).toBe(true);
});
