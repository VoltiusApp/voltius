import { describe, expect, it, vi } from "vitest";
import type { DbEvent } from "@/services/database";
import type { Connection, TerminalSession } from "@/types";
import { createDatabasesAPI, type DatabasePorts } from "./databases";

const tab = (id: string, over: Partial<TerminalSession> = {}): TerminalSession =>
  ({ id, connectionId: "c-pg", connectionName: "orders-db", status: "connected", type: "database", ...over }) as TerminalSession;

const CONNECTIONS: Record<string, Partial<Connection>> = {
  "c-pg": { id: "c-pg", database: { engine: "postgres", database: "shop", environment: "production", read_only: false } },
  "c-lite": { id: "c-lite", database: { engine: "sqlite", sqlite_path: "/data/app.db" } },
  "c-ssh": { id: "c-ssh" },
};

const EVENTS: DbEvent[] = [
  { kind: "begin_result", columns: [{ name: "id", type_name: "int4" }, { name: "raw", type_name: "bytea" }] },
  { kind: "rows", rows: [[{ t: "int", v: 1 }, { t: "bytes", v: { len: 2, hex: "beef" } }]] },
  { kind: "rows", rows: [[{ t: "null" }, { t: "null" }]] },
  { kind: "done", summary: { rows_affected: null, truncated: true, elapsed_ms: 4 } },
];

function makePorts(over: Partial<DatabasePorts> = {}) {
  const ports: DatabasePorts = {
    sessions: () => [
      tab("db1"),
      tab("db2", { connectionId: "c-lite", connectionName: "local", status: "connecting" }),
      tab("t1", { type: "ssh", connectionId: "c-ssh" }),
    ],
    connection: (id) => CONNECTIONS[id] as Connection | undefined,
    schema: vi.fn(async () => ({ schemas: [] })),
    split: vi.fn(async (_engine: string, sql: string) => sql.split(";").filter((s) => s.trim()).map((): [number, number] => [0, 1])),
    execute: vi.fn(async (_id: string, _sql: string, _limit: number, onEvent: (e: DbEvent) => void) => EVENTS.forEach(onEvent)),
    ...over,
  };
  return { ports, api: createDatabasesAPI(ports) };
}

describe("databases domain", () => {
  it("lists only database tabs, with the connection's settings", () => {
    const { api } = makePorts();
    expect(api.list()).toEqual([
      {
        sessionId: "db1", connectionId: "c-pg", hostName: "orders-db", engine: "postgres", database: "shop",
        environment: "production", readOnly: false, status: "connected",
      },
      {
        sessionId: "db2", connectionId: "c-lite", hostName: "local", engine: "sqlite", database: "/data/app.db",
        environment: null, readOnly: false, status: "connecting",
      },
    ]);
  });

  it("always runs a query on the read-only path, whatever the connection allows", async () => {
    const { ports, api } = makePorts();
    const result = await api.query("db1", "SELECT * FROM orders", 50);
    expect(ports.execute).toHaveBeenCalledWith("db1", "SELECT * FROM orders", 50, expect.any(Function), true);
    expect(result).toEqual({
      columns: [{ name: "id", type_name: "int4" }, { name: "raw", type_name: "bytea" }],
      rows: [[1, "0xbeef"], [null, null]],
      truncated: true,
      elapsedMs: 4,
    });
  });

  it("refuses more than one statement, or none, before running anything", async () => {
    const { ports, api } = makePorts();
    await expect(api.query("db1", "SELECT 1; DELETE FROM orders")).rejects.toThrow(/one SQL statement/);
    await expect(api.query("db1", " ; ")).rejects.toThrow(/no SQL statement/);
    expect(ports.execute).not.toHaveBeenCalled();
  });

  it("keeps the row limit between 1 and 1000", async () => {
    const { ports, api } = makePorts();
    await api.query("db1", "SELECT 1", 50_000);
    await api.query("db1", "SELECT 1", 0);
    await api.query("db1", "SELECT 1");
    expect(vi.mocked(ports.execute).mock.calls.map((c) => c[2])).toEqual([1000, 1, 100]);
  });

  it("refuses a tab that is not a connected database", async () => {
    const { ports, api } = makePorts();
    await expect(api.schema("t1")).rejects.toThrow(/no open database tab/);
    await expect(api.schema("db2")).rejects.toThrow(/connecting, not connected/);
    await expect(api.query("missing", "SELECT 1")).rejects.toThrow(/no open database tab/);
    expect(ports.schema).not.toHaveBeenCalled();
    expect(await api.schema("db1")).toEqual({ schemas: [] });
  });
});
