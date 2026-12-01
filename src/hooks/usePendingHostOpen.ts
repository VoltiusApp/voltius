import { useEffect, useMemo, useRef } from "react";
import { useAllConnections } from "@/hooks/useAllConnections";
import { useAppLockStore } from "@/stores/appLockStore";
import { usePendingConnectStore } from "@/services/launcherShortcuts";

/** How long a shortcut waits for its host to show up (vaults still loading) before giving up. */
export const MISSING_HOST_GRACE_MS = 4000;

/**
 * Opens the host a shortcut asked for (Android's launcher shortcuts, a desktop
 * shortcut file) once the app is unlocked and the host is known, giving team
 * vaults that still load a moment; `onGone` when it never shows up.
 */
export function usePendingHostOpen(open: (hostId: string) => void, onGone: (hostId: string) => void): void {
  const connections = useAllConnections();
  const locked = useAppLockStore((s) => s.kind !== null);
  const pending = usePendingConnectStore((s) => s.hostId);
  // Fresh closures every render; read through refs so the effect (and its grace
  // timer) only re-runs when the request, the lock or the hosts change.
  const openRef = useRef(open);
  openRef.current = open;
  const goneRef = useRef(onGone);
  goneRef.current = onGone;
  const ids = useMemo(() => new Set(connections.map((c) => c.id)), [connections]);

  useEffect(() => {
    if (!pending || locked) return;
    if (ids.has(pending)) {
      usePendingConnectStore.getState().clear();
      openRef.current(pending);
      return;
    }
    const timer = setTimeout(() => {
      if (usePendingConnectStore.getState().hostId !== pending) return;
      usePendingConnectStore.getState().clear();
      goneRef.current(pending);
    }, MISSING_HOST_GRACE_MS);
    return () => clearTimeout(timer);
  }, [pending, locked, ids]);
}
