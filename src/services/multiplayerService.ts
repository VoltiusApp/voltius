import { invoke } from "@/lib/invoke";
import i18n from "@/i18n";
import { clearIdentityCache, ensureIdentity } from "@/services/identity";
import { useVaultKeysStore } from "@/stores/vaultKeysStore";
import * as teamService from "@/services/teamService";
import { freshPublicKeys, type InviteTarget } from "@/services/teamSharing";
import { appFetch } from "@/services/http";
import { fetchAuth } from "@/services/authFetch";
import { currentJwt } from "@/services/authTokens";
import { normalizeShortCode } from "@/services/shortCode";
import { openXChaCha20Poly1305, sealXChaCha20Poly1305 } from "@/services/crypto/xchacha";
import { base64ToBytes, bytesToBase64 } from "@/utils/base64";
import { appendOutputBuffer, drainOutputBuffer, type OutputBuffers } from "@/utils/outputBuffer";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ActiveSession {
  id: string;
  /** Null for a stranger who hasn't accepted yet — the host name is withheld until then. */
  connection_name: string | null;
  host_user_id: string;
  host_public_key: string;
  visibility: string;
  created_at: string;
  participant_count: number;
  /** Included when the server returns full participant info. */
  participants?: Participant[];
  /** Vault scope(s) this session is shared with. Absent for invite-link sessions. */
  vault_ids?: string[];
  /** Set when this session reached me through an individual invite (#66). */
  invited_by?: string | null;
  /** `invited_by`'s handle, resolved by the server from its own `users` table. */
  invited_by_handle?: string | null;
  /** Everyone the host has individually invited (#66). Only set for the host. */
  invitee_ids?: string[];
}

export interface Participant {
  user_id: string;
  handle: string;
}

export interface SessionCallbacks {
  onOutput: (data: Uint8Array) => void;
  onInput: (data: Uint8Array, from: string) => void;
  onControlUpdate: (holderId: string, requesterId: string | null) => void;
  onParticipantJoined: (participant: Participant) => void;
  onParticipantLeft: (userId: string) => void;
  onParticipantList: (participants: Participant[]) => void;
  onSessionEnded: (reason?: string) => void;
  /** Host: the server admitted `userId` through the link and wants the key wrapped for them. */
  onKeyRequest?: (userId: string) => void;
  /** Guest: the host has wrapped the key for me; `my-key` now returns it. */
  onKeyReady?: () => void;
  /** Host: the terminal's serialized state, sent so the server can redraw every guest. */
  onSnapshotRequest?: () => Promise<string | null>;
  /** True once the server, or for a guest the host, has been gone for a few seconds; false when back. */
  onReconnecting?: (reconnecting: boolean) => void;
}

// ─── XChaCha20-Poly1305 helpers ───────────────────────────────────────────────

export type SessionKey = Uint8Array;

export async function importSessionKey(rawBytes: Uint8Array): Promise<SessionKey> {
  if (rawBytes.length !== 32) throw new Error(i18n.t("common.error.invalidSessionKey"));
  return new Uint8Array(rawBytes);
}

export async function encryptData(key: SessionKey, plaintext: Uint8Array): Promise<string> {
  const out = sealXChaCha20Poly1305(key, plaintext);
  return bytesToBase64(out);
}

export async function decryptData(key: SessionKey, b64: string): Promise<Uint8Array> {
  return openXChaCha20Poly1305(key, base64ToBytes(b64));
}

// ─── Private key derivation ───────────────────────────────────────────────────

export const clearKeypairCache = clearIdentityCache;

export async function getMyX25519Keypair(): Promise<{ privateKey: string; publicKey: string }> {
  const { privateKey, publicKey } = await ensureIdentity();
  return { privateKey, publicKey };
}

/**
 * Publish this device's x25519 public key and return it.
 *
 * An account's identity never changes, so a device deriving something other
 * than what the roster already holds has the wrong vault key — the #228 state,
 * observed poisoning a live roster. Overwriting would make that permanent and
 * shared: teammates would wrap to a key nobody holds. Refuse both when the
 * session admits its key is unproven and when the published key disagrees.
 */
export async function publishMyPublicKey(): Promise<string> {
  if (useVaultKeysStore.getState().identityUnproven) {
    throw new Error(i18n.t("common.error.identityUnproven"));
  }
  const { publicKey } = await getMyX25519Keypair();
  const myUserId = await teamService.getMyUserId();
  const published = myUserId ? await teamService.getUserPublicKey(myUserId) : null;
  if (published?.public_key && published.public_key !== publicKey) {
    useVaultKeysStore.getState().markIdentityUnproven();
    throw new Error(i18n.t("common.error.identityUnproven"));
  }
  await teamService.updatePublicKey(publicKey);
  return publicKey;
}

