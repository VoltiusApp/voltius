import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { useSessionStore } from "@/stores/sessionStore";
import { useLayoutStore } from "@/stores/layoutStore";
import { useUIStore } from "@/stores/uiStore";
import { useToggleSettingsStore } from "@/stores/toggleSettingsStore";
import { useDragStore } from "@/stores/dragStore";
import TitleBar from "./TitleBar";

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
vi.mock("@/components/shared/PickerSurface", async () => {
  const { useAnchoredPopover } = await import("@/hooks/useAnchoredPopover");
  return {
    PickerSurface: ({ open, onClose, anchorRef, children }: { open: boolean; onClose: () => void; anchorRef: { readonly current: HTMLElement | null }; children: React.ReactNode }) => {
      const popover = useAnchoredPopover(open, onClose, anchorRef);
      return open ? <div ref={popover.panelRef} data-testid="stack-menu">{children}</div> : null;
    },
  };
});

const focusSession = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useTerminal", async () => {
  const actual = await vi.importActual<typeof import("@/hooks/useTerminal")>("@/hooks/useTerminal");
  return { ...actual, focusSession };
});

const s = (id: string, connectionId: string, extra = {}) => ({ id, connectionId, connectionName: connectionId, status: "connected" as const, type: "ssh" as const, ...extra });

beforeEach(() => {
  focusSession.mockClear();
  useUIStore.setState({ activeNav: "terminal", hostPanelPinned: false });
  useDragStore.setState({ lastDragEndedAt: 0, isDragging: false });
  useToggleSettingsStore.setState({ values: { "group-tabs-by-host": false, "tab-number": false } });
});

afterEach(cleanup);

describe("tab numbers", () => {
  it("shows no numbers when the toggle is off", () => {
    useSessionStore.setState({
      sessions: [s("a", "hostA"), s("b", "hostB"), s("c", "hostC")],
      activeSessionId: "a",
    });
    useLayoutStore.setState({ splitTabs: [], activeSplitTabId: null, root: null, splitTabActive: false, titlebarOrder: [], pinnedKeys: [] });
    useToggleSettingsStore.setState({ values: { "tab-number": false } });

    render(<TitleBar />);
    expect(document.querySelector("[data-tab-number]")).toBeNull();
  });

  it("numbers tabs 1-based when the toggle is on", () => {
    useSessionStore.setState({
      sessions: [s("a", "hostA"), s("b", "hostB"), s("c", "hostC")],
      activeSessionId: "a",
    });
    useLayoutStore.setState({ splitTabs: [], activeSplitTabId: null, root: null, splitTabActive: false, titlebarOrder: [], pinnedKeys: [] });
    useToggleSettingsStore.setState({ values: { "tab-number": true } });

    render(<TitleBar />);
    const numbers = document.querySelectorAll("[data-tab-number]");
    expect(numbers).toHaveLength(3);
    expect(numbers[0].textContent).toBe("1");
    expect(numbers[1].textContent).toBe("2");
    expect(numbers[2].textContent).toBe("3");
  });

  it("only numbers the non-compact tabs — pinned tabs show no number", () => {
    // Pin the first session so it renders compact in the horizontal strip.
    useSessionStore.setState({
      sessions: [s("a", "hostA"), s("b", "hostB"), s("c", "hostC")],
      activeSessionId: "a",
    });
    useLayoutStore.setState({
      splitTabs: [],
      activeSplitTabId: null,
      root: null,
      splitTabActive: false,
      titlebarOrder: ["session:a", "session:b", "session:c"],
      pinnedKeys: ["session:a"],
    });
    useToggleSettingsStore.setState({ values: { "tab-number": true } });

    render(<TitleBar />);
    const numbers = document.querySelectorAll("[data-tab-number]");
    // Tab 1 is pinned (compact → no number), tabs 2 and 3 have numbers.
    expect(numbers).toHaveLength(2);
    expect(numbers[0].textContent).toBe("2");
    expect(numbers[1].textContent).toBe("3");
  });

  it("numbers stacks when the toggle is on", () => {
    useSessionStore.setState({
      sessions: [s("a", "hostA"), s("b", "hostA"), s("c", "hostB")],
      activeSessionId: "a",
    });
    useLayoutStore.setState({ splitTabs: [], activeSplitTabId: null, root: null, splitTabActive: false, titlebarOrder: [], pinnedKeys: [] });
    useToggleSettingsStore.setState({ values: { "group-tabs-by-host": true, "tab-number": true } });

    render(<TitleBar />);
    const numbers = document.querySelectorAll("[data-tab-number]");
    // Two tabs: one stack (hostA) + one session (hostB)
    expect(numbers).toHaveLength(2);
    expect(numbers[0].textContent).toBe("1");
    expect(numbers[1].textContent).toBe("2");
  });
});