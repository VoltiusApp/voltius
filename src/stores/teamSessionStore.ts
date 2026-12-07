import { create, type StoreApi } from "zustand";
import i18n from "@/i18n";
import * as mp from "@/services/multiplayerService";
import type { ActiveSession, Participant, MultiplayerConnection, SessionKey } from "@/services/multiplayerService";
import { sendSessionInput } from "@/services/sessionInput";
import { encodeSessionText, getSessionTransportType } from "@/stores/sessionStore";
import type { TeamMember } from "@/services/teamService";
import type { InviteTarget } from "@/services/teamSharing";
import { appendOutputBuffer, drainOutputBuffer, type OutputBuffers } from "@/utils/outputBuffer";
import { refuseOrThrow, refuseWhilePreviewing } from "@/services/previewGuard";
export type { ActiveSession, Participant };

interface TeamSessionStore {
  activeSessions: ActiveSession[];
  connections: Record<string, MultiplayerSessionState>;

  fetchActiveSessions: () => Promise<void>;

  /**
   * Host: share with members of one or more vaults (E2EE key wrapping).
   * @param allowedRoles - role filter, empty = all roles
   * @param members - members from ALL selected vaults (deduplicated by service)
   */
  startSharing: (
    localSessionId: string,
    vaultIds: string[],
    allowedRoles: string[],
    connectionName: string,
    members: TeamMember[],
    vaultOwnerTier?: string,
  ) => Promise<string>; // returns multiplayerSessionId

  /**
   * Host: create an invite-link session. The key is wrapped per admitted guest.
   * Returns the sessionId and the invite token to share.
   */
  startSharingInviteLink: (
    localSessionId: string,
    connectionName: string,
  ) => Promise<{ multiplayerSessionId: string; inviteToken: string }>;

  /**
   * Host: create a direct session (no vault scope, E2EE per-invitee key wrapping) (#66).
   * Invitees are `InviteTarget`, not `TeamMember`: any Voltius user can be invited
   * directly, not only a teammate (#unified-invite).
   */
  startSharingDirect: (
    localSessionId: string,
    connectionName: string,
    invitees: InviteTarget[],
  ) => Promise<string>; // returns multiplayerSessionId

  /** Host: grant an already-live session to anyone — teammate or stranger — by wrapping the retained session key for them (#66, #unified-invite). */
  inviteToActiveSession: (localSessionId: string, target: InviteTarget) => Promise<void>;

  joinSession: (
    multiplayerSessionId: string,
    onControlUpdate: (holderId: string, requesterId: string | null) => void,
    inviteToken?: string,
  ) => Promise<string>; // returns localSessionId

  stopSharing: (localSessionId: string) => Promise<void>;
  leaveSession: (localSessionId: string) => void;

  requestControl: (localSessionId: string) => void;
  grantControl: (localSessionId: string, targetUserId: string) => void;
  revokeControl: (localSessionId: string) => void;
  /** Guest holding control: hands it back to the host. */
  releaseControl: (localSessionId: string) => void;
  /** Host: disconnects `targetUserId` and keeps them out of this session until invited again. */
  removeParticipant: (localSessionId: string, targetUserId: string) => void;

  getState: (localSessionId: string) => MultiplayerSessionState | undefined;
}

export interface MultiplayerSessionState {
  multiplayerSessionId: string;
  role: "host" | "guest";
  myUserId: string;
  participants: Participant[];
  controlHolder: string;
  controlRequester: string | null;
  connection: MultiplayerConnection;
  ended?: boolean;
  /** Guest only: the host removed me rather than ending the session. */
  removedByHost?: boolean;
  vaultOwnerTier?: string;
  /** Guest only: set while the host has not wrapped the key for me, or after that wait failed. */
  keyWait?: "waiting" | "failed";
  /** Set while the server, or for a guest the host, has been unreachable for a few seconds. */
  reconnecting?: boolean;
  // Raw session key bytes, retained so a live E2EE session can invite more members later (#66).
  sessionKeyBytes?: Uint8Array;
  // Invite-link sessions only. Retained because the server returns it once, at
  // creation: without it a host who reopens ShareMenu can never see the link again.
  inviteToken?: string;
}

