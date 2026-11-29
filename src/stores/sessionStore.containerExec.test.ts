// @vitest-environment jsdom
import { test, expect, vi, beforeEach } from "vitest";
import type { Connection, TerminalSession } from "@/types";

const connection = {
  id: "c1",
  name: "pve",
  host: "h1",
  port: 22,
  username: "root",
  password: "pw",
  connection_type: "ssh",
  persist_session: true,
} as unknown as Connection;

const sshConnect = vi.hoisted(() => vi.fn(async (_p: Record<string, unknown>) => {}));
const containerExecOpen = vi.hoisted(() => vi.fn(async (_id: string, _via: string, _t: unknown) => {}));
const runHostCommand = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("@/services/ssh", () => ({
  sshConnect,
  sshDisconnect: vi.fn(async () => true),
  sshDisconnectForReconnect: vi.fn(async () => {}),
  sshDetectDistro: vi.fn(async () => null),
  sshSendInput: vi.fn(async () => {}),
}));
vi.mock("@/services/containerExec", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/containerExec")>()),
  containerExecOpen,
}));
vi.mock("@/services/credentials", () => ({
  resolveConnectionCredentials: vi.fn(async () => ({ username: "root", password: "pw" })),
  resolveJumpHosts: vi.fn(async () => []),
}));
vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: {
    getState: () => ({ connections: [connection], teamConnections: {}, setLastUsed: vi.fn(async () => {}) }),
  },
  connectionToFormData: vi.fn(),
}));
vi.mock("./layoutStore", () => ({ useLayoutStore: { getState: () => ({ setSplitTabActive: vi.fn() }) } }));
vi.mock("@/services/hostCommandRun", () => ({ runHostCommand }));
vi.mock("@/services/auditReporter", () => ({ reportAuditClientEvent: vi.fn() }));
vi.mock("@/services/auditContextResolver", () => ({ auditContextForVaultId: vi.fn(() => ({})) }));

import { useSessionStore } from "./sessionStore";

const tab = (id: string, extra: Partial<TerminalSession> = {}) =>
  ({ id, connectionId: "c1", connectionName: id, status: "connected", type: "ssh", connectedUsername: "root", ...extra }) as TerminalSession;
const lxcTab = (id: string, vmid: number) =>
  tab(id, { status: "connecting", connectionName: `pct: ${vmid}`, containerExec: { kind: "lxc", vmid, parentSessionId: "pve" } });

beforeEach(() => {
  vi.clearAllMocks();
  containerExecOpen.mockImplementation(async () => {});
});

test("a dropped LXC tab reopens on its parent's live connection without dialing", async () => {
  useSessionStore.setState({ sessions: [tab("pve"), lxcTab("lxc", 101)] });
  await expect(useSessionStore.getState().reconnectAttempt("lxc")).resolves.toEqual({ ok: true });
  expect(containerExecOpen).toHaveBeenCalledWith("lxc", "pve", { kind: "lxc", vmid: 101 });
  expect(sshConnect).not.toHaveBeenCalled();
  expect(runHostCommand).not.toHaveBeenCalled();
  expect(useSessionStore.getState().sessions.find((s) => s.id === "lxc")?.connectedUsername).toBe("root");
});

test("with the host tab closed, an LXC tab dials the host and reopens the container, never a host shell", async () => {
  useSessionStore.setState({ sessions: [lxcTab("lxc", 101)] });
  await expect(useSessionStore.getState().reconnectAttempt("lxc")).resolves.toEqual({ ok: true });
  expect(sshConnect).toHaveBeenCalledTimes(1);
  expect(sshConnect.mock.calls[0][0]).toMatchObject({
    sessionId: "lxc",
    host: "h1",
    container: { kind: "lxc", vmid: 101 },
    persist: false,
    attachOnly: false,
    restore: false,
  });
  expect(runHostCommand).not.toHaveBeenCalled();
});

test("a carrier whose connection is gone falls through to a dial", async () => {
  containerExecOpen.mockRejectedValueOnce(new Error("Session not found"));
  useSessionStore.setState({ sessions: [tab("pve"), lxcTab("lxc", 101)] });
  await useSessionStore.getState().reconnect("lxc");
  expect(sshConnect.mock.calls[0][0]).toMatchObject({ container: { kind: "lxc", vmid: 101 } });
  expect(useSessionStore.getState().sessions.find((s) => s.id === "lxc")?.status).toBe("connected");
});

test("LXC tabs dropped together dial once and the others reopen on that connection", async () => {
  const live = new Set<string>();
  sshConnect.mockImplementation(async (p) => {
    live.add(p.sessionId as string);
  });
  containerExecOpen.mockImplementation(async (id, via) => {
    if (!live.has(via)) throw new Error("Session not found");
    live.add(id);
  });
  useSessionStore.setState({ sessions: [lxcTab("a", 101), lxcTab("b", 102), lxcTab("c", 103)] });
  const { reconnectAttempt } = useSessionStore.getState();
  const results = await Promise.all(["a", "b", "c"].map((id) => reconnectAttempt(id)));
  expect(results.every((r) => r.ok)).toBe(true);
  expect(sshConnect).toHaveBeenCalledTimes(1);
  expect(live).toEqual(new Set(["a", "b", "c"]));
});

test("a plain host tab still reconnects to its login shell", async () => {
  useSessionStore.setState({ sessions: [tab("pve", { status: "connecting" })] });
  await useSessionStore.getState().reconnectAttempt("pve");
  expect(sshConnect.mock.calls[0][0].container).toBeUndefined();
  expect(containerExecOpen).not.toHaveBeenCalled();
  expect(runHostCommand).toHaveBeenCalled();
});