// ─── Session key operations ───────────────────────────────────────────────────

export async function wrapSessionKeyForUser(
  sessionKeyBytes: Uint8Array,
  recipientPublicKeyB64: string,
): Promise<string> {
  const { privateKey } = await getMyX25519Keypair();
  return invoke<string>("x25519_wrap_key", {
    myPrivateKeyB64: privateKey,
    recipientPublicKeyB64: recipientPublicKeyB64,
    plaintext: Array.from(sessionKeyBytes),
  });
}

export async function unwrapSessionKey(
  wrappedKeyB64: string,
  senderPublicKeyB64: string,
): Promise<Uint8Array> {
  const { privateKey } = await getMyX25519Keypair();
  const bytes = await invoke<number[]>("x25519_unwrap_key", {
    myPrivateKeyB64: privateKey,
    senderPublicKeyB64,
    wrappedB64: wrappedKeyB64,
  });
  return new Uint8Array(bytes);
}

// ─── Server API ───────────────────────────────────────────────────────────────

/**
 * Server URL and JWT, or a throw naming whichever half is missing. Callers that
 * degrade instead of failing (`listActiveSessions`) read the two values directly.
 */
async function requireServer(): Promise<{ serverUrl: string; jwt: string }> {
  const serverUrl = await teamService.getServerUrlValue();
  if (!serverUrl) throw new Error(i18n.t("common.error.notConnectedToServer"));
  const jwt = await teamService.getJwtToken();
  if (!jwt) throw new Error(i18n.t("common.error.notAuthenticated"));
  return { serverUrl, jwt };
}

export async function listActiveSessions(): Promise<ActiveSession[]> {
  const serverUrl = await teamService.getServerUrlValue();
  if (!serverUrl) return [];
  const jwt = await teamService.getJwtToken();
  if (!jwt) return [];
  const res = await appFetch(`${serverUrl}/v1/terminal-sessions`, {
    headers: { Authorization: `Bearer ${jwt}` },
  });
  if (!res.ok) return [];
  return res.json();
}

/**
 * A stranger's current public key by id — used when there is no team roster to
 * batch through (#unified-invite). Fresh at call time, same as freshPublicKeys:
 * wrapping to a stale key fails on the recipient with aead::Error (#66).
 */
async function resolveStrangerPublicKey(userId: string): Promise<string> {
  const fresh = await teamService.getUserPublicKey(userId);
  if (!fresh) throw new Error(i18n.t("common.error.userNoLongerAvailable"));
  return fresh.public_key;
}

/**
 * Fresh session key plus one wrapped copy per unique member, ready to embed in a
 * terminal-session create/invite payload. Shared by createVaultSession and
 * createDirectSession.
 */
async function prepareWrappedSessionKey(
  members: { user_id: string; team_id?: string }[],
): Promise<{ sessionKey: SessionKey; sessionKeyBytes: Uint8Array; wrappedKeys: { user_id: string; wrapped_key: string }[] }> {
  await publishMyPublicKey();

  const sessionKeyBytes = crypto.getRandomValues(new Uint8Array(32));
  const sessionKey = await importSessionKey(sessionKeyBytes);

  // Deduplicate members by user_id (e.g. across multiple vaults)
  const uniqueMembers = Array.from(
    new Map(members.map((m) => [m.user_id, m])).values(),
  );

  // Teammates resolve in one batched request per team; a stranger has no
  // team_id to batch on, so they resolve individually by id.
  const teammates = uniqueMembers.filter((m): m is { user_id: string; team_id: string } => !!m.team_id);
  const strangers = uniqueMembers.filter((m) => !m.team_id);

  const [teamKeys, strangerKeyList] = await Promise.all([
    freshPublicKeys(teammates),
    Promise.all(strangers.map((m) => resolveStrangerPublicKey(m.user_id))),
  ]);
  const strangerKeys = new Map(strangers.map((m, i) => [m.user_id, strangerKeyList[i]]));

  const wrappedKeys = await Promise.all(
    uniqueMembers.map(async (member) => {
      const publicKey = teamKeys.get(member.user_id) ?? strangerKeys.get(member.user_id);
      // Missing only if the server's roster no longer has this teammate —
      // treat that the same as an unresolved stranger.
      if (!publicKey) throw new Error(i18n.t("common.error.userNoLongerAvailable"));
      return { user_id: member.user_id, wrapped_key: await wrapSessionKeyForUser(sessionKeyBytes, publicKey) };
    }),
  );

  return { sessionKey, sessionKeyBytes, wrappedKeys };
}

