import { expect, test, vi, beforeEach } from "vitest";
const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  open: vi.fn(),
  close: vi.fn(),
}));
vi.mock("@/lib/invoke", () => ({ invoke: h.invoke }));
vi.mock("@/services/portForwardingTunnels", () => ({
  openPfTunnel: h.open,
  closePfTunnel: h.close,
}));
vi.mock("@/services/leaveLockSuppression", () => ({
  withLeaveLockSuppressed: (run: () => unknown) => run(),
}));
import { connect, disconnect, testConnection } from "@/lib/database/client";
import type { SavedConnection } from "@/lib/database/profiles";
const p = {
  engine: "postgresql",
  host: "db.private",
  port: 5432,
  database: "sales",
  user: "reader",
} as const;
const wire = {
  ...p,
  password: "secret",
  port: 40555,
  tunnel: true,
  tlsMode: "verify-full",
  disableTls: false,
  clientKeyPem: null,
};
beforeEach(() => {
  vi.resetAllMocks();
  h.open.mockResolvedValue({ id: "forward", local_port: 40555 });
  h.close.mockResolvedValue(undefined);
});
test("bind only to loopback and preserve the database name for TLS over SSH", async () => {
  h.invoke.mockResolvedValue({
    id: "database",
    name: "sales",
    database: "sales",
    serverVersion: "PostgreSQL 16.4",
    writable: true,
  });
  const s = await connect(p, "secret", "ssh-session", true);
  expect(h.open).toHaveBeenCalledWith({
    sessionId: "ssh-session",
    bindHost: "127.0.0.1",
    localPort: 0,
    remoteHost: p.host,
    remotePort: 5432,
    tunnelType: "local",
  });
  expect(h.invoke).toHaveBeenCalledWith("database_open", {
    profile: wire,
    databaseOverride: null,
    writable: true,
  });
  expect(s).toMatchObject({ serverVersion: "PostgreSQL 16.4", writable: true, database: "sales" });
  await disconnect(s!);
  expect(h.close).toHaveBeenCalledWith("ssh-session", "forward");
});
test("a failed server login releases its SSH forward", async () => {
  h.invoke.mockRejectedValue(Error("login failed"));
  await expect(connect(p, "secret", "ssh-session", false)).rejects.toThrow(
    "login failed",
  );
  expect(h.close).toHaveBeenCalledWith("ssh-session", "forward");
});
test("an unassigned tunnel port is closed before the driver receives credentials", async () => {
  h.open.mockResolvedValue({ id: "forward", local_port: 0 });
  await expect(connect(p, "secret", "ssh-session", false)).rejects.toThrow(
    "local port",
  );
  expect(h.invoke).not.toHaveBeenCalled();
  expect(h.close).toHaveBeenCalledWith("ssh-session", "forward");
});
test("a saved profile sends its reference, route and database override; the backend decides writability", async () => {
  h.invoke.mockResolvedValue({ id: "d", name: "Sales", database: "archive", serverVersion: "v", writable: false });
  const saved = { scope: '["personal"]', id: "uuid", revision: 4, sshHost: "bastion" } as SavedConnection;
  const s = await connect(p, "", "ssh-session", true, saved, { databaseOverride: "archive" });
  expect(h.invoke).toHaveBeenCalledWith(
    "database_open",
    expect.objectContaining({
      saved: { scope: '["personal"]', id: "uuid", revision: 4 },
      sshHost: "bastion",
      databaseOverride: "archive",
      writable: true,
    }),
  );
  expect(s).toMatchObject({ writable: false, saved: { scope: '["personal"]', id: "uuid" } });
});
test("TLS mode and an entered client key reach the driver; legacy disableTls maps to disable", async () => {
  h.invoke.mockResolvedValue("PostgreSQL 16.4");
  const result = await testConnection({ ...p, disableTls: true }, "pw", "", undefined, { clientKeyPem: "KEY" });
  expect(h.open).not.toHaveBeenCalled();
  expect(h.invoke).toHaveBeenCalledWith(
    "database_test",
    expect.objectContaining({
      profile: expect.objectContaining({ tlsMode: "disable", disableTls: true, clientKeyPem: "KEY", tunnel: false }),
    }),
  );
  expect(result.serverVersion).toBe("PostgreSQL 16.4");
  expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
});
test("a connection test always closes its SSH forward", async () => {
  h.invoke.mockResolvedValue("MySQL 8.4");
  await testConnection({ ...p, engine: "mysql", tlsMode: "require" }, "pw", "ssh-session");
  expect(h.close).toHaveBeenCalledWith("ssh-session", "forward");
  h.invoke.mockRejectedValue(Error("Access denied"));
  await expect(testConnection(p, "pw", "ssh-session")).rejects.toThrow("Access denied");
  expect(h.close).toHaveBeenCalledTimes(2);
});
