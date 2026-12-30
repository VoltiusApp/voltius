// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProxmoxService } from "./services";
import type { LxcContainer, LxcSnapshot } from "./types";
import { useProxmox } from "./useProxmox";

const container = (name: string, vmid = 101): LxcContainer => ({ vmid, name, status: "running", mem_mb: 0, disk_gb: 0, pid: 0 });
const snapshot = (name: string): LxcSnapshot => ({ name, is_current: false, timestamp: null, description: "" });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
function mockService() {
  return {
    list: vi.fn<ProxmoxService["list"]>(async (id) => [container(id)]),
    action: vi.fn<ProxmoxService["action"]>(async () => {}),
    openShell: vi.fn<ProxmoxService["openShell"]>(async () => "shell"),
    snapshots: {
      list: vi.fn<ProxmoxService["snapshots"]["list"]>(async () => [snapshot("saved")]),
      create: vi.fn<ProxmoxService["snapshots"]["create"]>(async () => {}),
      rollback: vi.fn<ProxmoxService["snapshots"]["rollback"]>(async () => {}),
      remove: vi.fn<ProxmoxService["snapshots"]["remove"]>(async () => {}),
    },
  };
}
function mount(service = mockService(), sessionId = "a") {
  // The actual callers unmount/key the connected component on session changes.
  return { ...renderHook(() => useProxmox(service, sessionId)), service };
}
afterEach(cleanup);

describe("Proxmox session and snapshot isolation", () => {
  it.each([101, 102])("ignores a late snapshot list when VM %i is opened after leaving VM 101", async (vmid) => {
    const service = mockService();
    const old = deferred<LxcSnapshot[]>();
    service.snapshots.list.mockReturnValueOnce(old.promise);
    const { result } = mount(service);
    act(() => result.current.openSnapshots(101, "one"));
    await waitFor(() => expect(service.snapshots.list).toHaveBeenCalledWith("a", 101));
    act(() => result.current.closeSnapshots());
    act(() => result.current.openSnapshots(vmid, "next"));
    await waitFor(() => expect(result.current.state.snapshots).toEqual([snapshot("saved")]));
    await act(async () => old.resolve([snapshot("old")]));
    expect(result.current.state.snapshots).toEqual([snapshot("saved")]);
  });

  it("ignores an older snapshot refresh error for the same selection", async () => {
    const service = mockService();
    const old = deferred<LxcSnapshot[]>();
    service.snapshots.list.mockReturnValueOnce(old.promise);
    const { result } = mount(service);
    act(() => result.current.openSnapshots(101, "one"));
    await waitFor(() => expect(service.snapshots.list).toHaveBeenCalledTimes(1));
    await act(async () => result.current.fetchSnapshots(101));
    await act(async () => old.reject(new Error("old error")));
    expect(result.current.state.error).toBeNull();
    expect(result.current.state.snapshots).toEqual([snapshot("saved")]);
  });

  it("clears inputs on navigation and permits creation after a snapshot list error", async () => {
    const service = mockService();
    service.snapshots.list.mockRejectedValueOnce(new Error("list failed"));
    const { result } = mount(service);
    act(() => result.current.openSnapshots(101, "one"));
    await waitFor(() => expect(result.current.state.error).toContain("list failed"));
    act(() => { result.current.setSnapshotInput("new"); result.current.setSnapshotDesc("description"); });
    await act(async () => result.current.createSnapshot(101, "new", "description"));
    expect(service.snapshots.create).toHaveBeenCalledWith("a", 101, "new", "description");
    expect(result.current.state.error).toBeNull();
    expect(result.current.state.snapshotInput).toBe("");
    expect(result.current.state.snapshotInputDesc).toBe("");
    act(() => { result.current.setSnapshotInput("old"); result.current.setSnapshotDesc("old description"); });
    act(() => result.current.closeSnapshots());
    act(() => result.current.openSnapshots(102, "two"));
    expect(result.current.state.snapshotInput).toBe("");
    expect(result.current.state.snapshotInputDesc).toBe("");
  });

  it("does not refresh or clear a new snapshot selection after an earlier create", async () => {
    const service = mockService();
    const pending = deferred<void>();
    service.snapshots.create.mockReturnValueOnce(pending.promise);
    const { result } = mount(service);
    act(() => result.current.openSnapshots(101, "one"));
    await waitFor(() => expect(result.current.state.snapshots.length).toBe(1));
    const create = result.current.createSnapshot(101, "old", "");
    act(() => result.current.closeSnapshots());
    act(() => result.current.openSnapshots(102, "two"));
    await waitFor(() => expect(result.current.state.snapshots.length).toBe(1));
    act(() => result.current.setSnapshotInput("new"));
    await act(async () => { pending.resolve(); await create; });
    expect(result.current.state.snapshotInput).toBe("new");
    expect(service.snapshots.list.mock.calls).toEqual([["a", 101], ["a", 102]]);
  });

  it("does not refresh after unmount, or start commands through a detached hook", async () => {
    const service = mockService();
    const action = deferred<void>();
    service.action.mockReturnValueOnce(action.promise);
    const a = mount(service);
    await waitFor(() => expect(a.result.current.state.containers.length).toBe(1));
    const previous = a.result.current;
    const pending = previous.lxcAction(101, "stop");
    a.unmount();
    const b = mount(service, "b");
    await waitFor(() => expect(b.result.current.state.containers).toEqual([container("b")]));
    await act(async () => { action.resolve(); await pending; });
    await expect(previous.lxcAction(101, "stop")).rejects.toThrow();
    await expect(previous.openShell(101)).rejects.toThrow();
    await expect(previous.deleteSnapshot(101, "saved")).rejects.toThrow();
    expect(service.action.mock.calls).toEqual([["a", 101, "stop"]]);
    expect(service.openShell).not.toHaveBeenCalled();
    expect(service.snapshots.remove).not.toHaveBeenCalled();
    expect(service.list.mock.calls).toEqual([["a"], ["b"]]);
  });
});
