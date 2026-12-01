// @vitest-environment jsdom
import { test, expect, vi, beforeEach } from "vitest";
import type { Connection, TerminalSession } from "@/types";

const h = vi.hoisted(() => ({
  connection: {
    id: "c1",
    name: "db",
    host: "h1",
    port: 22,
    username: "deploy",
    password: "pw",
    connection_type: "ssh",
    share_connection: true,
  } as unknown as Connection,
  sshConnect: vi.fn(async (_p: Record<string, unknown>) => {}),
  credentials: vi.fn(async () => ({ username: "deploy", password: "pw" })),
}));

vi.mock("@/services/ssh", () => ({
  sshConnect: h.sshConnect,
  sshDisconnect: vi.fn(async () => true),
  sshDisconnectForReconnect: vi.fn(async () => {}),
  sshDetectDistro: vi.fn(async () => null),
  sshSendInput: vi.fn(async () => {}),
}));
vi.mock("@/services/credentials", () => ({
  resolveConnectionCredentials: h.credentials,
  resolveJumpHosts: vi.fn(async () => []),
}));
vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: {
    getState: () => ({ connections: [h.connection], teamConnections: {}, setLastUsed: vi.fn(async () => {}) }),
  },
  connectionToFormData: vi.fn(),
}));
vi.mock("./layoutStore", () => ({ useLayoutStore: { getState: () => ({ setSplitTabActive: vi.fn() }) } }));
vi.mock("@/services/hostCommandRun", () => ({ runHostCommand: vi.fn(async () => {}) }));
vi.mock("@/services/auditReporter", () => ({ reportAuditClientEvent: vi.fn() }));
vi.mock("@/services/auditContextResolver", () => ({ auditContextForVaultId: vi.fn(() => ({})) }));

import { useSessionStore } from "./sessionStore";

const tab = (id: string) =>
  ({ id, connectionId: "c1", connectionName: id, status: "disconnected", type: "ssh", connectedUsername: "deploy" }) as TerminalSession;

function trackDials() {
  const peak = { now: 0, max: 0 };
  h.sshConnect.mockImplementation(async () => {
    peak.max = Math.max(peak.max, ++peak.now);
    await new Promise((r) => setTimeout(r, 5));
    peak.now--;
  });
  return peak;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.sshConnect.mockImplementation(async () => {});
  h.credentials.mockImplementation(async () => ({ username: "deploy", password: "pw" }));
  (h.connection as { share_connection?: boolean }).share_connection = true;
  useSessionStore.setState({ sessions: ["a", "b", "c"].map(tab) });
});

test("tabs of a host that shares its connection reconnect one at a time", async () => {
  const peak = trackDials();
  const { reconnectAttempt } = useSessionStore.getState();
  const results = await Promise.all(["a", "b", "c"].map((id) => reconnectAttempt(id)));
  expect(results.every((r) => r.ok)).toBe(true);
  expect(h.sshConnect).toHaveBeenCalledTimes(3);
  expect(peak.max).toBe(1);
});

test("tabs of a host that doesn't share its connection still reconnect together", async () => {
  (h.connection as { share_connection?: boolean }).share_connection = false;
  const peak = trackDials();
  const { reconnectAttempt } = useSessionStore.getState();
  await Promise.all(["a", "b", "c"].map((id) => reconnectAttempt(id)));
  expect(peak.max).toBe(3);
});

test("a tab signing in as another user doesn't queue behind the host's shared dial", async () => {
  h.credentials.mockResolvedValueOnce({ username: "deploy", password: "pw" });
  h.credentials.mockResolvedValueOnce({ username: "root", password: "other" });
  const peak = trackDials();
  const { reconnectAttempt } = useSessionStore.getState();
  await Promise.all(["a", "b"].map((id) => reconnectAttempt(id)));
  expect(peak.max).toBe(2);
});

test("only an automatic reconnect may join a shared connection; one the user asked for dials afresh", async () => {
  const { reconnect, reconnectAttempt } = useSessionStore.getState();
  await reconnectAttempt("a");
  await reconnect("b");
  await reconnect("c", { restore: true, joinShared: true });
  const joins = Object.fromEntries(h.sshConnect.mock.calls.map(([p]) => [p.sessionId, p.joinShared]));
  expect(joins).toEqual({ a: true, b: false, c: true });
});

test("re-entering a passphrase dials afresh", async () => {
  await useSessionStore.getState().reconnectWithPassphrase("a", "secret", false);
  expect(h.sshConnect.mock.calls[0][0]).toMatchObject({ sessionId: "a", joinShared: false });
});
