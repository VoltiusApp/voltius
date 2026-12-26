// @vitest-environment jsdom
import { describe, test, expect, vi, beforeEach } from "vitest";
import type { Connection, TerminalSession } from "@/types";

const connection = {
  id: "c1",
  name: "srv",
  host: "h1",
  port: 22,
  username: "root",
  connection_type: "ssh",
} as unknown as Connection;

vi.mock("@/services/ssh", () => ({
  sshConnect: vi.fn(async () => {}),
  sshDisconnect: vi.fn(async () => true),
  sshDisconnectForReconnect: vi.fn(async () => {}),
  sshDetectDistro: vi.fn(async () => null),
  sshSendInput: vi.fn(async () => {}),
}));
const h = vi.hoisted(() => ({
  resolveConnectionCredentials: vi.fn(async () => ({ username: "root", password: "pw" }) as unknown),
  saveConnection: vi.fn(async (data: object) => ({ ...data, id: "saved" })),
  updateConnection: vi.fn(async (_id: string, _data: object) => {}),
}));

vi.mock("@/services/credentials", () => ({
  resolveConnectionCredentials: h.resolveConnectionCredentials,
  resolveJumpHosts: vi.fn(async () => []),
}));
vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: {
    getState: () => ({
      connections: [connection],
      teamConnections: {},
      setLastUsed: vi.fn(async () => {}),
      saveConnection: h.saveConnection,
      updateConnection: h.updateConnection,
    }),
  },
  connectionToFormData: vi.fn(() => ({})),
}));
vi.mock("@/services/vault", async (original) => ({
  ...(await original<typeof import("@/services/vault")>()),
  storeSecret: vi.fn(async () => {}),
}));
const sync = vi.hoisted(() => ({ syncInBackground: vi.fn(async () => {}) }));
vi.mock("@/services/sync", () => sync);
const backoff = vi.hoisted(() => ({ reconnectWithBackoff: vi.fn(async () => true) }));
vi.mock("./reconnectBackoff", () => backoff);
const layout = vi.hoisted(() => ({ rekeySession: vi.fn() }));
vi.mock("./layoutStore", () => ({
  useLayoutStore: { getState: () => ({ setSplitTabActive: vi.fn(), removeSession: vi.fn(), rekeySession: layout.rekeySession }) },
}));
vi.mock("@/services/hostCommandRun", () => ({ runHostCommand: vi.fn(async () => {}) }));
vi.mock("@/services/auditReporter", () => ({ reportAuditClientEvent: vi.fn() }));
vi.mock("@/services/auditContextResolver", () => ({ auditContextForVaultId: vi.fn(() => ({})) }));

import { useSessionStore } from "./sessionStore";
import { useCrossDeviceSessionsStore } from "./crossDeviceSessionsStore";
import { resolveLoginSync, setLoginSyncPending } from "@/services/loginSyncGate";
import { inBackground, isInBackground } from "@/services/authPrompt";
import { sshConnect, sshDisconnect } from "@/services/ssh";
import { VaultUnreadableError } from "@/services/vaultErrors";

const session = (over: Partial<TerminalSession> = {}) =>
  ({
    id: "s1",
    type: "ssh",
    connectionId: "c1",
    title: "srv",
    status: "connected",
    ...over,
  }) as unknown as TerminalSession;

function seed(over: Partial<TerminalSession> = {}) {
  useSessionStore.setState({ sessions: [session(over)], activeSessionId: "s1" });
}

const current = () => useSessionStore.getState().sessions[0];

beforeEach(() => {
  vi.clearAllMocks();
  h.resolveConnectionCredentials.mockResolvedValue({ username: "root", password: "pw" });
  useSessionStore.setState({ sessions: [], activeSessionId: null });
  useCrossDeviceSessionsStore.setState({ manifests: {}, opens: {}, tombstones: {} });
});

