import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import i18n from "@/i18n";
import type { Connection, Folder } from "@/types";
import { useConnectionStore } from "@/stores/connectionStore";
import { useFolderStore } from "@/stores/folderStore";
import { useHostTreeStore } from "@/stores/hostTreeStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useToggleSettingsStore } from "@/stores/toggleSettingsStore";
import { HOST_TREE_WIDTH, useUIStore } from "@/stores/uiStore";
import { HostTreePanel } from "./HostTreePanel";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

const host = (id: string, extra: Partial<Connection> = {}) =>
  ({ id, name: id, host: `${id}.example`, port: 22, username: "root", connection_type: "ssh", tags: [], ...extra }) as unknown as Connection;
const folder = { id: "f1", name: "Office", object_type: "connection" } as unknown as Folder;

const connect = vi.fn(async () => "s-new");
const row = (id: string) => document.querySelector<HTMLElement>(`[data-host-tree-host="${id}"]`);

beforeAll(async () => { await i18n.changeLanguage("en"); });
beforeEach(() => {
  connect.mockClear();
  useToggleSettingsStore.setState({ values: { "host-tree": true } });
  useHostTreeStore.setState({ collapsedFolderIds: [], scrollTop: 0 });
  useUIStore.setState({ activeNav: "terminal", sftpPanelOpen: false, homeSortMode: "name-asc", hostTreeOpen: true, hostTreeWidth: HOST_TREE_WIDTH.default });
  useConnectionStore.setState({ connections: [host("web"), host("db", { folder_id: "f1" })] });
  useFolderStore.setState({ folders: [folder] });
  useSessionStore.setState({
    sessions: [{ id: "s1", connectionId: "web", connectionName: "web", status: "connected", type: "ssh" }],
    activeSessionId: "s1",
    connect,
  });
});
afterEach(() => { cleanup(); useToggleSettingsStore.setState({ values: {} }); });

