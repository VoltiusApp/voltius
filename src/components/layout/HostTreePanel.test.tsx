import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import i18n from "@/i18n";
import type { Connection, Folder } from "@/types";
import { useConnectionStore } from "@/stores/connectionStore";
import { useFolderStore } from "@/stores/folderStore";
import { HOST_TREE_WIDTH, useHostTreeStore } from "@/stores/hostTreeStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useToggleSettingsStore } from "@/stores/toggleSettingsStore";
import { useUIStore } from "@/stores/uiStore";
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
  useHostTreeStore.setState({ open: true, width: HOST_TREE_WIDTH.default, collapsedFolderIds: [], scrollTop: 0 });
  useUIStore.setState({ activeNav: "terminal", sftpPanelOpen: false, homeSortMode: "name-asc" });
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

  it("puts the list back where it was", () => {
    useHostTreeStore.setState({ scrollTop: 120 });
    render(<HostTreePanel />);
    expect(screen.getByTestId("host-tree-list").scrollTop).toBe(120);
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
