// @vitest-environment jsdom
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/hooks/useTerminal", () => ({ getScrollOffset: () => 0, subscribeTerminalScroll: () => () => {} }));
vi.mock("./toggleSettingsStore", () => ({ getToggle: () => true }));
vi.mock("@/services/appQuit", () => ({ addQuitHook: () => () => {} }));

const { startWorkspaceSnapshotSync, useWorkspaceSnapshotStore } = await import("./workspaceSnapshotStore");
const { useLayoutStore } = await import("./layoutStore");
const { useSessionStore } = await import("./sessionStore");
const { useUIStore } = await import("./uiStore");

const saved = () => useWorkspaceSnapshotStore.getState().snapshot;

describe("workspace snapshot sync", () => {
  beforeAll(() => {
    vi.useFakeTimers();
    useSessionStore.setState({ sessions: [{ id: "a", connectionId: "local", connectionName: "a", status: "connected", type: "local" }] });
    useLayoutStore.setState({ splitTabs: [], titlebarOrder: ["session:a"], pinnedKeys: [], splitTabActive: false, activeSplitTabId: null });
    startWorkspaceSnapshotSync();
  });
  afterAll(() => vi.useRealTimers());
  beforeEach(() => {
    vi.runOnlyPendingTimers();
    useWorkspaceSnapshotStore.setState({ snapshot: null });
  });

  test("a pin is written immediately", () => {
    useLayoutStore.getState().setPinned("session:a", true);
    expect(saved()?.layout.pinnedKeys).toEqual(["session:a"]);
  });

  test("an unpin is written immediately", () => {
    useLayoutStore.getState().setPinned("session:a", false);
    expect(saved()?.layout.pinnedKeys).toEqual([]);
  });

  test("other layout churn stays debounced", () => {
    useLayoutStore.setState({ splitTabActive: true });
    expect(saved()).toBeNull();
    vi.advanceTimersByTime(500);
    expect(saved()).not.toBeNull();
  });

  test("collapsing the side tab bar is captured for the next launch", () => {
    useUIStore.getState().setSideTabCollapsed(true);
    vi.advanceTimersByTime(500);
    expect(saved()?.mainView?.sideTabCollapsed).toBe(true);
  });

  test("resizing the side tab bar is captured for the next launch", () => {
    useUIStore.getState().setSideTabWidth(210);
    vi.advanceTimersByTime(500);
    expect(saved()?.mainView?.sideTabWidth).toBe(210);
  });

  test("hiding and resizing the host tree is captured for the next launch", () => {
    useUIStore.getState().toggleHostTree();
    vi.advanceTimersByTime(500);
    expect(saved()?.mainView?.hostTreeOpen).toBe(false);
    useUIStore.getState().setHostTreeWidth(300);
    vi.advanceTimersByTime(500);
    expect(saved()?.mainView?.hostTreeWidth).toBe(300);
  });
});