describe("HostTreePanel", () => {
  it("shows nothing until the setting is on, and only in the terminal view", () => {
    useToggleSettingsStore.setState({ values: {} });
    const { rerender } = render(<HostTreePanel />);
    expect(screen.queryByTestId("host-tree")).toBeNull();
    useToggleSettingsStore.setState({ values: { "host-tree": true } });
    useUIStore.setState({ activeNav: "hosts" });
    rerender(<HostTreePanel />);
    expect(screen.queryByTestId("host-tree")).toBeNull();
  });

  it("opens a session on double-click or a key press, not on a single click", () => {
    render(<HostTreePanel />);
    fireEvent.click(row("db")!, { detail: 1 });
    expect(connect).not.toHaveBeenCalled();
    fireEvent.doubleClick(row("db")!);
    expect(connect).toHaveBeenCalledTimes(1);
    fireEvent.click(row("db")!, { detail: 0 });
    expect(connect).toHaveBeenCalledTimes(2);
    expect(connect).toHaveBeenLastCalledWith("db");
  });

  it("marks the host of the active session", () => {
    render(<HostTreePanel />);
    expect(row("web")!.getAttribute("aria-current")).toBe("true");
    expect(row("db")!.getAttribute("aria-current")).toBeNull();
  });

  it("collapses and expands every folder, and remembers it", () => {
    const { unmount } = render(<HostTreePanel />);
    fireEvent.click(screen.getByTitle("Collapse all folders"));
    expect(row("db")).toBeNull();
    unmount();
    render(<HostTreePanel />);
    expect(row("db")).toBeNull();
    fireEvent.click(screen.getByTitle("Expand all folders"));
    expect(row("db")).toBeTruthy();
  });

  it("finds a host inside a collapsed folder", () => {
    useHostTreeStore.setState({ collapsedFolderIds: ["f1"] });
    render(<HostTreePanel />);
    fireEvent.change(screen.getByPlaceholderText("Filter hosts..."), { target: { value: "db" } });
    expect(row("db")).toBeTruthy();
    expect(row("web")).toBeNull();
  });

  it("leaves the folders alone when one is clicked during a search", () => {
    render(<HostTreePanel />);
    const filter = screen.getByPlaceholderText("Filter hosts...");
    fireEvent.change(filter, { target: { value: "db" } });
    fireEvent.click(screen.getByText("Office"));
    fireEvent.change(filter, { target: { value: "" } });
    expect(row("db")).toBeTruthy();
    expect(useHostTreeStore.getState().collapsedFolderIds).toEqual([]);
  });

  it("puts the list back where it was", () => {
    useHostTreeStore.setState({ scrollTop: 120 });
    render(<HostTreePanel />);
    expect(screen.getByTestId("host-tree-list").scrollTop).toBe(120);
  });

  describe("in a list that is still too short for the saved position", () => {
    const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
    const list = () => screen.getByTestId("host-tree-list");
    let max: number;

    // jsdom has no layout: clamp like a browser, and report a changed position with an event afterwards.
    beforeEach(() => {
      vi.useFakeTimers();
      max = 100;
      const positions = new WeakMap<Element, number>();
      Object.defineProperty(Element.prototype, "scrollTop", {
        configurable: true,
        get() { return positions.get(this) ?? 0; },
        set(value: number) {
          const next = Math.min(value, max);
          if (next === (positions.get(this) ?? 0)) return;
          positions.set(this, next);
          setTimeout(() => fireEvent.scroll(this));
        },
      });
      useHostTreeStore.setState({ scrollTop: 900 });
      render(<HostTreePanel />);
      act(() => vi.advanceTimersByTime(500));
    });
    afterEach(() => { Object.defineProperty(Element.prototype, "scrollTop", original); vi.useRealTimers(); });

    const loadTeamHosts = () => {
      max = 5000;
      act(() => useConnectionStore.setState((s) => ({ connections: [...s.connections, host("team")] })));
    };

    it("goes there once the remaining hosts have loaded", () => {
      expect(list().scrollTop).toBe(100);
      expect(useHostTreeStore.getState().scrollTop).toBe(900);
      loadTeamHosts();
      expect(list().scrollTop).toBe(900);
    });

    it("holds the position when more hosts load above it", () => {
      loadTeamHosts();
      // Browsers keep the visible rows in place by moving the position.
      list().scrollTop = 1400;
      act(() => useConnectionStore.setState((s) => ({ connections: [...s.connections, host("another")] })));
      act(() => vi.advanceTimersByTime(500));
      expect(list().scrollTop).toBe(900);
      expect(useHostTreeStore.getState().scrollTop).toBe(900);
    });

    it("stays where the user scrolled to meanwhile", () => {
      list().scrollTop = 40;
      act(() => vi.advanceTimersByTime(1));
      loadTeamHosts();
      act(() => vi.advanceTimersByTime(500));
      expect(list().scrollTop).toBe(40);
      expect(useHostTreeStore.getState().scrollTop).toBe(40);
    });

    it("does not jump when the user opens or closes a folder", () => {
      max = 5000;
      fireEvent.click(screen.getByText("Office"));
      expect(list().scrollTop).toBe(100);
    });
  });

  it("offers the host's menu, whose Edit opens the host on its page", () => {
    render(<HostTreePanel />);
    fireEvent.contextMenu(row("db")!);
    expect(screen.queryByText("Cut")).toBeNull();
    fireEvent.click(screen.getByText("Edit"));
    expect(useUIStore.getState().activeNav).toBe("hosts");
    expect(useUIStore.getState().homePendingAction).toEqual({ action: "edit", id: "db" });
  });

  it("slides away when hidden", () => {
    render(<HostTreePanel />);
    fireEvent.click(screen.getByTitle("Hide hosts"));
    expect(screen.getByTestId("host-tree").style.width).toBe("0px");
  });
});
