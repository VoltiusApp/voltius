import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginAPI, PluginSession } from "@/plugins/api";
import type { ProxmoxService } from "../services";

const mocks = vi.hoisted(() => ({ active: null as PluginSession | null, api: null as PluginAPI | null }));
vi.mock("@voltius/ui", () => ({
  StatusDot: () => null,
  useActiveSession: () => mocks.active,
  ConfirmModal: ({ onConfirm }: { onConfirm: () => void }) => <button onClick={onConfirm}>Confirm</button>,
}));
vi.mock("../runtime", () => ({ getProxmoxApi: () => mocks.api, useProxmoxT: () => (key: string) => key }));
import { ProxmoxPanel } from "./ProxmoxPanel";

const session = (id: string): PluginSession => ({ id, connectionId: id, connectionName: id, type: "ssh", status: "connected" });
afterEach(cleanup);

describe("Desktop Proxmox selection lifetime", () => {
  function setup() {
    mocks.active = session("a");
    const list = vi.fn<ProxmoxService["list"]>(async (id) => [{ vmid: 101, name: id, status: "running", mem_mb: 0, disk_gb: 0, pid: 0 }]);
    const action = vi.fn<ProxmoxService["action"]>(async () => {});
    const openShell = vi.fn<ProxmoxService["openShell"]>(async () => "shell");
    const snapshots = {
      list: vi.fn<ProxmoxService["snapshots"]["list"]>(async (id) => [{ name: `saved-${id}`, timestamp: null, description: "", is_current: false }]),
      create: vi.fn<ProxmoxService["snapshots"]["create"]>(async () => {}),
      rollback: vi.fn<ProxmoxService["snapshots"]["rollback"]>(async () => {}),
      remove: vi.fn<ProxmoxService["snapshots"]["remove"]>(async () => {}),
    };
    const detect = vi.fn(async () => ({ distro: "proxmox" }));
    const toast = vi.fn();
    const setActiveNav = vi.fn();
    mocks.api = { connections: { get: detect }, proxmox: { lxc: { list, action, openShell, snapshots } }, notifications: { toast }, ui: { setActiveNav } } as unknown as PluginAPI;
    const rendered = render(<ProxmoxPanel />);
    const switchTo = (next: PluginSession) => { mocks.active = next; rendered.rerender(<ProxmoxPanel />); };
    return { list, action, openShell, snapshots, detect, toast, setActiveNav, switchTo };
  }

  it("does not show or act on a previous host while the next host is being detected", async () => {
    const { switchTo, list, action, detect } = setup();
    await screen.findByText("a");
    let detected!: (value: { distro: string }) => void;
    detect.mockImplementationOnce(() => new Promise((resolve) => { detected = resolve; }));
    switchTo(session("b"));
    expect(screen.queryByText("a")).toBeNull();
    expect(screen.queryByTitle("hostStop")).toBeNull();
    expect(list).toHaveBeenCalledTimes(1);
    detected({ distro: "proxmox" });
    await screen.findByText("b");
    fireEvent.click(screen.getByTitle("hostStop"));
    await waitFor(() => expect(action).toHaveBeenCalledWith("b", 101, "stop"));
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("clears snapshots on switching hosts with identical VMIDs before allowing deletion", async () => {
    const { switchTo, snapshots } = setup();
    await screen.findByText("a");
    fireEvent.click(screen.getByTitle("snapshotsAction"));
    await screen.findByText("saved-a");
    fireEvent.change(screen.getByPlaceholderText("newSnapshotPlaceholder"), { target: { value: "draft-a" } });
    switchTo(session("b"));
    expect(screen.queryByTitle("deleteSnapshot")).toBeNull();
    expect(screen.queryByText("saved-a")).toBeNull();
    await screen.findByText("b");
    expect(snapshots.list.mock.calls).toEqual([["a", 101]]);
    fireEvent.click(screen.getByTitle("snapshotsAction"));
    await screen.findByText("saved-b");
    expect((screen.getByPlaceholderText("newSnapshotPlaceholder") as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getByTitle("deleteSnapshot"));
    fireEvent.click(screen.getByText("Confirm"));
    await waitFor(() => expect(snapshots.remove).toHaveBeenCalledWith("b", 101, "saved-b"));
    expect(snapshots.remove).toHaveBeenCalledTimes(1);
  });

  it("navigates to a successfully opened shell even after the old panel unmounts", async () => {
    const { switchTo, openShell, toast, setActiveNav } = setup();
    let resolve!: (value: string) => void;
    openShell.mockImplementationOnce(() => new Promise((res) => { resolve = res; }));
    await screen.findByText("a");
    fireEvent.click(screen.getByTitle("openShell"));
    expect(openShell).toHaveBeenCalledWith("a", 101, "a");
    switchTo({ ...session("shell"), type: "local" });
    await act(async () => resolve("shell"));
    expect(setActiveNav).toHaveBeenCalledWith("terminal", "shell");
    expect(toast).not.toHaveBeenCalled();
  });

  it("shows a failed action after switching to another host", async () => {
    const { switchTo, action, list, toast } = setup();
    let reject!: (reason: unknown) => void;
    action.mockImplementationOnce(() => new Promise((_res, rej) => { reject = rej; }));
    await screen.findByText("a");
    fireEvent.click(screen.getByTitle("hostStop"));
    switchTo(session("b"));
    await screen.findByText("b");
    await act(async () => reject(new Error("stop failed")));
    expect(toast).toHaveBeenCalledWith("actionFailed", { severity: "error" });
    expect(action.mock.calls).toEqual([["a", 101, "stop"]]);
    expect(list.mock.calls).toEqual([["a"], ["b"]]);
  });

  it("shows not detected for a connected local terminal and does not query Proxmox", async () => {
    const { switchTo, list, detect } = setup();
    await screen.findByText("a");
    switchTo({ ...session("local"), type: "local" });
    expect(screen.getByText("notDetectedTitle")).toBeTruthy();
    expect(screen.queryByText("noActiveSession")).toBeNull();
    expect(detect).toHaveBeenCalledTimes(1);
    expect(list.mock.calls).toEqual([["a"]]);
  });
});