describe("session error state", () => {
  test("a NetBird host's settings reach the connect and its device code shows until the attempt ends", async () => {
    const netbird = { issuer: "https://id.example", client_id: "public", scope: "openid", audience: "",
      token_type: "id_token" as const, fingerprint: "SHA256:" + "A".repeat(43) };
    connection.netbird = netbird;
    const challenge = { verificationUri: "https://id.example/device", userCode: "ABCD" };
    vi.mocked(sshConnect).mockImplementationOnce(async (params) => {
      expect(params.netbird).toEqual(netbird);
      params.onNetbirdChallenge!(challenge);
      expect(current().netbirdChallenge).toEqual(challenge);
      params.onNetbirdChallenge!();
      return true;
    });
    try {
      await useSessionStore.getState().connect("c1");
    } finally {
      delete connection.netbird;
    }
    expect(current()).toMatchObject({ status: "connected", connectedUsername: "root" });
    expect(current().netbirdChallenge).toBeUndefined();
  });

  test("settings entered on the connection screen are saved to the host before it reconnects", async () => {
    seed({ status: "error", errorCode: "ssh-netbird-sso-required" });
    const netbird = { issuer: "https://id.example", client_id: "public", scope: "", audience: "",
      token_type: "access_token" as const, fingerprint: "SHA256:" + "A".repeat(43) };
    await useSessionStore.getState().reconnectWithHostPatch("s1", { netbird });
    expect(h.updateConnection).toHaveBeenCalledWith("c1", expect.objectContaining({ netbird }));
    expect(sshConnect).toHaveBeenCalledOnce();
  });

  test("a tab closed while its credentials resolve never dials", async () => {
    seed({ status: "error" });
    let resolve!: (creds: unknown) => void;
    h.resolveConnectionCredentials.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    const reconnecting = useSessionStore.getState().reconnect("s1");
    await vi.waitFor(() => expect(h.resolveConnectionCredentials).toHaveBeenCalled());
    useSessionStore.setState({ sessions: [] });
    resolve({ username: "root", password: "pw" });
    await reconnecting;
    expect(sshConnect).not.toHaveBeenCalled();
  });

  test("a restored tab creates a fresh shell under a new id when its old multiplexer is gone", async () => {
    seed({ status: "error", persist: true, everConnected: true });
    vi.mocked(sshConnect).mockRejectedValueOnce(new Error("SESSION_ENDED"));
    await useSessionStore.getState().reconnect("s1", {
      restore: true, joinShared: true, createIfGone: true, initialCwd: "/srv/app",
    });
    expect(sshConnect).toHaveBeenCalledTimes(2);
    expect(sshConnect).toHaveBeenLastCalledWith(expect.objectContaining({
      attachOnly: false,
      initialCwd: "/srv/app",
      startNotice: expect.stringMatching(/\S/),
    }));
    expect(vi.mocked(sshConnect).mock.calls[0][0].startNotice).toBeUndefined();
    const sessions = useSessionStore.getState().sessions;
    expect(sessions).toHaveLength(1);
    expect(sessions[0].id).not.toBe("s1");
    expect(sessions[0]).toMatchObject({ status: "connected", id: expect.any(String) });
    expect(useSessionStore.getState().activeSessionId).toBe(sessions[0].id);
    expect(layout.rekeySession).toHaveBeenCalledWith("s1", sessions[0].id);
  });

  test("a restored tab whose old multiplexer is gone does not reuse the id of a stale tombstone", async () => {
    seed({ status: "error", persist: true, everConnected: true });
    vi.mocked(sshConnect).mockRejectedValueOnce(new Error("SESSION_ENDED"));
    await useSessionStore.getState().reconnect("s1", { restore: true, joinShared: true, createIfGone: true });
    const freshId = useSessionStore.getState().sessions[0].id;
    expect(freshId).not.toBe("s1");
    expect(sshConnect).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: freshId }));
  });

  test("a restored tab is removed without a second dial when another device closed it on purpose", async () => {
    seed({ status: "error", persist: true, everConnected: true });
    vi.mocked(sshConnect).mockRejectedValueOnce(new Error("SESSION_ENDED"));
    const cds = await import("@/services/crossDeviceSessions");
    const reasonSpy = vi.spyOn(cds, "tombstoneReasonFor").mockReturnValue("closed");
    try {
      await useSessionStore.getState().reconnect("s1", { restore: true, joinShared: true, createIfGone: true });
    } finally {
      reasonSpy.mockRestore();
    }
    expect(sshConnect).toHaveBeenCalledTimes(1);
    expect(useSessionStore.getState().sessions).toHaveLength(0);
  });

  test("an auto-reconnect recreates a gone session under a new id and says so", async () => {
    seed({ status: "connecting", persist: true, everConnected: true });
    vi.mocked(sshConnect).mockRejectedValueOnce(new Error("SESSION_ENDED"));
    const result = await useSessionStore.getState().reconnectAttempt("s1");
    expect(result.ok).toBe(true);
    expect(sync.syncInBackground).toHaveBeenCalled();
    expect(sshConnect).toHaveBeenCalledTimes(2);
    expect(sshConnect).toHaveBeenLastCalledWith(expect.objectContaining({ startNotice: expect.stringMatching(/\S/) }));
    expect(current().status).toBe("connected");
    expect(current().id).not.toBe("s1");
  });

  test("an auto-reconnect drops a gone session that another device closed", async () => {
    seed({ status: "connecting", persist: true, everConnected: true });
    vi.mocked(sshConnect).mockRejectedValueOnce(new Error("SESSION_ENDED"));
    sync.syncInBackground.mockImplementationOnce(async () => {
      useCrossDeviceSessionsStore.setState({
        manifests: {
          devB: {
            version: 2, deviceId: "devB", deviceName: "desktop", updatedAt: "",
            sessions: [],
            closedSessions: [{ id: "s1", closedAt: new Date().toISOString(), reason: "closed" }],
          },
        },
      });
    });
    expect((await useSessionStore.getState().reconnectAttempt("s1")).ok).toBe(false);
    expect(sshConnect).toHaveBeenCalledTimes(1);
    expect(useSessionStore.getState().sessions).toHaveLength(0);
  });

  test("an auto-reconnect keeps trying the new shell while the host is still coming up", async () => {
    seed({ status: "connecting", persist: true, everConnected: true });
    vi.mocked(sshConnect)
      .mockRejectedValueOnce(new Error("SESSION_ENDED"))
      .mockRejectedValueOnce(new Error("Connection refused"));
    await useSessionStore.getState().reconnectAttempt("s1");
    const { id } = current();
    await vi.waitFor(() => expect(backoff.reconnectWithBackoff).toHaveBeenCalledWith(id));

    await useSessionStore.getState().reconnectAttempt(id);
    expect(sshConnect).toHaveBeenLastCalledWith(expect.objectContaining({
      sessionId: id, attachOnly: false, startNotice: expect.stringMatching(/\S/),
    }));

    await useSessionStore.getState().reconnectAttempt(id);
    expect(vi.mocked(sshConnect).mock.lastCall![0].startNotice).toBeUndefined();
  });

  test("an auto-reconnect whose new shell is refused sign-in waits for the user", async () => {
    seed({ status: "connecting", persist: true, everConnected: true });
    vi.mocked(sshConnect)
      .mockRejectedValueOnce(new Error("SESSION_ENDED"))
      .mockRejectedValueOnce(new Error("authentication rejected"));
    await useSessionStore.getState().reconnectAttempt("s1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(current().status).toBe("error");
    expect(backoff.reconnectWithBackoff).not.toHaveBeenCalled();
  });

  test("a failed fresh shell keeps the tab under its new id with an error", async () => {
    seed({ status: "error", persist: true, everConnected: true });
    vi.mocked(sshConnect)
      .mockRejectedValueOnce(new Error("SESSION_ENDED"))
      .mockRejectedValueOnce(new Error("Connection refused"));
    await useSessionStore.getState().reconnect("s1", { restore: true, joinShared: true, createIfGone: true });
    const sessions = useSessionStore.getState().sessions;
    expect(sessions).toHaveLength(1);
    expect(sessions[0].id).not.toBe("s1");
    expect(sessions[0]).toMatchObject({ status: "error", errorMessage: "Connection refused" });
  });

  test("a tombstone arriving during the restore sync wait removes the tab without a second dial", async () => {
    seed({ status: "error", persist: true, everConnected: true });
    vi.mocked(sshConnect).mockRejectedValueOnce(new Error("SESSION_ENDED"));
    setLoginSyncPending();
    try {
      const reconnecting = useSessionStore.getState().reconnect("s1", {
        restore: true, joinShared: true, createIfGone: true,
      });
      await vi.waitFor(() => expect(sshConnect).toHaveBeenCalledTimes(1));
      useCrossDeviceSessionsStore.setState({
        manifests: {
          devB: {
            version: 2, deviceId: "devB", deviceName: "desktop", updatedAt: "",
            sessions: [],
            closedSessions: [{ id: "s1", closedAt: new Date().toISOString(), reason: "closed" }],
          },
        },
      });
      resolveLoginSync();
      await reconnecting;
    } finally {
      resolveLoginSync();
    }
    expect(sshConnect).toHaveBeenCalledTimes(1);
    expect(useSessionStore.getState().sessions).toHaveLength(0);
  });

  test("a tombstone for the old id arriving after the fresh shell does not remove it", async () => {
    seed({ status: "error", persist: true, everConnected: true });
    vi.mocked(sshConnect).mockRejectedValueOnce(new Error("SESSION_ENDED"));
    await useSessionStore.getState().reconnect("s1", { restore: true, joinShared: true, createIfGone: true });
    const freshId = useSessionStore.getState().sessions[0].id;
    useCrossDeviceSessionsStore.setState({
      manifests: {
        devB: {
          version: 2, deviceId: "devB", deviceName: "desktop", updatedAt: "",
          sessions: [],
          closedSessions: [{ id: "s1", closedAt: new Date().toISOString(), reason: "closed" }],
        },
      },
    });
    const { runClosedCheck } = await import("@/services/crossDeviceSessions");
    runClosedCheck();
    expect(useSessionStore.getState().sessions.map((s) => s.id)).toEqual([freshId]);
  });

  test("retrying after a failed fresh restore keeps the new id and creates a shell", async () => {
    seed({ status: "error", persist: true, everConnected: true });
    vi.mocked(sshConnect)
      .mockRejectedValueOnce(new Error("SESSION_ENDED"))
      .mockRejectedValueOnce(new Error("Connection refused"));
    await useSessionStore.getState().reconnect("s1", { restore: true, joinShared: true, createIfGone: true });
    const freshId = useSessionStore.getState().sessions[0].id;
    expect(freshId).not.toBe("s1");
    await useSessionStore.getState().retryConnect(freshId, {}, false);
    expect(sshConnect).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: freshId, attachOnly: false }));
    expect(useSessionStore.getState().sessions[0]).toMatchObject({ id: freshId, status: "connected" });
  });

  test("the fresh restore dial stays in background mode under the new id", async () => {
    seed({ status: "error", persist: true, everConnected: true });
    let backgroundDuringFresh = false;
    vi.mocked(sshConnect)
      .mockRejectedValueOnce(new Error("SESSION_ENDED"))
      .mockImplementationOnce(async (params) => {
        backgroundDuringFresh = isInBackground(params.sessionId);
        return true;
      });
    await inBackground("s1", () => useSessionStore.getState().reconnect("s1", {
      restore: true, joinShared: true, createIfGone: true,
    }));
    expect(backgroundDuringFresh).toBe(true);
    expect(useSessionStore.getState().sessions[0].status).toBe("connected");
  });

  test("a manual reconnect opens a new shell under a new id when the multiplexer is gone", async () => {
    seed({ status: "connected", persist: true, everConnected: true });
    vi.mocked(sshConnect).mockRejectedValueOnce(new Error("SESSION_ENDED"));
    const cds = await import("@/services/crossDeviceSessions");
    const reasonSpy = vi.spyOn(cds, "tombstoneReasonFor").mockReturnValue("closed");
    try {
      await useSessionStore.getState().reconnect("s1");
    } finally {
      reasonSpy.mockRestore();
    }
    const [tab] = useSessionStore.getState().sessions;
    expect(tab.id).not.toBe("s1");
    expect(tab.status).toBe("connected");
    expect(vi.mocked(sshConnect).mock.calls.map(([p]) => [p.sessionId, p.attachOnly])).toEqual([
      ["s1", true],
      [tab.id, false],
    ]);
    expect(sshDisconnect).toHaveBeenCalledExactlyOnceWith("s1");
    const [signedOff] = vi.mocked(sshDisconnect).mock.invocationCallOrder;
    const [attach, create] = vi.mocked(sshConnect).mock.invocationCallOrder;
    expect(attach).toBeLessThan(signedOff);
    expect(signedOff).toBeLessThan(create);
  });

  test("auto-reconnect tries to attach first", async () => {
    seed({ status: "connected", persist: true, everConnected: true });
    await useSessionStore.getState().reconnectAttempt("s1");
    expect(sshConnect).toHaveBeenCalledWith(expect.objectContaining({ attachOnly: true }));
  });

  test("restoring or joining a shared session stays attach-only", async () => {
    seed({ status: "error", persist: true, everConnected: true });
    await useSessionStore.getState().reconnect("s1", { restore: true, joinShared: true });
    expect(sshConnect).toHaveBeenCalledWith(expect.objectContaining({ attachOnly: true }));
  });

  test("passphrase and overlay retries also recreate a dead persistent session", async () => {
    seed({ status: "error", persist: true, everConnected: true });
    await useSessionStore.getState().reconnectWithPassphrase("s1", "pp", false);
    expect(sshConnect).toHaveBeenLastCalledWith(expect.objectContaining({ attachOnly: false }));

    seed({ status: "error", persist: true, everConnected: true });
    await useSessionStore.getState().retryConnect("s1", { password: "pw" }, false);
    expect(sshConnect).toHaveBeenLastCalledWith(expect.objectContaining({ attachOnly: false }));
  });

  test("markError records the message and the error status", () => {
    seed();
    useSessionStore.getState().markError("s1", "boom");

    expect(current().status).toBe("error");
    expect(current().errorMessage).toBe("boom");
  });

  test("markConnecting clears a previous failure", () => {
    seed({ status: "error", errorMessage: "boom" });
    useSessionStore.getState().markConnecting("s1");

    expect(current().status).toBe("connecting");
    expect(current().errorMessage).toBeUndefined();
  });

  test("markConnecting is a no-op once already connecting with no error", () => {
    seed({ status: "connecting" });
    const before = current();
    useSessionStore.getState().markConnecting("s1");

    expect(current()).toBe(before);
  });

  // Without a code the overlay must match a translated message: en-only, silently.
  test("a connect blocked by an unreadable vault records the vault code", async () => {
    h.resolveConnectionCredentials.mockRejectedValue(new VaultUnreadableError());

    await expect(useSessionStore.getState().connect("c1")).rejects.toThrow(VaultUnreadableError);

    const failed = useSessionStore.getState().sessions[0];
    expect(failed.status).toBe("error");
    expect(failed.errorCode).toBe("vault-unreadable");
  });

  test("a username-only host can authenticate with the server's none method", async () => {
    h.resolveConnectionCredentials.mockResolvedValue({ username: "root" });
    await useSessionStore.getState().connect("c1");
    expect(sshConnect).toHaveBeenCalledWith(expect.objectContaining({
      username: "root", password: undefined, privateKey: undefined,
    }));
    expect(current().status).toBe("connected");
  });

  test("a quick-connect host is saved only once a retry authenticates", async () => {
    const quick = { ...connection, id: "q1", username: "" } as Connection;
    await expect(useSessionStore.getState().connectDirect(quick)).rejects.toThrow("No username provided");
    const id = current().id;

    vi.mocked(sshConnect).mockRejectedValueOnce(new Error("No authentication method provided"));
    await useSessionStore.getState().retryConnect(id, { username: "ops" }, true);
    expect(current().status).toBe("error");
    expect(h.saveConnection).not.toHaveBeenCalled();

    await useSessionStore.getState().retryConnect(id, { password: "pw" }, true);
    expect(sshConnect).toHaveBeenLastCalledWith(expect.objectContaining({ username: "ops", password: "pw", connectionId: "q1" }));
    expect(h.saveConnection).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ host: "h1", username: "ops" }));
    expect(current()).toMatchObject({ status: "connected", connectionId: "saved" });
  });

  test("a proxy with no host fails a quick-connect session instead of leaving it connecting", async () => {
    const quick = { ...connection, id: "q1", key_id: "k1", proxy: { mode: "socks5" } } as Connection;

    await expect(useSessionStore.getState().connectDirect(quick)).rejects.toThrow(/no host/);

    const failed = useSessionStore.getState().sessions[0];
    expect(failed.status).toBe("error");
    expect(failed.errorMessage).toMatch(/no host/);
  });

  test("markConnecting clears a stale vault code along with the message", () => {
    seed({ status: "error", errorMessage: "boom", errorCode: "vault-unreadable" });
    useSessionStore.getState().markConnecting("s1");

    expect(current().errorCode).toBeUndefined();
  });

  test("markConnected clears a stale vault code", () => {
    seed({ status: "error", errorMessage: "boom", errorCode: "vault-unreadable" });
    useSessionStore.getState().markConnected("s1");

    expect(current().errorCode).toBeUndefined();
  });

  test("an ordinary failure records no code", () => {
    seed();
    useSessionStore.getState().markError("s1", "Connection refused");

    expect(current().errorCode).toBeUndefined();
  });

  test("markConnecting leaves other sessions untouched", () => {
    useSessionStore.setState({
      sessions: [session({ status: "error", errorMessage: "boom" }), session({ id: "s2", status: "error", errorMessage: "other" })],
      activeSessionId: "s1",
    });
    useSessionStore.getState().markConnecting("s1");

    const [first, second] = useSessionStore.getState().sessions;
    expect(first.errorMessage).toBeUndefined();
    expect(second.errorMessage).toBe("other");
  });
});
