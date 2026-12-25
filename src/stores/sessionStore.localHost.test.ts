// @vitest-environment jsdom
import { test, expect, vi, beforeEach } from "vitest";
import type { Connection } from "@/types";

const connection = {
  id: "c-local",
  name: "tmux first",
  connection_type: "local",
  host: "",
  port: 0,
  username: "",
  auth_type: "password",
  tags: [],
  vault_id: "personal",
  env_vars: [{ id: "e1", key: "TMUX_TMPDIR", value: "/tmp/tmux" }],
  local: { shell: "/bin/zsh", cwd: "~/work", startup_command: "tmux attach -t first" },
} as unknown as Connection;

const h = vi.hoisted(() => ({
  localConnect: vi.fn(async (_id: string, options?: { shell?: string }) => options?.shell ?? "/bin/zsh"),
  localDisconnect: vi.fn(async () => {}),
  policyShell: vi.fn(async (shell?: string) => shell ?? "/bin/zsh"),
  setLastUsed: vi.fn(async () => {}),
  resolveConnectionCredentials: vi.fn(async () => ({ username: "" })),
  connections: [] as Connection[],
}));

vi.mock("@/services/local", () => ({
  localConnect: h.localConnect,
  localDisconnect: h.localDisconnect,
  policyShell: h.policyShell,
}));
vi.mock("@/services/ssh", () => ({
  sshConnect: vi.fn(async () => {}),
  sshDisconnect: vi.fn(async () => true),
  sshDisconnectForReconnect: vi.fn(async () => {}),
  sshDetectDistro: vi.fn(async () => null),
}));
vi.mock("@/services/serial", () => ({
  serialConnect: vi.fn(async () => ({ dtr: true, rts: true })),
  serialDisconnect: vi.fn(async () => {}),
  serialSetLine: vi.fn(async () => ({ dtr: true, rts: true })),
  serialListPorts: vi.fn(async () => []),
}));
vi.mock("@/services/telnet", () => ({
  telnetConnect: vi.fn(async () => {}),
  telnetDisconnect: vi.fn(async () => {}),
}));
vi.mock("./reconnectBackoffCore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./reconnectBackoffCore")>()),
  cancelBackoff: vi.fn(),
}));
vi.mock("@/services/credentials", () => ({
  resolveConnectionCredentials: h.resolveConnectionCredentials,
  resolveJumpHosts: vi.fn(async () => []),
}));
vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: {
    getState: () => ({
      connections: h.connections,
      teamConnections: {},
      setLastUsed: h.setLastUsed,
      updateConnection: vi.fn(async () => {}),
    }),
  },
  connectionToFormData: (c: Connection) => ({ name: c.name, connection_type: c.connection_type }),
}));
vi.mock("./layoutStore", () => ({
  useLayoutStore: { getState: () => ({ setSplitTabActive: vi.fn(), removeSession: vi.fn() }) },
}));
vi.mock("@/services/hostCommandRun", () => ({ runHostCommand: vi.fn(async () => {}) }));
vi.mock("@/services/auditReporter", () => ({ reportAuditClientEvent: vi.fn() }));
vi.mock("@/services/auditContextResolver", () => ({ auditContextForVaultId: vi.fn(() => ({})) }));

import { useSessionStore } from "./sessionStore";
import { BackendError } from "@/services/backendErrors";

beforeEach(() => {
  vi.clearAllMocks();
  h.localConnect.mockImplementation(async (_id: string, options?: { shell?: string }) => options?.shell ?? "/bin/zsh");
  h.connections.splice(0, h.connections.length, connection);
  useSessionStore.setState({ sessions: [], activeSessionId: null });
});

test("a saved local host opens a local terminal with its shell, cwd, env and startup command", async () => {
  const id = await useSessionStore.getState().connect(connection.id);

  expect(h.localConnect).toHaveBeenCalledWith(id, expect.objectContaining({
    cols: 80,
    rows: 24,
    shell: "/bin/zsh",
    cwd: "~/work",
    fallbackCwd: undefined,
    env: { TMUX_TMPDIR: "/tmp/tmux" },
    startupCommand: "tmux attach -t first",
    savedHost: true,
  }));
  expect(h.resolveConnectionCredentials).not.toHaveBeenCalled();
  expect(h.setLastUsed).toHaveBeenCalledWith(connection.id);

  const session = useSessionStore.getState().sessions.find((s) => s.id === id);
  expect(session).toMatchObject({
    connectionId: "c-local",
    connectionName: "tmux first",
    type: "local",
    status: "connected",
    localShell: "/bin/zsh",
  });
});

