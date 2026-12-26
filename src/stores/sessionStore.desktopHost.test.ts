// @vitest-environment jsdom
import { describe, test, expect, vi, beforeEach } from "vitest";
import type { Connection } from "@/types";

const vnc = { id: "v1", name: "lab", host: "10.0.0.9", port: 5900, username: "", connection_type: "vnc" } as unknown as Connection;
const rdp = { id: "r1", name: "win", host: "win.corp", port: 3389, username: "alice", connection_type: "rdp", rdp: { domain: "CORP" } } as unknown as Connection;

const openDesktop = vi.fn(async (_c: Connection, _o: { sessionId: string; interactive: boolean }) => {});
const desktopClose = vi.fn(async (_id: string, _reconnecting?: boolean) => {});
let mobile = false;

vi.mock("@/services/remoteDesktop", () => ({
  openDesktop: (c: Connection, o: { sessionId: string; interactive: boolean }) => openDesktop(c, o),
  desktopClose: (...args: [string, boolean?]) => desktopClose(...args),
}));
vi.mock("@/utils/platform", async (orig) => ({ ...(await orig<object>()), isMobileShell: () => mobile }));
vi.mock("@/services/ssh", () => ({
  sshConnect: vi.fn(async () => {}),
  sshDisconnect: vi.fn(async () => true),
  sshDisconnectForReconnect: vi.fn(async () => {}),
  sshDetectDistro: vi.fn(async () => null),
  sshSendInput: vi.fn(async () => {}),
}));
vi.mock("@/services/credentials", () => ({
  resolveConnectionCredentials: vi.fn(async () => ({ username: "", password: "pw" })),
  resolveJumpHosts: vi.fn(async () => []),
}));
vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: { getState: () => ({ connections: [vnc, rdp], teamConnections: {}, setLastUsed: vi.fn(async () => {}) }) },
  connectionToFormData: vi.fn(),
}));
vi.mock("./layoutStore", () => ({
  useLayoutStore: { getState: () => ({ setSplitTabActive: vi.fn(), removeSession: vi.fn() }) },
}));
vi.mock("@/services/hostCommandRun", () => ({ runHostCommand: vi.fn(async () => {}) }));
vi.mock("@/services/auditReporter", () => ({ reportAuditClientEvent: vi.fn() }));
vi.mock("@/services/auditContextResolver", () => ({ auditContextForVaultId: vi.fn(() => ({})) }));

import { useSessionStore } from "./sessionStore";
import { useMobileNavStore } from "./mobileNavStore";

const settle = () => new Promise((r) => setTimeout(r, 0));
const session = (id: string) => useSessionStore.getState().sessions.find((s) => s.id === id);

beforeEach(() => {
  vi.clearAllMocks();
  mobile = false;
  useSessionStore.setState({ sessions: [], activeSessionId: null });
  useMobileNavStore.setState({ stack: [] });
});

describe("remote desktop sessions", () => {
  test("connecting a VNC host opens a desktop tab and dials it with the connection overlay", async () => {
    const id = await useSessionStore.getState().connect("v1");
    expect(session(id)).toMatchObject({ type: "desktop", connectionId: "v1" });
    await settle();
    expect(openDesktop).toHaveBeenCalledWith(vnc, { sessionId: id, interactive: true });
    expect(session(id)).toMatchObject({ status: "connected", everConnected: true });
  });

  test("connecting an RDP host opens the same desktop tab", async () => {
    const id = await useSessionStore.getState().connect("r1");
    expect(session(id)).toMatchObject({ type: "desktop", connectionId: "r1" });
    await settle();
    expect(openDesktop).toHaveBeenCalledWith(rdp, { sessionId: id, interactive: true });
  });

  test("a failed dial leaves the tab in error", async () => {
    openDesktop.mockRejectedValueOnce(new Error("Authentication failed"));
    const id = await useSessionStore.getState().connect("v1");
    await settle();
    expect(session(id)?.status).toBe("error");
  });

  test("reconnect closes the old backend session before dialling again", async () => {
    const id = await useSessionStore.getState().connect("v1");
    await settle();
    await useSessionStore.getState().reconnect(id);
    expect(desktopClose).toHaveBeenCalledWith(id, true);
    expect(openDesktop).toHaveBeenCalledTimes(2);
    expect(desktopClose.mock.invocationCallOrder[0]).toBeLessThan(openDesktop.mock.invocationCallOrder[1]);
  });

  test("a background reconnect attempt redials without the connection overlay", async () => {
    const id = await useSessionStore.getState().connect("r1");
    await settle();
    vi.clearAllMocks();
    await expect(useSessionStore.getState().reconnectAttempt(id)).resolves.toEqual({ ok: true });
    expect(desktopClose).toHaveBeenCalledWith(id, true);
    expect(openDesktop).toHaveBeenCalledWith(rdp, { sessionId: id, interactive: false });
    expect(desktopClose.mock.invocationCallOrder[0]).toBeLessThan(openDesktop.mock.invocationCallOrder[0]);
  });

  test("a refused background attempt reports its code so the loop stops", async () => {
    const id = await useSessionStore.getState().connect("r1");
    await settle();
    const { BackendError } = await import("@/services/backendErrors");
    openDesktop.mockRejectedValueOnce(new BackendError("desktop-sign-in-refused", "Authentication failed: bad password", { reason: "bad password" }));
    const result = await useSessionStore.getState().reconnectAttempt(id);
    expect(result).toMatchObject({ ok: false, errorCode: "desktop-sign-in-refused" });
  });

  test("the backend session closes whichever way the tab goes away", async () => {
    const a = await useSessionStore.getState().connect("v1");
    await settle();
    useSessionStore.getState().removeSession(a);
    await settle();
    expect(desktopClose).toHaveBeenCalledWith(a, undefined);
    expect(desktopClose.mock.calls.some(([, reconnecting]) => reconnecting)).toBe(false);

    const b = await useSessionStore.getState().connect("v1");
    await settle();
    await useSessionStore.getState().disconnect(b);
    await settle();
    expect(desktopClose).toHaveBeenCalledWith(b, undefined);
  });

  test("a tab closed while it dials releases what the dial opened", async () => {
    let finish!: () => void;
    openDesktop.mockImplementationOnce(() => new Promise<void>((r) => { finish = r; }));
    const id = await useSessionStore.getState().connect("v1");
    await settle();
    useSessionStore.getState().removeSession(id);
    await settle();
    desktopClose.mockClear();
    finish();
    await settle();
    expect(desktopClose).toHaveBeenCalledWith(id, undefined);
  });

  test("on mobile it opens as a screen of its own", async () => {
    mobile = true;
    const id = await useSessionStore.getState().connect("v1");
    expect(useMobileNavStore.getState().stack).toEqual([{ kind: "desktop", sessionId: id, connectionId: "v1" }]);
  });
});
