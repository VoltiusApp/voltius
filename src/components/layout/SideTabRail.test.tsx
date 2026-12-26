import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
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
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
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
afterEach(() => {
  cleanup();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
});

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
    const tab = document.querySelector("[data-titlebar-key='session:s1']")!;
    expect(tab.getAttribute("data-pinned")).toBe("true");
    expect(tab.querySelector("[data-pin-indicator]")).toBeTruthy();
  });

  it("keeping the toggle button mounted preserves keyboard focus across collapse", () => {
    render(<SideTabRail />);
    const button = screen.getByTitle("layout.sideTabBar.collapse") as HTMLButtonElement;
    button.focus();
    fireEvent.click(button);
    expect(document.activeElement).toBe(button);
    expect(screen.getByTitle("layout.sideTabBar.expand")).toBe(button);
  });

  it("expands the rail before starting a rename from the collapsed rail", () => {
    render(<SideTabRail />);
    fireEvent.click(screen.getByTitle("layout.sideTabBar.collapse"));
    expect(useUIStore.getState().sideTabCollapsed).toBe(true);
    fireEvent.doubleClick(document.querySelector("[data-titlebar-key='session:s1']")!);
    expect(useUIStore.getState().sideTabCollapsed).toBe(false);
    expect(screen.getByRole("textbox")).toBeTruthy();
  });

  it("shows a stack's session count and list button in the collapsed rail", () => {
    useToggleSettingsStore.setState({ values: { "side-tabs": true, "group-tabs-by-host": true } });
    useSessionStore.setState({
      sessions: [session("s1"), { ...session("s2"), connectionId: "conn-s1" }],
      activeSessionId: "s1",
    });
    render(<SideTabRail />);
    fireEvent.click(screen.getByTitle("layout.sideTabBar.collapse"));
    const stack = document.querySelector("[data-titlebar-key='stack:conn-s1']")!;
    expect(stack.textContent).toContain("2");
    expect(screen.getByTestId("stack-chevron-conn-s1")).toBeTruthy();
  });

  it("closes an open stack list when a rename starts from it", async () => {
    useToggleSettingsStore.setState({ values: { "side-tabs": true, "group-tabs-by-host": true } });
    useSessionStore.setState({
      sessions: [session("s1"), { ...session("s2"), connectionId: "conn-s1" }],
      activeSessionId: "s1",
    });
    render(<SideTabRail />);
    fireEvent.click(screen.getByTitle("layout.sideTabBar.collapse"));
    fireEvent.click(screen.getByTestId("stack-chevron-conn-s1"));
    expect(screen.getByTestId("stack-menu-surface")).toBeTruthy();
    fireEvent.doubleClick(document.querySelector("[data-titlebar-key='stack:conn-s1']")!);
    expect(useUIStore.getState().sideTabCollapsed).toBe(false);
    await waitFor(() => expect(screen.queryByTestId("stack-menu-surface")).toBeNull());
  });

  it("resizes from the visible width when UI scaling or the window caps the stored width", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 500 });
    useUIStore.setState({ sideTabWidth: 360 });
    render(<SideTabRail />);
    const handle = screen.getByTestId("side-tab-rail-resize");
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(useUIStore.getState().sideTabWidth).toBe(234);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
    fireEvent.keyDown(screen.getByTestId("side-tab-rail-resize"), { key: "ArrowRight" });
    expect(useUIStore.getState().sideTabWidth).toBe(250);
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
