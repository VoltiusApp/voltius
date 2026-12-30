import { useCallback, useEffect, useLayoutEffect, useReducer, useRef } from "react";
import type { ProxmoxService } from "./services";
import { reducer, initial } from "./proxmoxReducer";
import type { LxcAction } from "./types";

/** The caller mounts this hook only for a connected Proxmox SSH session and
 * keys its component by session/connection id. A new session gets a new hook. */
export function useProxmox(service: ProxmoxService, sessionId: string) {
  const [state, dispatch] = useReducer(reducer, initial);
  const mounted = useRef(false);
  // Replace the selection on navigation, even when reopening the same VMID.
  const selected = useRef<{ vmid: number; request: number } | null>(null);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; selected.current = null; };
  }, []);

  const fetchContainers = useCallback(async () => {
    if (!mounted.current || selected.current) return;
    dispatch({ type: "SET_LOADING", loading: true });
    try {
      const containers = await service.list(sessionId);
      if (mounted.current && !selected.current) dispatch({ type: "SET_CONTAINERS", containers });
    } catch (e) {
      if (mounted.current && !selected.current) dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, [service, sessionId]);

  const fetchSnapshots = useCallback(async (vmid: number) => {
    const selection = selected.current;
    if (!mounted.current || selection?.vmid !== vmid) return;
    const request = ++selection.request;
    const stillSelected = () => mounted.current && selected.current === selection && selection.request === request;
    dispatch({ type: "SET_LOADING", loading: true });
    try {
      const snapshots = await service.snapshots.list(sessionId, vmid);
      if (stillSelected()) dispatch({ type: "SET_SNAPSHOTS", snapshots });
    } catch (e) {
      if (stillSelected()) dispatch({ type: "SET_ERROR", error: String(e) });
    }
  }, [service, sessionId]);

  useEffect(() => {
    if (state.view === "containers") {
      void fetchContainers();
      const timer = setInterval(() => void fetchContainers(), 5000);
      return () => clearInterval(timer);
    }
    if (state.selectedVmid !== null) void fetchSnapshots(state.selectedVmid);
  }, [state.view, state.selectedVmid, fetchContainers, fetchSnapshots]);

  // Never start a command from a detached panel or a different selection.
  // Once started, let the original promise settle normally (including errors).
  async function mutate(vmid: number | null, request: () => Promise<void>, refresh: () => Promise<void>) {
    const selection = selected.current;
    if (!mounted.current || (selection?.vmid ?? null) !== vmid) throw new Error("Proxmox selection is no longer active");
    await request();
    if (mounted.current && selected.current === selection) await refresh();
  }

  const lxcAction = (vmid: number, action: LxcAction) =>
    mutate(null, () => service.action(sessionId, vmid, action), fetchContainers);

  const createSnapshot = async (vmid: number, name: string, desc: string) => {
    const selection = selected.current;
    await mutate(vmid, () => service.snapshots.create(sessionId, vmid, name, desc || undefined), () => fetchSnapshots(vmid));
    if (mounted.current && selected.current === selection) {
      dispatch({ type: "SET_SNAPSHOT_INPUT", value: "" });
      dispatch({ type: "SET_SNAPSHOT_DESC", value: "" });
    }
  };

  const rollbackSnapshot = (vmid: number, name: string) =>
    mutate(vmid, () => service.snapshots.rollback(sessionId, vmid, name), () => fetchSnapshots(vmid));
  const deleteSnapshot = (vmid: number, name: string) =>
    mutate(vmid, () => service.snapshots.remove(sessionId, vmid, name), () => fetchSnapshots(vmid));

  const openShell = async (vmid: number, vmName?: string) => {
    if (!mounted.current || selected.current) throw new Error("Proxmox selection is no longer active");
    // Opening a shell activates a new terminal before this promise resolves.
    return service.openShell(sessionId, vmid, vmName);
  };

  const openSnapshots = (vmid: number, vmName: string) => {
    if (!mounted.current || selected.current) return;
    selected.current = { vmid, request: 0 };
    dispatch({ type: "OPEN_SNAPSHOTS", vmid, vmName });
  };
  const closeSnapshots = () => {
    selected.current = null;
    dispatch({ type: "CLOSE_SNAPSHOTS" });
  };
  const setSnapshotInput = (value: string) => dispatch({ type: "SET_SNAPSHOT_INPUT", value });
  const setSnapshotDesc = (value: string) => dispatch({ type: "SET_SNAPSHOT_DESC", value });

  return {
    state,
    fetchContainers, fetchSnapshots, lxcAction,
    createSnapshot, rollbackSnapshot, deleteSnapshot, openShell,
    openSnapshots, closeSnapshots, setSnapshotInput, setSnapshotDesc,
  };
}
