import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { useSessionStore } from "@/stores/sessionStore";
import { useLayoutStore } from "@/stores/layoutStore";
import { useUIStore } from "@/stores/uiStore";
import { useToggleSettingsStore } from "@/stores/toggleSettingsStore";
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

  it("numbers tabs in the titlebar's visual order", () => {
    useToggleSettingsStore.setState({ values: { "side-tabs": false } });
    useSessionStore.setState({
      sessions: [session("s1"), session("s2"), session("s3")],
      activeSessionId: "s1",
    });
    useLayoutStore.setState({ titlebarOrder: ["session:s3", "session:s1", "session:s2"], pinnedKeys: [] });
    render(<TitleBar />);
    const numbered = [...document.querySelectorAll<HTMLElement>("[data-titlebar-key]")]
      .map((el) => [el.getAttribute("data-titlebar-key"), el.querySelector("[data-tab-number]")?.textContent]);
    expect(numbered).toEqual([
      ["session:s3", "1"],
      ["session:s1", "2"],
      ["session:s2", "3"],
    ]);
    expect(document.querySelector("[data-tab-number='1']")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("stops numbering past Tab 20", () => {
    useToggleSettingsStore.setState({ values: { "side-tabs": false } });
    const sessions = Array.from({ length: 21 }, (_, i) => session(`s${i + 1}`));
    useSessionStore.setState({ sessions, activeSessionId: "s1" });
    useLayoutStore.setState({ titlebarOrder: [], pinnedKeys: [] });
    render(<TitleBar />);
    expect(document.querySelectorAll("[data-tab-number]")).toHaveLength(20);
    expect(document.querySelector("[data-tab-number='21']")).toBeNull();
  });
});
