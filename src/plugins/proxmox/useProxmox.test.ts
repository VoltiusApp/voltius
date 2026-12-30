// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginSession } from "@/plugins/api";
import type { ProxmoxService } from "./services";
import type { LxcContainer, LxcSnapshot } from "./types";
import { useProxmox } from "./useProxmox";

const session = (id: string, status = "connected", type = "ssh"): PluginSession => ({ id, connectionId: id, connectionName: id, status, type });
const container = (name: string, vmid = 101): LxcContainer => ({ vmid, name, status: "running", mem_mb: 0, disk_gb: 0, pid: 0 });
const snapshot = (name: string, is_current = false): LxcSnapshot => ({ name, is_current, timestamp: null, description: "" });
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
function mount(service = mockService()) {
  const hook = renderHook(({ s, detected }) => useProxmox(service, s, detected), { initialProps: { s: session("a"), detected: true } });
  return { ...hook, service };
}
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("Proxmox session and view isolation", () => {
  it("discards a late successful list from another session including identical VMIDs", async () => {
    const service = mockService();
    const old = deferred<LxcContainer[]>();
    service.list.mockImplementationOnce(() => old.promise);
    const { result, rerender } = mount(service);
    await waitFor(() => expect(service.list).toHaveBeenCalledWith("a"));
    rerender({ s: session("b"), detected: true });
    await waitFor(() => expect(result.current.state.containers).toEqual([container("b")]));
    await act(async () => old.resolve([container("a")]));
    expect(result.current.state.containers).toEqual([container("b")]);
  });
  it("discards a late error after A to B to A", async () => {
    const service = mockService();
    const old = deferred<LxcContainer[]>();
    service.list.mockImplementationOnce(() => old.promise);
    const { result, rerender } = mount(service);
    await waitFor(() => expect(service.list).toHaveBeenCalledTimes(1));
    rerender({ s: session("b"), detected: true });
    await waitFor(() => expect(result.current.state.containers).toEqual([container("b")]));
    rerender({ s: session("a"), detected: true });
    await waitFor(() => expect(result.current.state.containers).toEqual([container("a")]));
    await act(async () => old.reject(new Error("old error")));
    expect(result.current.state.error).toBeNull();
  });
  it("clears selected container, inputs and snapshots on switching hosts", async () => {
    const { result, rerender, service } = mount();
    await waitFor(() => expect(result.current.state.containers.length).toBe(1));
    act(() => result.current.openSnapshots(101, "a"));
    await waitFor(() => expect(result.current.state.snapshots.length).toBe(1));
    act(() => { result.current.setSnapshotInput("old"); result.current.setSnapshotDesc("old description"); });
    rerender({ s: session("b"), detected: true });
    expect(result.current.state.view).toBe("containers");
    expect(result.current.state.selectedVmid).toBeNull();
    expect(result.current.state.snapshotInput).toBe("");
    expect(result.current.state.snapshotInputDesc).toBe("");
    expect(result.current.state.snapshots).toEqual([]);
    await waitFor(() => expect(service.list).toHaveBeenCalledWith("b"));
    expect(service.snapshots.list).not.toHaveBeenCalledWith("b", 101);
  });
  it("drops snapshot results after going back and selecting another VM", async () => {
    const service = mockService();
    service.list.mockResolvedValue([container("one"), container("two", 102)]);
    const old = deferred<LxcSnapshot[]>();
    service.snapshots.list.mockImplementationOnce(() => old.promise);
    const { result } = mount(service);
    await waitFor(() => expect(result.current.state.containers.length).toBe(2));
    act(() => result.current.openSnapshots(101, "one"));
    await waitFor(() => expect(service.snapshots.list).toHaveBeenCalledWith("a", 101));
    act(() => result.current.closeSnapshots());
    act(() => result.current.openSnapshots(102, "two"));
    await waitFor(() => expect(result.current.state.snapshots).toEqual([snapshot("saved")]));
    await act(async () => old.resolve([snapshot("old")]));
    expect(result.current.state.snapshots).toEqual([snapshot("saved")]);
  });
  it("never reads or invokes actions without connected SSH and positive detection", async () => {
    const service = mockService();
    const { result, rerender } = renderHook(({ s, detected }) => useProxmox(service, s, detected), { initialProps: { s: session("a"), detected: false } });
    await act(async () => result.current.fetchContainers());
    await expect(result.current.lxcAction(101, "stop")).rejects.toThrow();
    await expect(result.current.openShell(101)).rejects.toThrow();
    rerender({ s: session("a", "connected", "local"), detected: true });
    await act(async () => result.current.fetchContainers());
    rerender({ s: session("a", "disconnected"), detected: true });
    await act(async () => result.current.fetchContainers());
    expect(service.list).not.toHaveBeenCalled();
    expect(service.action).not.toHaveBeenCalled();
    expect(service.openShell).not.toHaveBeenCalled();
  });
  it("rejects captured container callbacks after switching session and returning", async () => {
    const { result, rerender, service } = mount();
    await waitFor(() => expect(result.current.state.containers.length).toBe(1));
    const previous = result.current;
    rerender({ s: session("b"), detected: true });
    await waitFor(() => expect(result.current.state.containers).toEqual([container("b")]));
    rerender({ s: session("a"), detected: true });
    await waitFor(() => expect(result.current.state.containers).toEqual([container("a")]));
    await expect(previous.lxcAction(101, "stop")).rejects.toThrow();
    await expect(previous.openShell(101)).rejects.toThrow();
    act(() => previous.openSnapshots(101, "a"));
    expect(result.current.state.view).toBe("containers");
    expect(service.action).not.toHaveBeenCalled();
    expect(service.openShell).not.toHaveBeenCalled();
    await act(async () => result.current.lxcAction(101, "restart"));
    expect(service.action).toHaveBeenCalledWith("a", 101, "restart");
  });
  it("rejects stale snapshot mutations even after reopening the same VM", async () => {
    const { result, service } = mount();
    await waitFor(() => expect(result.current.state.containers.length).toBe(1));
    act(() => result.current.openSnapshots(101, "a"));
    await waitFor(() => expect(result.current.state.snapshots.length).toBe(1));
    const previous = result.current;
    act(() => result.current.closeSnapshots());
    act(() => result.current.openSnapshots(101, "a"));
    await waitFor(() => expect(result.current.state.snapshots.length).toBe(1));
    await expect(previous.createSnapshot(101, "old", "")).rejects.toThrow();
    await expect(previous.rollbackSnapshot(101, "saved")).rejects.toThrow();
    await expect(previous.deleteSnapshot(101, "saved")).rejects.toThrow();
    expect(service.snapshots.create).not.toHaveBeenCalled();
    expect(service.snapshots.rollback).not.toHaveBeenCalled();
    expect(service.snapshots.remove).not.toHaveBeenCalled();
    await act(async () => result.current.rollbackSnapshot(101, "saved"));
    expect(service.snapshots.rollback).toHaveBeenCalledWith("a", 101, "saved");
  });
  it("does not refresh the new host after an earlier mutation completes", async () => {
    const service = mockService();
    const action = deferred<void>();
    service.action.mockReturnValueOnce(action.promise);
    const { result, rerender } = mount(service);
    await waitFor(() => expect(result.current.state.containers.length).toBe(1));
    const pending = result.current.lxcAction(101, "stop");
    rerender({ s: session("b"), detected: true });
    await waitFor(() => expect(result.current.state.containers).toEqual([container("b")]));
    await act(async () => { action.resolve(); await pending; });
    expect(service.list.mock.calls).toEqual([["a"], ["b"]]);
  });
  it("coalesces overlapping polls and manual refresh", async () => {
    vi.useFakeTimers();
    const service = mockService();
    const old = deferred<LxcContainer[]>();
    service.list.mockReturnValueOnce(old.promise);
    const { result } = mount(service);
    await act(async () => { await Promise.resolve(); });
    expect(service.list).toHaveBeenCalledTimes(1);
    act(() => { void result.current.fetchContainers(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(service.list).toHaveBeenCalledTimes(1);
    await act(async () => old.resolve([container("a")]));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(service.list).toHaveBeenCalledTimes(2);
  });
});
