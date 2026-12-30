import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from "react";
import type { PluginSession } from "@/plugins/api";
import type { ProxmoxService } from "./services";
import { reducer, initial, type Action } from "./proxmoxReducer";
import type { LxcAction, ProxmoxState } from "./types";

type Scope = object;
type ScopedState = { scope: Scope | null; revision: number; state: ProxmoxState };
function scopedReducer(current: ScopedState, update: { scope: Scope; revision: number; action: Action }): ScopedState {
  const sameScope = current.scope === update.scope;
  const revision = sameScope ? current.revision : 0;
  // Navigation and an IPC result may be batched in one React commit. Reject a
  // result queued for the preceding view even before layout effects invalidate it.
  if (revision !== update.revision) return current;
  const navigates = update.action.type === "OPEN_SNAPSHOTS" || update.action.type === "CLOSE_SNAPSHOTS";
  return { scope: update.scope, revision: revision + (navigates ? 1 : 0), state: reducer(sameScope ? current.state : initial, update.action) };
}

/** Session-scoped LXC state. Each committed session/host and view has its own
 * lifetime, including A → B → A and reconnects. Old IPC cannot be cancelled,
 * but neither its results nor callbacks may affect a different lifetime. */
export function useProxmox(
  service: ProxmoxService,
  session: PluginSession | undefined,
  isProxmoxHost: boolean,
) {
  const sessionId = session?.id ?? "";
  const ready = !!session && session.type === "ssh" && session.status === "connected";
  const enabled = ready && isProxmoxHost;
  const scope = useMemo(() => ({}), [service, sessionId, session?.connectionId, session?.status, session?.type, enabled]);
  const [stored, dispatch] = useReducer(scopedReducer, { scope: null, revision: 0, state: initial });
  // Do not expose the previous host's state even for the first render after a switch.
  const state = enabled && stored.scope === scope ? stored.state : initial;
  const revision = stored.scope === scope ? stored.revision : 0;
  const view = useMemo(() => ({ pending: null as Promise<void> | null }), [scope, revision]);
  const current = useRef<{ view: typeof view; state: ProxmoxState } | null>(null);
  useLayoutEffect(() => {
    current.current = enabled ? { view, state } : null;
    return () => { current.current = null; };
  }, [enabled, view, state]);

  const active = useCallback(() => current.current?.view === view, [view]);
  const send = useCallback((action: Action) => {
    if (active()) dispatch({ scope, revision, action });
  }, [active, scope, revision]);
  const read = useCallback((request: () => Promise<Action>): Promise<void> => {
    if (!active()) return Promise.resolve();
    // Coalesce manual refresh, polling and post-action refresh in this view.
    if (view.pending) return view.pending;
    send({ type: "SET_LOADING", loading: true });
    const pending = Promise.resolve().then(async () => {
      if (!active()) return;
      try { send(await request()); }
      catch (e) { send({ type: "SET_ERROR", error: String(e) }); }
    }).finally(() => { if (view.pending === pending) view.pending = null; });
    view.pending = pending;
    return pending;
  }, [active, send, view]);

  const fetchContainers = useCallback(() => {
    if (current.current?.state.view !== "containers") return Promise.resolve();
    return read(async () => ({ type: "SET_CONTAINERS", containers: await service.list(sessionId) }));
  }, [read, service, sessionId]);
  const fetchSnapshots = useCallback((vmid: number) => {
    if (current.current?.state.view !== "snapshots" || current.current.state.selectedVmid !== vmid) return Promise.resolve();
    return read(async () => ({ type: "SET_SNAPSHOTS", snapshots: await service.snapshots.list(sessionId, vmid) }));
  }, [read, service, sessionId]);

  useEffect(() => {
    if (!enabled) return;
    if (state.view === "containers") {
      void fetchContainers();
      const timer = setInterval(() => void fetchContainers(), 5000);
      return () => clearInterval(timer);
    }
    if (state.selectedVmid !== null) void fetchSnapshots(state.selectedVmid);
  }, [enabled, state.view, state.selectedVmid, fetchContainers, fetchSnapshots]);

  function selectionError(): never {
    throw new Error("Proxmox selection is no longer active");
  }
  function requireContainer(vmid: number, name?: string) {
    const s = current.current?.state;
    if (!active() || s?.view !== "containers" || s.error ||
      !s.containers.some((c) => c.vmid === vmid && (name === undefined || c.name === name))) selectionError();
  }
  function requireSnapshot(vmid: number, name?: string) {
    const s = current.current?.state;
    if (!active() || s?.view !== "snapshots" || s.selectedVmid !== vmid || s.error ||
      (name !== undefined && !s.snapshots.some((snap) => snap.name === name && !snap.is_current))) selectionError();
  }
  async function mutate(request: () => Promise<void>, refresh: () => Promise<void>) {
    try { await request(); }
    catch (e) { if (active()) throw e; return; }
    // A read already in flight may predate the mutation. Do not treat it as
    // the post-mutation refresh. Wait, then request fresh data if still current.
    if (active() && view.pending) await view.pending;
    if (active()) await refresh();
  }
  const lxcAction = async (vmid: number, action: LxcAction) => {
    requireContainer(vmid);
    await mutate(() => service.action(sessionId, vmid, action), fetchContainers);
  };
  const createSnapshot = async (vmid: number, name: string, desc: string) => {
    requireSnapshot(vmid);
    await mutate(() => service.snapshots.create(sessionId, vmid, name, desc || undefined), () => fetchSnapshots(vmid));
  };
  const rollbackSnapshot = async (vmid: number, name: string) => {
    requireSnapshot(vmid, name);
    await mutate(() => service.snapshots.rollback(sessionId, vmid, name), () => fetchSnapshots(vmid));
  };
  const deleteSnapshot = async (vmid: number, name: string) => {
    requireSnapshot(vmid, name);
    await mutate(() => service.snapshots.remove(sessionId, vmid, name), () => fetchSnapshots(vmid));
  };
  const openShell = async (vmid: number, vmName?: string) => {
    requireContainer(vmid, vmName);
    try {
      const id = await service.openShell(sessionId, vmid, vmName);
      if (active()) return id;
    } catch (e) { if (active()) throw e; }
    return selectionError();
  };
  const openSnapshots = (vmid: number, vmName: string) => {
    // This handler may outlive its row. Ignore stale navigation, as for reads.
    if (active() && current.current?.state.view === "containers" && !current.current.state.error &&
      current.current.state.containers.some((c) => c.vmid === vmid && c.name === vmName)) {
      send({ type: "OPEN_SNAPSHOTS", vmid, vmName });
    }
  };
  const closeSnapshots = () => send({ type: "CLOSE_SNAPSHOTS" });
  const setSnapshotInput = (value: string) => send({ type: "SET_SNAPSHOT_INPUT", value });
  const setSnapshotDesc = (value: string) => send({ type: "SET_SNAPSHOT_DESC", value });

  return {
    state, ready, sessionId,
    fetchContainers, fetchSnapshots, lxcAction,
    createSnapshot, rollbackSnapshot, deleteSnapshot, openShell,
    openSnapshots, closeSnapshots, setSnapshotInput, setSnapshotDesc,
  };
}
