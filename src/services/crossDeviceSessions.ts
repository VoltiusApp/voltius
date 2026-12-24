import { revealSession } from "./tabActivation";
import { goToTerminal } from "@/stores/uiStore";
import { resolveRemoteSessions, tombstoneReason, type RemoteSession, type TombstoneReason } from "@/stores/liveSessionManifestCore";
import { useCrossDeviceSessionsStore } from "@/stores/crossDeviceSessionsStore";
import { addSession, mainSessionStore } from "@/stores/sessionStore";
import { findAnyConnection } from "@/stores/connectionStore";
import { getToggle } from "@/stores/toggleSettingsStore";
import { resolveHostAuthTimeout } from "@/stores/connectivitySettingsStore";
import { publishLiveSessionsNow } from "@/services/liveSessionPublisher";
import { sshKillPersistent } from "@/services/ssh";
import { resolveConnectionCredentials } from "@/services/credentials";
import { resolveDirectHop } from "@/services/proxy";
import type { TerminalSession } from "@/types";

function connectionExists(connectionId: string): boolean {
  return findAnyConnection(connectionId) !== undefined;
}

function remote() {
  const { manifests, tombstones } = useCrossDeviceSessionsStore.getState();
  return resolveRemoteSessions({
    manifests: Object.values(manifests),
    myDeviceId: localStorage.getItem("voltius.device_id") ?? "",
    myTombstones: tombstones,
    myOpenSessionIds: mainSessionStore.getState().sessions.map((s) => s.id),
  });
}

/** Live sessions on other devices this one could co-attach right now. */
export function getJoinableSessions(): RemoteSession[] {
  if (!getToggle("cross-device-sessions")) return [];
  return remote().joinable.filter((j) => connectionExists(j.connectionId));
}

/** Co-attach a session another device has open: both stay live, both can type
 * (the multiplexer mirrors all attached clients). Attach-only — if the session
 * died meanwhile, reconnect()'s SESSION_ENDED path tears down and tombstones,
 * which also clears the stale card on every device. */
export async function joinRemoteSession(j: RemoteSession): Promise<void> {
  if (mainSessionStore.getState().sessions.some((s) => s.id === j.sessionId)) {
    revealSession(j.sessionId);
    return;
  }
  const session: TerminalSession = {
    id: j.sessionId,
    connectionId: j.connectionId,
    connectionName: j.connectionName,
    title: j.title,
    status: "connecting",
    persist: true,
    everConnected: true,
    type: "ssh",
  };
  addSession(mainSessionStore.setState, session);
  goToTerminal();

  await mainSessionStore.getState().reconnect(j.sessionId, { restore: true, joinShared: true });
}

/** The host says this session no longer exists (attach probe failed) or the
 * user closed it: drop the tab and tombstone it so other devices' tabs and
 * cards die too. */
export function sessionEnded(sessionId: string, reason: TombstoneReason = "gone"): void {
  mainSessionStore.getState().removeSession(sessionId);
  useCrossDeviceSessionsStore.getState().markClosed(sessionId, reason);
  publishLiveSessionsNow();
}

/** Why a session id was tombstoned locally or by another device. */
export function tombstoneReasonFor(sessionId: string): TombstoneReason | undefined {
  const { manifests, tombstones } = useCrossDeviceSessionsStore.getState();
  return tombstoneReason(
    sessionId,
    tombstones,
    Object.values(manifests),
    localStorage.getItem("voltius.device_id") ?? "",
  );
}

/** Destroy a persistent session on a host this device is not attached to, then
 * tombstone it so its card/tab disappears everywhere. Headless (no tab): reuses
 * the tabless kill command. ProxyJump and interactive-only auth cannot be
 * reached this way — those return `unsupported` so the UI can tell the user to
 * open the session and kill it there. */
export async function killRemoteSession(
  j: RemoteSession,
): Promise<{ ok: true } | { ok: false; reason: "unsupported" | "error" }> {
  const connection = findAnyConnection(j.connectionId);
  if (!connection) return { ok: false, reason: "unsupported" };
  if (connection.jump_hosts?.length) return { ok: false, reason: "unsupported" };

  const creds = await resolveConnectionCredentials(connection);
  if (!creds.password && !creds.privateKey) return { ok: false, reason: "unsupported" };

  let killed: boolean;
  try {
    killed = await sshKillPersistent({
      host: connection.host,
      port: connection.port,
      username: creds.username || connection.username,
      password: creds.password,
      privateKey: creds.privateKey,
      passphrase: creds.passphrase,
      sessionId: j.sessionId,
      legacyAlgorithms: connection.legacy_algorithms,
      authTimeoutSecs: resolveHostAuthTimeout(connection.auth_timeout_secs),
      ...(await resolveDirectHop(connection)),
    });
  } catch {
    return { ok: false, reason: "error" };
  }
  if (!killed) return { ok: false, reason: "error" };

  useCrossDeviceSessionsStore.getState().markClosed(j.sessionId, "closed");
  publishLiveSessionsNow();
  return { ok: true };
}

/** Tear down tabs whose session another device confirmed killed. The killer
 * already published the tombstone, so plain removal — no re-publish. The
 * connected guard keeps a live tab safe; if its multiplexer really died, its
 * own channel close + attach probe end it anyway. */
export function runClosedCheck(): void {
  if (!getToggle("cross-device-sessions")) return;
  const { closedIds } = remote();
  if (closedIds.length === 0) return;
  const { sessions } = mainSessionStore.getState();
  for (const id of closedIds) {
    // A "gone" tombstone (host rebooted, probe failed) is not a deliberate
    // close: leaving that tab to its own reconnect lets restore recreate it.
    if (tombstoneReasonFor(id) !== "closed") continue;
    const session = sessions.find((s) => s.id === id);
    if (session && session.status !== "connected") {
      mainSessionStore.getState().removeSession(id);
    }
  }
}

let started = false;

export function startCrossDeviceSessions(): void {
  if (started) return;
  started = true;
  useCrossDeviceSessionsStore.subscribe((s, prev) => {
    if (s.manifests !== prev.manifests) runClosedCheck();
  });
  runClosedCheck();
}
