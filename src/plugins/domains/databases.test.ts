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
    subscribe: () => () => {},
    cancel: vi.fn(async () => true),
    draft: vi.fn(async () => {}),
    focus: vi.fn(),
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

  it("exports a table through the read-only path, one row past the limit to tell truncation", async () => {
    const { ports, api } = makePorts();
    const result = await api.export("db1", { table: { schema: "sales", name: "orders", limit: 2 } }, "csv");
    expect(ports.execute).toHaveBeenCalledWith("db1", 'SELECT * FROM "sales"."orders" LIMIT 3;', 2, expect.any(Function), true);
    expect(result).toEqual({ format: "csv", rows: 2, truncated: true, binaryPreviews: false, content: "id,raw\r\n1,0xbeef\r\n,\r\n" });
  });

  it("writes the source table into SQL exports and a placeholder for a statement", async () => {
    const { ports, api } = makePorts();
    const table = await api.export("db1", { table: { schema: "public", name: "orders" } }, "sql");
    expect(table.content).toBe('INSERT INTO "orders" ("id", "raw") VALUES (1, \'\\xbeef\'::bytea);\nINSERT INTO "orders" ("id", "raw") VALUES (NULL, NULL);\n');
    expect(vi.mocked(ports.execute).mock.calls[0].slice(1, 3)).toEqual(['SELECT * FROM "orders" LIMIT 10001;', 10_000]);
    const statement = await api.export("db1", { sql: "SELECT id, raw FROM orders" }, "ndjson");
    expect(statement.content).toBe('{"id":1,"raw":"0xbeef"}\n{"id":null,"raw":null}\n');
    expect(vi.mocked(ports.execute).mock.calls[1].slice(1, 3)).toEqual(["SELECT id, raw FROM orders", 10_000]);
  });

  it("refuses to export a statement that returns no result set, or more than one statement", async () => {
    const { api } = makePorts({ execute: vi.fn(async (_i: string, _s: string, _l: number, onEvent: (e: DbEvent) => void) => onEvent(EVENTS[3])) });
    await expect(api.export("db1", { sql: "SET x = 1" }, "json")).rejects.toThrow(/no result set/);
    await expect(api.export("db1", { sql: "SELECT 1; SELECT 2" }, "json")).rejects.toThrow(/one SQL statement/);
  });

  it("waits for a connecting tab to connect, and hands back the connection error", async () => {
    const sessions = [tab("db1", { status: "connecting" }), tab("db2", { status: "connecting" })];
    const listeners = new Set<() => void>();
    const { api } = makePorts({
      sessions: () => sessions,
      subscribe: (l) => (listeners.add(l), () => listeners.delete(l)),
    });
    const connecting = api.whenConnected("db1");
    const failing = api.whenConnected("db2");
    sessions[0] = tab("db1", { status: "connected" });
    sessions[1] = tab("db2", { status: "error", errorMessage: "password authentication failed" });
    listeners.forEach((l) => l());
    await expect(connecting).resolves.toMatchObject({ sessionId: "db1", status: "connected", engine: "postgres" });
    await expect(failing).rejects.toThrow("password authentication failed");
    expect(listeners.size).toBe(0);
  });

  it("stops waiting after the timeout and reports the tab still connecting", async () => {
    vi.useFakeTimers();
    try {
      const { api } = makePorts({ sessions: () => [tab("db1", { status: "connecting" })] });
      const waiting = api.whenConnected("db1", 50);
      await vi.advanceTimersByTimeAsync(50);
      await expect(waiting).resolves.toMatchObject({ sessionId: "db1", status: "connecting" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("drafts into the tab's editor after bringing it forward, replacing by default", async () => {
    const { ports, api } = makePorts();
    await api.draft("db2", "SELECT 1");
    expect(ports.focus).toHaveBeenCalledWith("db2");
    expect(ports.draft).toHaveBeenCalledWith("db2", "sqlite", "SELECT 1", "replace");
    await expect(api.draft("t1", "SELECT 1")).rejects.toThrow(/no open database tab/);
    expect(ports.draft).toHaveBeenCalledTimes(1);
  });

  it("cancels only on a database tab", async () => {
    const { ports, api } = makePorts();
    expect(await api.cancel("db1")).toBe(true);
    await expect(api.cancel("t1")).rejects.toThrow(/no open database tab/);
    expect(ports.cancel).toHaveBeenCalledTimes(1);
  });
});
