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
  localConnect: vi.fn(async (...args: unknown[]) => args[3] ?? "/bin/zsh"),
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

beforeEach(() => {
  vi.clearAllMocks();
  h.connections.splice(0, h.connections.length, connection);
  useSessionStore.setState({ sessions: [], activeSessionId: null });
});

test("a saved local host opens a local terminal with its shell, cwd, env and startup command", async () => {
  const id = await useSessionStore.getState().connect(connection.id);

  expect(h.localConnect).toHaveBeenCalledWith(
    id, 80, 24, "/bin/zsh", "~/work", expect.any(Boolean), undefined,
    { TMUX_TMPDIR: "/tmp/tmux" }, undefined, "tmux attach -t first",
  );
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

test("a local host without settings starts in the home directory with no startup command", async () => {
  const bare = { ...connection, id: "c-bare", name: "plain", env_vars: [], local: undefined } as unknown as Connection;
  h.connections.push(bare);

  const id = await useSessionStore.getState().connect(bare.id);

  expect(h.localConnect).toHaveBeenCalledWith(
    id, 80, 24, undefined, "~", expect.any(Boolean), undefined,
    undefined, undefined, undefined,
  );
  const session = useSessionStore.getState().sessions.find((s) => s.id === id);
  expect(session).toMatchObject({ connectionId: "c-bare", type: "local", status: "connected" });
});