/** Where each guest session's output goes once its view has an xterm; output
 *  before that (the host's initial snapshot, typically) is held and replayed on attach. */
const guestSinks = new Map<string, (data: Uint8Array) => void>();
const guestPending: OutputBuffers = new Map();

function deliverGuestOutput(localSessionId: string, data: Uint8Array) {
  const write = guestSinks.get(localSessionId);
  if (write) write(data);
  else appendOutputBuffer(guestPending, localSessionId, data);
}

/** Send a guest session's output to `write`, starting with whatever was held for it. Returns the detach. */
export function attachGuestOutput(localSessionId: string, write: (data: Uint8Array) => void): () => void {
  const held = drainOutputBuffer(guestPending, localSessionId);
  if (held) write(held);
  guestSinks.set(localSessionId, write);
  return () => {
    if (guestSinks.get(localSessionId) === write) guestSinks.delete(localSessionId);
  };
}

const relayDecoder = new TextDecoder();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function makeCallbacks(localSessionId: string, set: any, get: any) {
  return {
    onOutput: () => {},
    // A guest with control types into whatever the host is running — a local
    // shell and a serial port as much as an SSH channel. The relay carries UTF-8.
    onInput: (data: Uint8Array, from: string) => {
      if (from !== get().connections[localSessionId]?.controlHolder) return;
      const bytes = encodeSessionText(localSessionId, relayDecoder.decode(data));
      sendSessionInput(localSessionId, getSessionTransportType(localSessionId), bytes).catch(() => {});
    },
    onControlUpdate: (holderId: string, requesterId: string | null) => {
      set((s: TeamSessionStore) => ({
        connections: { ...s.connections, [localSessionId]: { ...s.connections[localSessionId]!, controlHolder: holderId, controlRequester: requesterId } },
      }));
    },
    onParticipantJoined: (p: Participant) => {
      set((s: TeamSessionStore) => {
        const existing = s.connections[localSessionId];
        if (!existing) return s;
        return { connections: { ...s.connections, [localSessionId]: { ...existing, participants: [...existing.participants.filter((x: Participant) => x.user_id !== p.user_id), p] } } };
      });
    },
    onParticipantLeft: (userId: string) => {
      set((s: TeamSessionStore) => {
        const existing = s.connections[localSessionId];
        if (!existing) return s;
        return { connections: { ...s.connections, [localSessionId]: { ...existing, participants: existing.participants.filter((p: Participant) => p.user_id !== userId) } } };
      });
    },
    onParticipantList: (participants: Participant[]) => {
      set((s: TeamSessionStore) => ({ connections: { ...s.connections, [localSessionId]: { ...s.connections[localSessionId]!, participants } } }));
    },
    onKeyRequest: (userId: string) => {
      wrapKeyForUser(get, localSessionId, userId).catch(console.error);
    },
    onReconnecting: (reconnecting: boolean) => {
      patchConnection(set, localSessionId, { reconnecting });
    },
    onSessionEnded: (reason?: string) => {
      set((s: TeamSessionStore) => {
        const existing = s.connections[localSessionId];
        if (!existing || existing.role === "host") {
          const next = { ...s.connections };
          delete next[localSessionId];
          return { connections: next };
        }
        return { connections: { ...s.connections, [localSessionId]: { ...existing, ended: true, removedByHost: existing.removedByHost || reason === "removed" } } };
      });
    },
  };
}

type SetState = StoreApi<TeamSessionStore>["setState"];
type GetState = StoreApi<TeamSessionStore>["getState"];

/** Grants `userId` a live session by wrapping its retained key for them. */
async function wrapKeyForUser(get: GetState, localSessionId: string, userId: string): Promise<void> {
  const state = get().connections[localSessionId];
  if (!state?.sessionKeyBytes) throw new Error(i18n.t("common.error.cannotInviteWithoutSessionKey"));
  await mp.inviteUserToSession(state.multiplayerSessionId, userId, state.sessionKeyBytes);
  get().fetchActiveSessions().catch(() => {});
}

