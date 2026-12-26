// @vitest-environment jsdom
import { describe, test, expect, vi, beforeEach } from "vitest";
import type { Connection } from "@/types";

const olt = { id: "t1", name: "olt", host: "10.0.0.5", port: 23, username: "admin", connection_type: "telnet" } as unknown as Connection;

const h = vi.hoisted(() => ({
  telnetOn: true,
  telnetConnect: vi.fn(async (_c: Connection, _id: string) => {}),
  telnetDisconnect: vi.fn(async (_id: string, _reconnecting?: boolean) => {}),
  sshConnect: vi.fn(async () => {}),
  runHostCommand: vi.fn(async () => {}),
}));

vi.mock("@/services/telnet", () => ({
  telnetConnect: (c: Connection, id: string) => h.telnetConnect(c, id),
  telnetDisconnect: (...args: [string, boolean?]) => h.telnetDisconnect(...args),
}));
vi.mock("./toggleSettingsStore", async (orig) => {
  const actual = await orig<typeof import("./toggleSettingsStore")>();
  return { ...actual, getToggle: (id: string) => (id === "telnet" ? h.telnetOn : actual.getToggle(id as never)) };
});
vi.mock("@/services/ssh", () => ({
  sshConnect: h.sshConnect,
  sshDisconnect: vi.fn(async () => true),
  sshDisconnectForReconnect: vi.fn(async () => {}),
  sshDetectDistro: vi.fn(async () => null),
  sshSendInput: vi.fn(async () => {}),
}));
vi.mock("@/services/credentials", () => ({
  resolveConnectionCredentials: vi.fn(async () => ({ username: "admin", password: "pw" })),
  resolveJumpHosts: vi.fn(async () => []),
}));
vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: { getState: () => ({ connections: [olt], teamConnections: {}, setLastUsed: vi.fn(async () => {}) }) },
  connectionToFormData: vi.fn(),
}));
vi.mock("./layoutStore", () => ({
  useLayoutStore: { getState: () => ({ setSplitTabActive: vi.fn(), removeSession: vi.fn() }) },
}));
vi.mock("@/services/hostCommandRun", () => ({ runHostCommand: h.runHostCommand }));
vi.mock("@/services/auditReporter", () => ({ reportAuditClientEvent: vi.fn() }));
vi.mock("@/services/auditContextResolver", () => ({ auditContextForVaultId: vi.fn(() => ({})) }));

import { useSessionStore } from "./sessionStore";

const settle = () => new Promise((r) => setTimeout(r, 0));
const session = (id: string) => useSessionStore.getState().sessions.find((s) => s.id === id);

beforeEach(() => {
  vi.clearAllMocks();
  h.telnetOn = true;
  useSessionStore.setState({ sessions: [], activeSessionId: null });
});

describe("telnet sessions", () => {
  test("connecting a telnet host opens a telnet terminal and dials it without SSH", async () => {
    const id = await useSessionStore.getState().connect("t1");
    expect(session(id)).toMatchObject({ type: "telnet", connectionId: "t1", connectionName: "olt" });
    await settle();
    expect(h.telnetConnect).toHaveBeenCalledWith(olt, id);
    expect(h.sshConnect).not.toHaveBeenCalled();
    expect(session(id)).toMatchObject({ status: "connected", everConnected: true });
  });

  // A pre-command would be typed into the server's login prompt.
  test("host commands don't run for telnet", async () => {
    const id = await useSessionStore.getState().connect("t1");
    await settle();
    await useSessionStore.getState().disconnect(id);
    expect(h.runHostCommand).not.toHaveBeenCalled();
  });

  test("while Telnet is turned off the tab shows why and nothing is dialled", async () => {
    h.telnetOn = false;
    const id = await useSessionStore.getState().connect("t1");
    await settle();
    expect(h.telnetConnect).not.toHaveBeenCalled();
    expect(session(id)).toMatchObject({ status: "error", errorMessage: expect.stringMatching(/telnet/i) });
  });

  test("a failed dial leaves the tab in error", async () => {
    h.telnetConnect.mockRejectedValueOnce(new Error("Connection refused"));
    const id = await useSessionStore.getState().connect("t1");
    await settle();
    expect(session(id)?.status).toBe("error");
  });

  test("closing the tab drops the connection", async () => {
    const id = await useSessionStore.getState().connect("t1");
    await settle();
    await useSessionStore.getState().disconnect(id);
    expect(h.telnetDisconnect).toHaveBeenCalledWith(id);
    expect(session(id)).toBeUndefined();
  });

  // Devices often allow one Telnet session: the old one must be gone before the new dial.
  test("reconnect and the backoff's attempt close the old connection, then dial again", async () => {
    const id = await useSessionStore.getState().connect("t1");
    await settle();
    const order: string[] = [];
    h.telnetDisconnect.mockImplementation(async (_id, reconnecting) => { order.push(`close:${reconnecting}`); });
    h.telnetConnect.mockImplementation(async () => { order.push("dial"); });
    await useSessionStore.getState().reconnect(id);
    expect(session(id)?.status).toBe("connected");
    await expect(useSessionStore.getState().reconnectAttempt(id)).resolves.toMatchObject({ ok: true });
    expect(order).toEqual(["close:true", "dial", "close:true", "dial"]);
    expect(h.telnetConnect).toHaveBeenLastCalledWith(olt, id);
  });

  test("the backoff's attempt reports a refused dial instead of throwing", async () => {
    const id = await useSessionStore.getState().connect("t1");
    await settle();
    h.telnetConnect.mockRejectedValueOnce(new Error("Connection refused"));
    await expect(useSessionStore.getState().reconnectAttempt(id)).resolves.toMatchObject({ ok: false });
  });
});
