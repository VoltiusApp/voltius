import { describe, expect, test, vi } from "vitest";

vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("@/services/vault", () => ({ getSecret: vi.fn() }));
vi.mock("@/services/credentials", () => ({ findConnection: () => undefined }));

import { buildPingTargets } from "./pingTargets";
import type { Connection, TerminalSession } from "@/types";

function conn(over: Partial<Connection>): Connection {
  return { id: "c1", name: "c1", host: "h1", port: 22, username: "u", ...over } as Connection;
}

function sess(over: Partial<TerminalSession>): TerminalSession {
  return { id: "s1", connectionId: "c1", type: "ssh", status: "connected", ...over } as TerminalSession;
}

describe("buildPingTargets", () => {
  test("the same socket path behind two jump hosts gets one probe each", () => {
    const socket = (id: string, jump: string) =>
      conn({ id, host: "/run/mysqld/mysqld.sock", port: 3306, connection_type: "database", jump_hosts: [{ id: "x", connection_id: jump }] });
    const targets = buildPingTargets([socket("a", "j1"), socket("b", "j2"), socket("c", "j1")], []);
    expect(targets.map((t) => [t.key, t.connectionIds])).toEqual([
      ["/run/mysqld/mysqld.sock:3306|via:j1", ["a", "c"]],
      ["/run/mysqld/mysqld.sock:3306|via:j2", ["b"]],
    ]);
  });

  test("collapses connections sharing host:port into one target", () => {
    const targets = buildPingTargets(
      [conn({ id: "a" }), conn({ id: "b" }), conn({ id: "c", host: "h2" })],
      [],
    );
    expect(targets).toHaveLength(2);
    const first = targets.find((t) => t.key === "h1:22")!;
    expect(first.connectionIds).toEqual(["a", "b"]);
  });

  test("does not collapse the same host on different ports", () => {
    const targets = buildPingTargets([conn({ id: "a" }), conn({ id: "b", port: 2222 })], []);
    expect(targets.map((t) => t.key).sort()).toEqual(["h1:22", "h1:2222"]);
  });

  test("a knock-protected and a plain host on one address get separate probes", () => {
    const targets = buildPingTargets([conn({ id: "a", port_knock: { enabled: true } }), conn({ id: "b" })], []);
    expect(targets.map((t) => t.key).sort()).toEqual(["h1:22", "h1:22|k"]);
  });

  test("never probes a VNC host, still probes RDP", () => {
    const targets = buildPingTargets([conn({ id: "v", port: 5901, connection_type: "vnc" }), conn({ id: "r", port: 3389, connection_type: "rdp" })], []);
    expect(targets.map((t) => t.key)).toEqual(["h1:3389"]);
  });

  test("excludes ping_disabled connections", () => {
    const targets = buildPingTargets([conn({ id: "a", ping_disabled: true })], []);
    expect(targets).toHaveLength(0);
  });

  test("drops the target when every sharing connection is disabled", () => {
    const targets = buildPingTargets(
      [conn({ id: "a", ping_disabled: true }), conn({ id: "b", ping_disabled: true })],
      [],
    );
    expect(targets).toHaveLength(0);
  });

  test("excludes connections without a host, such as serial", () => {
    const targets = buildPingTargets([conn({ id: "a", host: "" })], []);
    expect(targets).toHaveLength(0);
  });

  test("attaches a live ssh session id", () => {
    const targets = buildPingTargets([conn({ id: "a" })], [sess({ id: "s9", connectionId: "a" })]);
    expect(targets[0].sessionId).toBe("s9");
  });

  test("ignores sessions that are not connected ssh", () => {
    const targets = buildPingTargets(
      [conn({ id: "a" })],
      [sess({ connectionId: "a", status: "connecting" }), sess({ connectionId: "a", type: "local" })],
    );
    expect(targets[0].sessionId).toBeNull();
  });

  test("a session on any sharing connection makes the whole target session-backed", () => {
    const targets = buildPingTargets(
      [conn({ id: "a" }), conn({ id: "b" })],
      [sess({ id: "s7", connectionId: "b" })],
    );
    expect(targets[0].sessionId).toBe("s7");
    expect(targets[0].connection.id).toBe("b");
  });
});
