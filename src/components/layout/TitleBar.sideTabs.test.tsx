import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, render, screen, cleanup, fireEvent } from "@testing-library/react";
import { useSessionStore } from "@/stores/sessionStore";
import { useLayoutStore } from "@/stores/layoutStore";
import { useUIStore } from "@/stores/uiStore";
import { useToggleSettingsStore } from "@/stores/toggleSettingsStore";
import { useHostTreeStore } from "@/stores/hostTreeStore";
import TitleBar from "./TitleBar";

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

const session = (id: string) => ({
  id, connectionId: `conn-${id}`, connectionName: id, status: "connected" as const, type: "local" as const,
});

beforeEach(() => {
  useUIStore.setState({ activeNav: "terminal" });
  useSessionStore.setState({ sessions: [session("s1")], activeSessionId: "s1" });
  useLayoutStore.setState({ splitTabs: [], activeSplitTabId: null, root: null, splitTabActive: false, titlebarOrder: [] });
});
afterEach(() => {
  useToggleSettingsStore.setState({ values: {} });
  cleanup();
});

describe("TitleBar host tree button", () => {
  it("is absent until the setting is on", () => {
    render(<TitleBar />);
    expect(screen.queryByTitle("layout.hostTree.hide")).toBeNull();
    expect(screen.queryByTitle("layout.hostTree.show")).toBeNull();
  });

  it("hides and shows the tree, in the terminal view only", () => {
    useToggleSettingsStore.setState({ values: { "host-tree": true } });
    useHostTreeStore.setState({ open: true });
    render(<TitleBar />);
    fireEvent.click(screen.getByTitle("layout.hostTree.hide"));
    expect(useHostTreeStore.getState().open).toBe(false);
    fireEvent.click(screen.getByTitle("layout.hostTree.show"));
    expect(useHostTreeStore.getState().open).toBe(true);
    act(() => useUIStore.setState({ activeNav: "hosts" }));
    expect(screen.queryByTitle("layout.hostTree.hide")).toBeNull();
  });
});

describe("TitleBar with side tabs", () => {
  it("leaves tab rendering to the side rail when side tabs are on", () => {
    useToggleSettingsStore.setState({ values: { "side-tabs": true } });
    render(<TitleBar />);
    expect(screen.queryByTestId("titlebar-tab-strip")).toBeNull();
    expect(screen.queryByText("s1")).toBeNull();
  });

  it("renders the horizontal tab strip when side tabs are off", () => {
    useToggleSettingsStore.setState({ values: { "side-tabs": false } });
    render(<TitleBar />);
    expect(screen.getByTestId("titlebar-tab-strip")).toBeTruthy();
    expect(screen.getByText("s1")).toBeTruthy();
  });
});
