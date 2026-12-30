import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginAPI, PluginSession } from "@/plugins/api";
import type { ProxmoxService } from "../services";

const mocks = vi.hoisted(() => ({ active: null as PluginSession | null, api: null as PluginAPI | null }));
vi.mock("@voltius/ui", () => ({ StatusDot: () => null, useActiveSession: () => mocks.active }));
vi.mock("../runtime", () => ({ getProxmoxApi: () => mocks.api, useProxmoxT: () => (key: string) => key }));
import { ProxmoxPanel } from "./ProxmoxPanel";

const session = (id: string): PluginSession => ({ id, connectionId: id, connectionName: id, type: "ssh", status: "connected" });
afterEach(cleanup);

describe("Desktop Proxmox selection lifetime", () => {
  it("does not show or act on a previous host while the next host is being detected", async () => {
    mocks.active = session("a");
    const list = vi.fn<ProxmoxService["list"]>(async (id) => [{ vmid: 101, name: id, status: "running", mem_mb: 0, disk_gb: 0, pid: 0 }]);
    const action = vi.fn(async () => {});
    const detect = vi.fn(async () => ({ distro: "proxmox" }));
    detect.mockResolvedValueOnce({ distro: "proxmox" });
    let detected!: (value: { distro: string }) => void;
    detect.mockImplementationOnce(() => new Promise((resolve) => { detected = resolve; }));
    mocks.api = { connections: { get: detect }, proxmox: { lxc: { list, action, openShell: vi.fn(), snapshots: { list: vi.fn(), create: vi.fn(), rollback: vi.fn(), remove: vi.fn() } } } } as unknown as PluginAPI;
    const { rerender } = render(<ProxmoxPanel />);
    await screen.findByText("a");
    mocks.active = session("b");
    rerender(<ProxmoxPanel />);
    expect(screen.queryByText("a")).toBeNull();
    expect(screen.queryByTitle("hostStop")).toBeNull();
    expect(list).toHaveBeenCalledTimes(1);
    detected({ distro: "proxmox" });
    await screen.findByText("b");
    fireEvent.click(screen.getByTitle("hostStop"));
    await waitFor(() => expect(action).toHaveBeenCalledWith("b", 101, "stop"));
    expect(action).toHaveBeenCalledTimes(1);
  });
});