/**
 * Create a vault-based session (E2EE per-user key wrapping).
 * Members of the selected vaults can join; optionally filtered by role.
 */
export async function createVaultSession(
  vaultIds: string[],
  allowedRoles: string[],
  connectionName: string,
  members: teamService.TeamMember[],
  connectionObjectId: string | null = null,
): Promise<{ sessionId: string; sessionKey: SessionKey; sessionKeyBytes: Uint8Array }> {
  const { sessionKey, sessionKeyBytes, wrappedKeys } = await prepareWrappedSessionKey(members);

  const { serverUrl, jwt } = await requireServer();

  const res = await appFetch(`${serverUrl}/v1/terminal-sessions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      vault_ids: vaultIds,
      connection_name: connectionName,
      visibility: "vault",
      participant_keys: wrappedKeys,
      allowed_roles: allowedRoles,
      connection_object_id: connectionObjectId,
    }),
  });
  if (!res.ok) throw new Error(i18n.t("common.error.failedToCreateSession", { status: res.status }));
  const { session_id } = await res.json();

  return { sessionId: session_id, sessionKey, sessionKeyBytes };
}

/**
 * Create a direct session (no vault scope): only the named invitees can join,
 * each with their own wrapped session key (#66).
 */
export async function createDirectSession(
  connectionName: string,
  invitees: InviteTarget[],
): Promise<{ sessionId: string; sessionKey: SessionKey; sessionKeyBytes: Uint8Array }> {
  const { sessionKey, sessionKeyBytes, wrappedKeys } = await prepareWrappedSessionKey(invitees);

  const { serverUrl, jwt } = await requireServer();

  const res = await appFetch(`${serverUrl}/v1/terminal-sessions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      vault_ids: [],
      connection_name: connectionName,
      visibility: "direct",
      participant_keys: [],
      allowed_roles: [],
      invitees: wrappedKeys,
    }),
  });
  if (!res.ok) throw new Error(i18n.t("common.error.failedToCreateSession", { status: res.status }));
  const { session_id } = await res.json();

  return { sessionId: session_id, sessionKey, sessionKeyBytes };
}

/** Grant anyone — teammate or stranger — access to a live session by wrapping the session key for them (#66). */
export async function inviteUserToSession(
  sessionId: string,
  userId: string,
  sessionKeyBytes: Uint8Array,
): Promise<void> {
  // By user id, not by team roster: a stranger is in none of my teams, so
  // freshPublicKeys has nothing to read. Still a fresh read at wrap time —
  // wrapping to a cached key fails with aead::Error on the recipient (#66).
  const wrappedKey = await wrapSessionKeyForUser(sessionKeyBytes, await resolveStrangerPublicKey(userId));

  const { serverUrl, jwt } = await requireServer();

  const res = await appFetch(`${serverUrl}/v1/terminal-sessions/${sessionId}/invitees`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ user_id: userId, wrapped_key: wrappedKey }),
  });
  if (!res.ok) throw new Error(i18n.t("common.error.failedToInvite", { status: res.status }));
}

/**
 * Create an invite-link session. The link only admits: the host wraps the key for
 * each admitted guest when the server sends `key_request`.
 */
