import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { useSessionStore } from "@/stores/sessionStore";
import { useLayoutStore } from "@/stores/layoutStore";
import { useUIStore, SIDE_TAB_RAIL_WIDTH, clampSideTabWidth } from "@/stores/uiStore";
import { useToggleSettingsStore } from "@/stores/toggleSettingsStore";
import SideTabRail from "./SideTabRail";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ minimize: vi.fn(), toggleMaximize: vi.fn(), close: vi.fn(), startDragging: vi.fn() }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/utils/icons", () => ({ getConnectionIcon: () => null, getConnectionIconColor: () => null }));
vi.mock("@/hooks/useTerminal", async () => {
  const actual = await vi.importActual<typeof import("@/hooks/useTerminal")>("@/hooks/useTerminal");
  return { ...actual, focusSession: vi.fn() };
});

const session = (id: string) => ({
  id, connectionId: `conn-${id}`, connectionName: id, status: "connected" as const, type: "local" as const,
});

beforeEach(() => {
  useToggleSettingsStore.setState({ values: { "side-tabs": true } });
  useUIStore.setState({ activeNav: "terminal", sideTabWidth: SIDE_TAB_RAIL_WIDTH.default, sideTabCollapsed: false });
  useSessionStore.setState({ sessions: [session("s1"), session("s2")], activeSessionId: "s1" });
  useLayoutStore.setState({ splitTabs: [], activeSplitTabId: null, root: null, splitTabActive: false, titlebarOrder: [], pinnedKeys: [] });
});
afterEach(cleanup);

describe("SideTabRail", () => {
  it("renders nothing while the setting is off", () => {
    useToggleSettingsStore.setState({ values: { "side-tabs": false } });
    render(<SideTabRail />);
    expect(screen.queryByTestId("side-tab-rail")).toBeNull();
  });

  it("shows the tabs vertically with a resize handle", () => {
    render(<SideTabRail />);
    const rail = screen.getByTestId("side-tab-rail");
    expect(rail.style.width).toBe(`min(${SIDE_TAB_RAIL_WIDTH.default}px, 50vw)`);
    expect(screen.getByTestId("titlebar-tab-strip")).toBeTruthy();
    expect(rail.querySelectorAll("[data-titlebar-key]").length).toBe(2);
    expect(screen.getByTestId("side-tab-rail-resize")).toBeTruthy();
  });

  it("collapses to compact tabs and expands again", () => {
    render(<SideTabRail />);
    fireEvent.click(screen.getByTitle("layout.sideTabBar.collapse"));
    expect(useUIStore.getState().sideTabCollapsed).toBe(true);
    expect(screen.getByTestId("titlebar-tab-strip")).toBeTruthy();
    expect(screen.getByTestId("side-tab-rail").querySelectorAll("[data-titlebar-key]").length).toBe(2);
    expect(screen.getByTitle("layout.titleBar.newSession")).toBeTruthy();
    expect(useLayoutStore.getState().titlebarOrder).toEqual(["session:s1", "session:s2"]);
    fireEvent.click(screen.getByTitle("layout.sideTabBar.expand"));
    expect(useUIStore.getState().sideTabCollapsed).toBe(false);
    expect(screen.getByTestId("titlebar-tab-strip")).toBeTruthy();
  });

  it("keeps the label of a pinned tab in the expanded rail", () => {
    useLayoutStore.setState({ pinnedKeys: ["session:s1"] });
    render(<SideTabRail />);
    expect(screen.getByText("s1")).toBeTruthy();
  });

  it("resets the width on double-clicking the resize handle", () => {
    useUIStore.setState({ sideTabWidth: 320 });
    render(<SideTabRail />);
    fireEvent.doubleClick(screen.getByTestId("side-tab-rail-resize"));
    expect(useUIStore.getState().sideTabWidth).toBe(SIDE_TAB_RAIL_WIDTH.default);
  });

  it("clamps the persisted width to the allowed range", () => {
    expect(clampSideTabWidth(10)).toBe(SIDE_TAB_RAIL_WIDTH.min);
    expect(clampSideTabWidth(9999)).toBe(SIDE_TAB_RAIL_WIDTH.max);
    expect(clampSideTabWidth(Number.NaN)).toBe(SIDE_TAB_RAIL_WIDTH.default);
  });
});
