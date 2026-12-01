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
import { connect, disconnect } from "@/lib/database/client";
const p = {
  engine: "postgresql",
  host: "db.private",
  port: 5432,
  database: "sales",
  user: "reader",
} as const;
beforeEach(() => {
  vi.resetAllMocks();
  h.open.mockResolvedValue({ id: "forward", local_port: 40555 });
  h.close.mockResolvedValue(undefined);
});
test("bind only to loopback and preserve the database name for TLS over SSH", async () => {
  h.invoke.mockResolvedValue({ id: "database", name: "sales" });
  const s = await connect(p, "secret", "ssh-session", false);
  expect(h.open).toHaveBeenCalledWith({
    sessionId: "ssh-session",
    bindHost: "127.0.0.1",
    localPort: 0,
    remoteHost: p.host,
    remotePort: 5432,
    tunnelType: "local",
  });
  expect(h.invoke).toHaveBeenCalledWith(
    "database_open",
    expect.objectContaining({
      profile: { ...p, password: "secret", port: 40555, tunnel: true },
    }),
  );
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