function patchConnection(set: SetState, localSessionId: string, patch: Partial<MultiplayerSessionState>) {
  set((s) => {
    const existing = s.connections[localSessionId];
    if (!existing) return s;
    return { connections: { ...s.connections, [localSessionId]: { ...existing, ...patch } } };
  });
}

async function teamConnectionIdOf(localSessionId: string, vaultIds: string[]): Promise<string | null> {
  const { useSessionStore } = await import("@/stores/sessionStore");
  const { useConnectionStore } = await import("@/stores/connectionStore");
  const connectionId = useSessionStore.getState().sessions.find((s) => s.id === localSessionId)?.connectionId;
  const teamConnections = useConnectionStore.getState().teamConnections;
  return connectionId && vaultIds.some((v) => teamConnections[v]?.some((c) => c.id === connectionId)) ? connectionId : null;
}

/**
 * Shared tail for every host-side share-start path: resolve server/JWT/identity,
 * carry over pre-share scrollback, open the websocket, and record the connection (#66).
 */
async function attachAsHost(
  localSessionId: string,
  sessionId: string,
  sessionKey: SessionKey,
  set: SetState,
  get: GetState,
  extra: { inviteToken?: string; vaultOwnerTier?: string; sessionKeyBytes?: Uint8Array },
): Promise<void> {
  const serverUrl = await import("@/services/teamService").then((m) => m.getServerUrlValue());
  const jwt = await import("@/services/teamService").then((m) => m.getJwtToken());
  if (!serverUrl || !jwt) throw new Error(i18n.t("common.error.notConnectedToServer"));

  const myUserId = await import("@/services/teamService").then((m) => m.getMyUserId()).then((id) => id ?? "");
  const initialSnapshot = mp.drainSessionOutputBuffer(localSessionId) ?? undefined;

  const conn = mp.openWebSocket(serverUrl, sessionId, jwt, sessionKey, {
    ...makeCallbacks(localSessionId, set, get),
    onOutput: () => {},
    onSnapshotRequest: async () => (await import("@/hooks/useTerminal")).serializeTerminal(localSessionId),
  }, extra.inviteToken, initialSnapshot);

  set((s) => ({
    connections: {
      ...s.connections,
      [localSessionId]: {
        multiplayerSessionId: sessionId, role: "host", myUserId, participants: [], controlHolder: "", controlRequester: null,
        connection: conn, vaultOwnerTier: extra.vaultOwnerTier, sessionKeyBytes: extra.sessionKeyBytes,
        inviteToken: extra.inviteToken,
      },
    },
  }));

  get().fetchActiveSessions().catch(() => {});
}