export async function createInviteLinkSession(
  connectionName: string,
): Promise<{ sessionId: string; sessionKey: SessionKey; sessionKeyBytes: Uint8Array; inviteToken: string }> {
  const { sessionKey, sessionKeyBytes } = await prepareWrappedSessionKey([]);

  const { serverUrl, jwt } = await requireServer();

  const res = await appFetch(`${serverUrl}/v1/terminal-sessions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      connection_name: connectionName,
      visibility: "invite_link",
    }),
  });
  if (!res.ok) throw new Error(i18n.t("common.error.failedToCreateInviteLinkSession", { status: res.status }));
  const { session_id, invite_token } = await res.json();

  return { sessionId: session_id, sessionKey, sessionKeyBytes, inviteToken: invite_token as string };
}

/**
 * Host: mint a short code for an already-live invite-link session. Minting revokes
 * any previous code server-side, so the value returned here is the only live one.
 */
export async function mintSessionCode(
  sessionId: string,
): Promise<{ code: string; expiresAt: string }> {
  const { serverUrl, jwt } = await requireServer();

  const res = await appFetch(`${serverUrl}/v1/terminal-sessions/${sessionId}/code`, {
    method: "POST",
    headers: { Authorization: `Bearer ${jwt}` },
  });
  if (!res.ok) throw new Error(i18n.t("common.error.failedToMintInviteCode", { status: res.status }));
  const { code, expires_at } = await res.json();

  return { code: code as string, expiresAt: expires_at as string };
}

/**
 * Guest: exchange a short code for the session it belongs to and a join secret of
 * this guest's own. The secret is what every later request presents; the code is
 * never sent again.
 */
export async function redeemSessionCode(
  code: string,
): Promise<{ sessionId: string; inviteToken: string }> {
  const normalized = normalizeShortCode(code);
  if (!normalized) throw new Error(i18n.t("common.error.inviteCodeMalformed"));

  const { serverUrl, jwt } = await requireServer();

  const res = await appFetch(`${serverUrl}/v1/terminal-sessions/redeem`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ code: normalized }),
  });
  // The server answers 404 for unknown, expired and revoked alike — deliberately,
  // so a wrong code reveals nothing. Do not invent a distinction here.
  if (res.status === 404) throw new Error(i18n.t("common.error.inviteCodeNotFound"));
  if (res.status === 429) throw new Error(i18n.t("common.error.inviteCodeTooManyAttempts"));
  if (!res.ok) throw new Error(i18n.t("common.error.failedToRedeemInviteCode", { status: res.status }));
  const { session_id, invite_token } = await res.json();

  return { sessionId: session_id as string, inviteToken: invite_token as string };
}

export interface MySessionKey {
  sessionKey: SessionKey;
  hostPublicKey: string;
}

function myKeyUrl(serverUrl: string, sessionId: string, inviteToken?: string): string {
  const url = `${serverUrl}/v1/terminal-sessions/${sessionId}/my-key`;
  return inviteToken ? `${url}?invite_token=${encodeURIComponent(inviteToken)}` : url;
}

/** `"pending"`: admitted, but the host has not wrapped the key for me yet. */
export async function getMySessionKey(
  sessionId: string,
  inviteToken?: string,
): Promise<MySessionKey | "pending"> {
  const { serverUrl, jwt } = await requireServer();

  const res = await appFetch(myKeyUrl(serverUrl, sessionId, inviteToken), {
    headers: { Authorization: `Bearer ${jwt}` },
  });
  if (!res.ok) throw new Error(i18n.t("common.error.failedToGetSessionKey", { status: res.status }));
  if (res.status === 202) {
    // Before the socket admits me: the host wraps to whatever key is published then.
    await publishMyPublicKey();
    return "pending";
  }
  const { wrapped_key, raw_key, host_public_key } = await res.json();

  if (raw_key) {
    const sessionKey = await importSessionKey(base64ToBytes(raw_key as string));
    return { sessionKey, hostPublicKey: host_public_key as string };
  }

  await publishMyPublicKey();

  const sessionKeyBytes = await unwrapSessionKey(wrapped_key as string, host_public_key as string);
  const sessionKey = await importSessionKey(sessionKeyBytes);
  return { sessionKey, hostPublicKey: host_public_key as string };
}

export const KEY_WAIT_MS = 30_000;

/** Waits for `keyReady` (the socket's `key_ready`), then fetches the key the host wrapped. */
export async function waitForWrappedSessionKey(
  sessionId: string,
  inviteToken: string | undefined,
  keyReady: Promise<void>,
  timeoutMs = KEY_WAIT_MS,
): Promise<MySessionKey> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(i18n.t("common.error.hostDidNotShareKey"))), timeoutMs);
  });
  try {
    await Promise.race([keyReady, timeout]);
  } finally {
    clearTimeout(timer);
  }
  const key = await getMySessionKey(sessionId, inviteToken);
  if (key === "pending") throw new Error(i18n.t("common.error.hostDidNotShareKey"));
  return key;
}

export async function endMultiplayerSession(sessionId: string): Promise<void> {
  const { serverUrl, jwt } = await requireServer();
  await appFetch(`${serverUrl}/v1/terminal-sessions/${sessionId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${jwt}` },
  });
}

// ─── WebSocket connection ─────────────────────────────────────────────────────

// ─── Per-session output buffer (pre-share scrollback, any transport) ─────────

const sessionOutputBuffers: OutputBuffers = new Map();

export function appendSessionOutputBuffer(sessionId: string, data: Uint8Array): void {
  appendOutputBuffer(sessionOutputBuffers, sessionId, data);
}

export function drainSessionOutputBuffer(sessionId: string): Uint8Array | null {
  return drainOutputBuffer(sessionOutputBuffers, sessionId);
}

// ─── WebSocket relay ──────────────────────────────────────────────────────────

export interface MultiplayerConnection {
  sendOutput: (data: Uint8Array) => Promise<void>;
  sendInput: (data: Uint8Array) => Promise<void>;
  requestControl: () => void;
  grantControl: (targetUserId: string) => void;
  revokeControl: () => void;
  releaseControl: () => void;
  removeParticipant: (targetUserId: string) => void;
  close: () => void;
}

const RETRY_CLOSE_CODES = new Set([1001, 1005, 1006, 1012]);
const RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000, 10_000];
const GIVE_UP_AFTER_MS = 60_000;
const SUSPENDED_AFTER_MS = 5_000;
export const RECONNECTING_NOTICE_MS = 3_000;
const TERMINAL_RESET = "\x1bc";
const terminalReset = new TextEncoder().encode(TERMINAL_RESET);

function retryDelay(attempt: number): number {
  return RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)] * (0.8 + Math.random() * 0.4);
}

/** True when the server says the session is over for me, false when it is live, null when it could not tell. */
async function sessionGone(serverUrl: string, sessionId: string, inviteToken?: string): Promise<boolean | null> {
  try {
    const key = await fetchAuth(myKeyUrl(serverUrl, sessionId, inviteToken));
    if (key.ok) return false;
    if (![403, 404, 410].includes(key.status)) return null;
    // A direct session's host holds no key row; the listing answers for them.
    const listing = await fetchAuth(`${serverUrl}/v1/terminal-sessions`);
    if (!listing.ok) return null;
    return !((await listing.json()) as ActiveSession[]).some((s) => s.id === sessionId);
  } catch {
    return null;
  }
}

type NoticeSource = "server" | "host";

/** Reports true once any source has been down for RECONNECTING_NOTICE_MS, false when none is. */
function delayedNotice(report: (on: boolean) => void = () => {}) {
  const timers = new Map<NoticeSource, ReturnType<typeof setTimeout>>();
  const raised = new Set<NoticeSource>();
  const clear = (source: NoticeSource) => {
    clearTimeout(timers.get(source));
    timers.delete(source);
    if (raised.delete(source) && raised.size === 0) report(false);
  };
  return {
    raise: (source: NoticeSource) => {
      if (timers.has(source) || raised.has(source)) return;
      timers.set(source, setTimeout(() => {
        timers.delete(source);
        raised.add(source);
        if (raised.size === 1) report(true);
      }, RECONNECTING_NOTICE_MS));
    },
    clear,
    clearAll: () => { clear("server"); clear("host"); },
  };
}

export function openWebSocket(
  serverUrl: string,
  sessionId: string,
  jwt: string,
  sessionKey: SessionKey | Promise<SessionKey>,
  callbacks: SessionCallbacks,
  inviteToken?: string,
  initialSnapshot?: Uint8Array,
): MultiplayerConnection {
  // Frames that arrive before a pending key resolves wait on it in arrival order.
  const key = Promise.resolve(sessionKey);
  const notice = delayedNotice(callbacks.onReconnecting);

  const socketUrl = (token: string) =>
    serverUrl.replace(/^https?/, (m) => (m === "https" ? "wss" : "ws"))
    + `/v1/terminal-sessions/${sessionId}/ws`
    + `?token=${encodeURIComponent(token)}`
    + (inviteToken ? `&invite_token=${encodeURIComponent(inviteToken)}` : "")
    + "&resume=1";

  let ws: WebSocket | null = null;
  let ended = false;
  let everAdmitted = false;
  let redrawNextOutput = false;
  let attempt = 0;
  let downSince: number | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingSnapshot = initialSnapshot;

  const stop = () => {
    ended = true;
    clearTimeout(retryTimer);
    notice.clearAll();
  };

  const endSession = () => {
    if (ended) return;
    stop();
    ws?.close();
    callbacks.onSessionEnded();
  };

  const scheduleRetry = () => {
    const delay = retryDelay(attempt++);
    const due = Date.now() + delay;
    retryTimer = setTimeout(() => {
      // A timer this late slept through a suspend; time asleep is not time spent failing.
      if (Date.now() - due > SUSPENDED_AFTER_MS) downSince = Date.now();
      void reconnect();
    }, delay);
  };

  const afterFailedAttempt = async () => {
    const gone = await sessionGone(serverUrl, sessionId, inviteToken);
    if (ended) return;
    if (gone === false) downSince = Date.now();
    if (gone || Date.now() - (downSince ?? Date.now()) >= GIVE_UP_AFTER_MS) endSession();
    else scheduleRetry();
  };

  const reconnect = async () => {
    const token = await currentJwt().catch(() => null);
    if (ended) return;
    if (token) connect(token);
    else void afterFailedAttempt();
  };

  const admitted = () => {
    attempt = 0;
    downSince = null;
    pendingSnapshot = undefined;
    notice.clearAll();
    redrawNextOutput = everAdmitted;
    everAdmitted = true;
  };

  const send = (obj: unknown) => {
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  };

  const sendSealed = async (type: "output" | "input" | "snapshot", data: Uint8Array) => {
    send({ type, data: await encryptData(await key, data) });
  };

  const handle = async (msg: Record<string, unknown>) => {
    switch (msg.type) {
      case "output": {
        // The server replays its history to a socket that rejoins; redraw instead of appending it twice.
        const redraw = redrawNextOutput;
        redrawNextOutput = false;
        const decrypted = await decryptData(await key, msg.data as string);
        if (redraw) callbacks.onOutput(terminalReset);
        callbacks.onOutput(decrypted);
        break;
      }
      case "input": {
        const decrypted = await decryptData(await key, msg.data as string);
        callbacks.onInput(decrypted, msg.from as string);
        break;
      }
      case "control_update":
        callbacks.onControlUpdate(msg.holder as string, (msg.requester as string | null) ?? null);
        break;
      case "participant_joined":
        callbacks.onParticipantJoined({ user_id: msg.user_id as string, handle: msg.handle as string });
        break;
      case "participant_left":
        callbacks.onParticipantLeft(msg.user_id as string);
        break;
      case "participant_list":
        callbacks.onParticipantList(msg.participants as Participant[]);
        break;
      case "session_ended":
        stop();
        callbacks.onSessionEnded(msg.reason as string | undefined);
        break;
      case "key_request":
        callbacks.onKeyRequest?.(msg.user_id as string);
        break;
      case "key_ready":
        callbacks.onKeyReady?.();
        break;
      case "host_away":
        notice.raise("host");
        break;
      case "host_back":
        notice.clear("host");
        break;
      case "snapshot_request": {
        const state = await callbacks.onSnapshotRequest?.();
        if (state != null) await sendSealed("snapshot", new TextEncoder().encode(TERMINAL_RESET + state));
        break;
      }
    }
  };

  const connect = (token: string) => {
    const socket = new WebSocket(socketUrl(token));
    ws = socket;
    let admittedHere = false;

    // Only the first admitted socket carries the pre-share scrollback; a rejoin is redrawn by `snapshot_request`.
    socket.onopen = async () => {
      const snapshot = pendingSnapshot;
      if (snapshot && snapshot.length > 0) await sendSealed("output", snapshot);
    };

    socket.onmessage = async (event) => {
      if (socket !== ws) return;
      if (!admittedHere) {
        admittedHere = true;
        admitted();
      }
      try {
        await handle(JSON.parse(event.data as string));
      } catch {
        // Ignore parse errors
      }
    };

    socket.onclose = (event) => {
      if (socket !== ws || ended) return;
      ws = null;
      if (!RETRY_CLOSE_CODES.has(event.code)) {
        endSession();
        return;
      }
      notice.raise("server");
      downSince ??= Date.now();
      if (admittedHere) scheduleRetry();
      else void afterFailedAttempt();
    };
  };

  connect(jwt);

  return {
    sendOutput: (data) => sendSealed("output", data),
    sendInput: (data) => sendSealed("input", data),
    requestControl: () => send({ type: "request_control" }),
    grantControl: (targetUserId) => send({ type: "grant_control", target_user_id: targetUserId }),
    revokeControl: () => send({ type: "revoke_control" }),
    releaseControl: () => send({ type: "release_control" }),
    removeParticipant: (targetUserId) => send({ type: "remove_participant", target_user_id: targetUserId }),
    close: () => {
      stop();
      ws?.close();
    },
  };
}