test("a local host without settings leaves the directory to the backend (home)", async () => {
  const bare = { ...connection, id: "c-bare", name: "plain", env_vars: [], local: undefined } as unknown as Connection;
  h.connections.push(bare);

  const id = await useSessionStore.getState().connect(bare.id);

  expect(h.localConnect).toHaveBeenCalledWith(id, expect.objectContaining({
    shell: undefined,
    cwd: undefined,
    fallbackCwd: undefined,
    env: undefined,
    startupCommand: undefined,
    savedHost: true,
  }));
  const session = useSessionStore.getState().sessions.find((s) => s.id === id);
  expect(session).toMatchObject({ connectionId: "c-bare", type: "local", status: "connected" });
});

test("a tracked directory is passed separately when the host sets no cwd or startup command", async () => {
  const tracked = { ...connection, id: "c-tracked", name: "tracked", env_vars: [], local: { shell: "/bin/zsh" } } as unknown as Connection;
  h.connections.push(tracked);
  useSessionStore.getState().beginSession(tracked.id, "/other/project");
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(h.localConnect).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
    cwd: undefined,
    fallbackCwd: "/other/project",
    savedHost: true,
  }));
});

test("a startup command ignores the tracked directory; without a configured cwd it opens home", async () => {
  const startupOnly = {
    ...connection, id: "c-startup", name: "startup", env_vars: [],
    local: { shell: "/bin/zsh", startup_command: "tmux attach -t first" },
  } as unknown as Connection;
  h.connections.push(startupOnly);
  useSessionStore.getState().beginSession(startupOnly.id, "/other/project");
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(h.localConnect).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
    cwd: undefined,
    fallbackCwd: undefined,
    startupCommand: "tmux attach -t first",
    savedHost: true,
  }));
});

test("the configured working directory wins over a tracked one", async () => {
  useSessionStore.getState().beginSession(connection.id, "/other/project");
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(h.localConnect).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
    cwd: "~/work",
    fallbackCwd: undefined,
  }));
});

test("a refused local host stops with its prompt and retries after approval", async () => {
  const refused = new BackendError("local-host-not-trusted", "not allowed", { command: "key", details: "Shell: /bin/zsh" });
  h.localConnect.mockRejectedValueOnce(refused);

  const id = await useSessionStore.getState().connect(connection.id);
  const failed = useSessionStore.getState().sessions.find((s) => s.id === id);
  expect(failed).toMatchObject({
    status: "error",
    errorCode: "local-host-not-trusted",
    errorParams: { command: "key", details: "Shell: /bin/zsh" },
  });

  await useSessionStore.getState().reconnect(id);
  const retried = useSessionStore.getState().sessions.find((s) => s.id === id);
  expect(retried).toMatchObject({ status: "connected", type: "local" });
  expect(h.localConnect).toHaveBeenCalledTimes(2);
});

test("retry after a refusal keeps the tracked directory outside approval", async () => {
  const tracked = { ...connection, id: "c-retry", name: "tracked", env_vars: [], local: { shell: "/bin/zsh" } } as unknown as Connection;
  h.connections.push(tracked);
  const refused = new BackendError("local-host-not-trusted", "not allowed", { command: "key", details: "Shell: /bin/zsh" });
  h.localConnect.mockRejectedValueOnce(refused);

  const id = useSessionStore.getState().beginSession(tracked.id, "/other/project");
  await new Promise((resolve) => setTimeout(resolve, 0));
  await useSessionStore.getState().reconnect(id);

  expect(h.localConnect).toHaveBeenLastCalledWith(id, expect.objectContaining({
    cwd: undefined,
    fallbackCwd: "/other/project",
  }));
});

test("reconnect on a saved local session whose host is gone fails without spawning", async () => {
  useSessionStore.setState({
    sessions: [{
      id: "s-gone", connectionId: "missing", connectionName: "gone",
      status: "error", type: "local",
    }],
    activeSessionId: "s-gone",
  });
  await useSessionStore.getState().reconnect("s-gone");

  expect(h.localConnect).not.toHaveBeenCalled();
  expect(useSessionStore.getState().sessions.find((s) => s.id === "s-gone")?.status).toBe("error");
});

test("reconnect on a local command tab does nothing", async () => {
  useSessionStore.setState({
    sessions: [{
      id: "s-cmd", connectionId: "local", connectionName: "sftp",
      status: "error", type: "local", localCommand: "/usr/bin/sftp", localArgs: ["prod"],
    }],
    activeSessionId: "s-cmd",
  });
  await useSessionStore.getState().reconnect("s-cmd");

  expect(h.localConnect).not.toHaveBeenCalled();
  expect(useSessionStore.getState().sessions.find((s) => s.id === "s-cmd")?.status).toBe("error");
});