export const useTeamSessionStore = create<TeamSessionStore>((set, get) => ({
  activeSessions: [],
  connections: {},

  fetchActiveSessions: async () => {
    const sessions = await mp.listActiveSessions();
    set({ activeSessions: sessions });
  },

  startSharing: async (localSessionId, vaultIds, allowedRoles, connectionName, members, vaultOwnerTier) => {
    refuseOrThrow();
    const { sessionId, sessionKey, sessionKeyBytes } = await mp.createVaultSession(vaultIds, allowedRoles, connectionName, members, await teamConnectionIdOf(localSessionId, vaultIds));
    await attachAsHost(localSessionId, sessionId, sessionKey, set, get, { vaultOwnerTier, sessionKeyBytes });
    return sessionId;
  },

  startSharingInviteLink: async (localSessionId, connectionName) => {
    refuseOrThrow();
    const { sessionId, sessionKey, sessionKeyBytes, inviteToken } = await mp.createInviteLinkSession(connectionName);
    await attachAsHost(localSessionId, sessionId, sessionKey, set, get, { inviteToken, sessionKeyBytes });
    return { multiplayerSessionId: sessionId, inviteToken };
  },

  startSharingDirect: async (localSessionId, connectionName, invitees) => {
    refuseOrThrow();
    const { sessionId, sessionKey, sessionKeyBytes } = await mp.createDirectSession(connectionName, invitees);
    await attachAsHost(localSessionId, sessionId, sessionKey, set, get, { sessionKeyBytes });
    return sessionId;
  },

  inviteToActiveSession: async (localSessionId, target) => {
    if (refuseWhilePreviewing()) return;
    await wrapKeyForUser(get, localSessionId, target.user_id);
  },

  joinSession: async (multiplayerSessionId, onControlUpdate, inviteToken) => {
    refuseOrThrow();
    const myKey = await mp.getMySessionKey(multiplayerSessionId, inviteToken);
    let keyReady = () => {};
    const sessionKey = myKey === "pending"
      ? mp.waitForWrappedSessionKey(multiplayerSessionId, inviteToken, new Promise<void>((r) => { keyReady = r; }))
          .then((k) => k.sessionKey)
      : myKey.sessionKey;

    const serverUrl = await import("@/services/teamService").then((m) => m.getServerUrlValue());
    const jwt = await import("@/services/teamService").then((m) => m.getJwtToken());
    if (!serverUrl || !jwt) throw new Error(i18n.t("common.error.notConnectedToServer"));

    const localSessionId = crypto.randomUUID();
    const myUserId = await import("@/services/teamService").then((m) => m.getMyUserId()).then((id) => id ?? "");

    const base = makeCallbacks(localSessionId, set, get);
    const conn = mp.openWebSocket(serverUrl, multiplayerSessionId, jwt, sessionKey, {
      ...base,
      onOutput: (data) => {
        if (get().connections[localSessionId]) deliverGuestOutput(localSessionId, data);
      },
      onInput: () => {},
      onControlUpdate: (holderId, requesterId) => {
        onControlUpdate(holderId, requesterId);
        base.onControlUpdate(holderId, requesterId);
      },
      onKeyReady: () => keyReady(),
    }, inviteToken);

    set((s) => ({
      connections: {
        ...s.connections,
        [localSessionId]: {
          multiplayerSessionId, role: "guest", myUserId, participants: [], controlHolder: "", controlRequester: null, connection: conn,
          keyWait: myKey === "pending" ? "waiting" : undefined,
        },
      },
    }));

    if (sessionKey instanceof Promise) {
      sessionKey.then(
        () => patchConnection(set, localSessionId, { keyWait: undefined }),
        (e) => {
          console.error(e);
          conn.close();
          patchConnection(set, localSessionId, { keyWait: "failed", ended: true });
        },
      );
    }

    return localSessionId;
  },

  stopSharing: async (localSessionId) => {
    const state = get().connections[localSessionId];
    if (!state) return;
    state.connection.close();
    await mp.endMultiplayerSession(state.multiplayerSessionId).catch(() => {});
    set((s) => {
      const next = { ...s.connections };
      delete next[localSessionId];
      return { connections: next };
    });
    get().fetchActiveSessions().catch(() => {});
  },

  leaveSession: (localSessionId) => {
    const state = get().connections[localSessionId];
    if (state) state.connection.close();
    guestSinks.delete(localSessionId);
    drainOutputBuffer(guestPending, localSessionId);
    set((s) => {
      const next = { ...s.connections };
      delete next[localSessionId];
      return { connections: next };
    });
  },

  requestControl: (localSessionId) => {
    get().connections[localSessionId]?.connection.requestControl();
  },

  grantControl: (localSessionId, targetUserId) => {
    get().connections[localSessionId]?.connection.grantControl(targetUserId);
  },

  revokeControl: (localSessionId) => {
    get().connections[localSessionId]?.connection.revokeControl();
  },

  releaseControl: (localSessionId) => {
    get().connections[localSessionId]?.connection.releaseControl();
  },

  removeParticipant: (localSessionId, targetUserId) => {
    get().connections[localSessionId]?.connection.removeParticipant(targetUserId);
  },

  getState: (localSessionId) => get().connections[localSessionId],
}));
