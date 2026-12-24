import { onForeground, onNetworkBack } from "@/lib/networkSignals";
import { connectionForSession, useSessionStore } from "./sessionStore";
import { serialAutoReconnectEnabled } from "./serialAutoReconnect";
import { inBackground } from "@/services/authPrompt";
import {
  CATCH_UP_DELAYS_MS,
  type BackoffStore,
  handleSessionClosed,
  NETWORK_SESSION_TYPES,
  runBackoff,
  sleepingBackoffs,
  strandedByNetwork,
  wakeBackoff,
} from "./reconnectBackoffCore";

const liveStore = (restore: boolean, createIfGone: boolean, initialCwd?: string): BackoffStore => ({
  status: (id) => useSessionStore.getState().sessions.find((s) => s.id === id)?.status,
  exists: (id) => useSessionStore.getState().sessions.some((s) => s.id === id),
  markReconnecting: (id) => useSessionStore.getState().markConnecting(id),
  markConnected: (id) => useSessionStore.getState().markConnected(id),
  markError: (id, msg, code, identityPick) => useSessionStore.getState().markError(id, msg, code, identityPick),
  setWait: (id, wait) => useSessionStore.getState().setReconnectWait(id, wait),
  online: (id) =>
    navigator.onLine !== false || !NETWORK_SESSION_TYPES.has(useSessionStore.getState().sessions.find((s) => s.id === id)?.type ?? ""),
  // Nobody is at the tab: a server's question is filled from a stored TOTP secret or refused, never asked.
  attempt: (id) => inBackground(id, () => useSessionStore.getState().reconnectAttempt(id, {
    restore,
    ...(createIfGone ? { createIfGone: true } : {}),
    ...(initialCwd ? { initialCwd } : {}),
  })),
  sessionEnded: (id) => {
    void import("@/services/crossDeviceSessions").then(({ sessionEnded }) => sessionEnded(id, "gone"));
  },
});

/** `restore` replays the multiplexer history into a tab whose buffer is still empty. */
export function reconnectWithBackoff(
  sessionId: string,
  { restore = false, createIfGone = false, initialCwd, catchUp }: { restore?: boolean; createIfGone?: boolean; initialCwd?: string; catchUp?: readonly number[] } = {},
): Promise<boolean> {
  // The drop may be another device closing a shared session — pull manifests
  // now so the tombstone can tear this tab down instead of the loop retrying.
  const s = useSessionStore.getState().sessions.find((x) => x.id === sessionId);
  if (s?.type === "ssh" && s.persist) {
    void import("@/services/sync").then(({ syncInBackground }) => syncInBackground().catch(() => {}));
  }
  return runBackoff(sessionId, liveStore(restore, createIfGone, initialCwd), catchUp);
}

/** A host that never connected may be a typo, so it only gets a short catch-up, never the endless loop. */
export function resumeIfStranded(sessionId: string, { restore = false, createIfGone = false, initialCwd }: { restore?: boolean; createIfGone?: boolean; initialCwd?: string } = {}): void {
  const s = useSessionStore.getState().sessions.find((x) => x.id === sessionId);
  if (!s || !strandedByNetwork(s)) return;
  void reconnectWithBackoff(sessionId, { restore, createIfGone, initialCwd, catchUp: s.everConnected ? undefined : CATCH_UP_DELAYS_MS });
}

const WAKE_JITTER_MS = 1000;
const WAKE_MIN_GAP_MS = 5000;
let lastWakeAll = 0;

function wakeAllBackoffs(): void {
  const now = Date.now();
  if (now - lastWakeAll < WAKE_MIN_GAP_MS) return;
  lastWakeAll = now;
  // Jittered so a dozen tabs on one host do not all handshake in the same instant.
  for (const id of sleepingBackoffs()) setTimeout(() => wakeBackoff(id), Math.random() * WAKE_JITTER_MS);
}

function networkBack(): void {
  lastWakeAll = 0;
  wakeAllBackoffs();
  for (const s of useSessionStore.getState().sessions) resumeIfStranded(s.id);
}

export function startNetworkWatch(): () => void {
  const offs = [onNetworkBack(networkBack), onForeground(wakeAllBackoffs)];
  return () => offs.forEach((off) => off());
}

/** `handleSessionClosed` bound to the live stores — every terminal view routes
 * its channel-closed event through this. */
export function sessionClosed(sessionType: string, sessionId: string, remoteExit: boolean): void {
  handleSessionClosed(
    sessionType,
    sessionId,
    {
      status: (id) => useSessionStore.getState().sessions.find((s) => s.id === id)?.status,
      autoReconnect: (id) => {
        const sess = useSessionStore.getState().sessions.find((s) => s.id === id);
        return !sess || serialAutoReconnectEnabled(sess, connectionForSession(sess));
      },
      markDisconnected: (id) => useSessionStore.getState().markDisconnected(id),
      reconnectWithBackoff,
      endSession: (id) => {
        // The shell is already gone; this drops the transport and the tab.
        const persist = !!useSessionStore.getState().sessions.find((s) => s.id === id)?.persist;
        void import("@/services/closeSession").then(({ closeSession }) => closeSession(id));
        if (persist) void import("@/services/crossDeviceSessions").then(({ sessionEnded }) => sessionEnded(id, "closed"));
      },
    },
    remoteExit,
  );
}
