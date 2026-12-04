import { describe, expect, it, vi } from "vitest";
import type { DbResult } from "@/stores/databaseStore";
import type { Connection, TerminalSession } from "@/types";
import { createDatabasesAPI, type DatabasePorts } from "./databases";

const tab = (id: string, over: Partial<TerminalSession> = {}): TerminalSession =>
  ({ id, connectionId: "c-pg", connectionName: "orders-db", status: "connected", type: "database", ...over }) as TerminalSession;

const CONNECTIONS: Record<string, Partial<Connection>> = {
  "c-pg": { id: "c-pg", database: { engine: "postgres", database: "shop", environment: "production", read_only: false } },
  "c-lite": { id: "c-lite", database: { engine: "sqlite", sqlite_path: "/data/app.db" } },
  "c-ssh": { id: "c-ssh" },
};

const RESULT: DbResult = {
  columns: [{ name: "id", type_name: "int4" }, { name: "raw", type_name: "bytea" }],
  rows: [[{ t: "int", v: 1 }, { t: "bytes", v: { len: 2, hex: "beef" } }], [{ t: "null" }, { t: "null" }]],
  summary: { rows_affected: null, truncated: true, elapsed_ms: 4 },
};

const STAGED = {
  table: { schema: "public", name: "orders" }, staged: { insert: 1, update: 0, delete: 0 }, pending: 1,
  statements: ['INSERT INTO "public"."orders" ("id") VALUES ($1)'],
};

const TAB = { id: "q1", name: "Query 1", active: true, running: false, hasStagedEdits: false };

function makePorts(over: Partial<DatabasePorts> = {}) {
  const ports: DatabasePorts = {
    sessions: () => [
      tab("db1"),
      tab("db2", { connectionId: "c-lite", connectionName: "local", status: "connecting" }),
      tab("t1", { type: "ssh", connectionId: "c-ssh" }),
    ],
    connection: (id) => CONNECTIONS[id] as Connection | undefined,
    schema: vi.fn(async () => ({ schemas: [] })),
    databases: vi.fn(async () => ({ default: "shop", names: ["shop", "billing"], complete: true })),
    split: vi.fn(async (_engine: string, sql: string) => sql.split(";").filter((s) => s.trim()).map((): [number, number] => [0, 1])),
    run: vi.fn(async () => RESULT),
    subscribe: () => () => {},
    cancel: vi.fn(async () => true),
    draft: vi.fn(async () => ({ tabId: "q1", tabName: "Query 1", placed: true })),
    stage: vi.fn(async () => STAGED),
    focus: vi.fn(),
    tabs: vi.fn(async () => [TAB]),
    record: vi.fn(),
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

  it("runs a query as the tab's agent run, whatever the connection allows", async () => {
    const { ports, api } = makePorts();
    const result = await api.query("db1", "SELECT * FROM orders", 50);
    expect(ports.run).toHaveBeenCalledWith("db1", "postgres", "SELECT * FROM orders", 50, null);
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
    expect(ports.run).not.toHaveBeenCalled();
  });

  it("keeps the row limit between 1 and 1000", async () => {
    const { ports, api } = makePorts();
    await api.query("db1", "SELECT 1", 50_000);
    await api.query("db1", "SELECT 1", 0);
    await api.query("db1", "SELECT 1");
    expect(vi.mocked(ports.run).mock.calls.map((c) => c[3])).toEqual([1000, 1, 100]);
  });

  it("refuses a tab that is not a connected database", async () => {
    const { ports, api } = makePorts();
    await expect(api.schema("t1")).rejects.toThrow(/no open database tab/);
    await expect(api.schema("db2")).rejects.toThrow(/connecting, not connected/);
    await expect(api.query("missing", "SELECT 1")).rejects.toThrow(/no open database tab/);
    expect(ports.schema).not.toHaveBeenCalled();
    expect(await api.schema("db1")).toEqual({ schemas: [] });
    expect(ports.schema).toHaveBeenLastCalledWith("db1", null);
  });

  it("runs on the named database, and on the host's own when omitted", async () => {
    const { ports, api } = makePorts();
    await api.query("db1", "SELECT 1", 5, "billing");
    expect(ports.run).toHaveBeenLastCalledWith("db1", "postgres", "SELECT 1", 5, "billing");
    await api.query("db1", "SELECT 1", 5);
    expect(ports.run).toHaveBeenLastCalledWith("db1", "postgres", "SELECT 1", 5, null);
    await api.schema("db1", "billing");
    expect(ports.schema).toHaveBeenLastCalledWith("db1", "billing");
  });

  it("exports a table from the named database", async () => {
    const { ports, api } = makePorts();
    await api.export("db1", { table: { schema: "public", name: "invoices", limit: 2 } }, "csv", "billing");
    expect(ports.run).toHaveBeenCalledWith("db1", "postgres", 'SELECT * FROM "public"."invoices" LIMIT 3;', 2, "billing");
  });

  it("lists the databases of a connected tab", async () => {
    const { ports, api } = makePorts();
    expect(await api.databases("db1")).toEqual({ default: "shop", names: ["shop", "billing"], complete: true });
    await expect(api.databases("db2")).rejects.toThrow(/connecting, not connected/);
    expect(ports.databases).toHaveBeenCalledTimes(1);
  });

  it("hands back a port's refusal of a database the host doesn't show", async () => {
    const { api } = makePorts({ run: vi.fn(async () => { throw new Error("not shown; see Databases in the host's settings"); }) });
    await expect(api.query("db1", "SELECT 1", 5, "secret")).rejects.toThrow(/Databases/);
  });

  it("exports a table through the read-only path, one row past the limit to tell truncation", async () => {
    const { ports, api } = makePorts();
    const result = await api.export("db1", { table: { schema: "sales", name: "orders", limit: 2 } }, "csv");
    expect(ports.run).toHaveBeenCalledWith("db1", "postgres", 'SELECT * FROM "sales"."orders" LIMIT 3;', 2, null);
    expect(result).toEqual({ format: "csv", rows: 2, truncated: true, binaryPreviews: false, content: "id,raw\r\n1,0xbeef\r\n,\r\n" });
  });

  it("writes the source table into SQL exports and a placeholder for a statement", async () => {
    const { ports, api } = makePorts();
    const table = await api.export("db1", { table: { schema: "public", name: "orders" } }, "sql");
    expect(table.content).toBe('INSERT INTO "public"."orders" ("id", "raw") VALUES (1, \'\\xbeef\'::bytea);\nINSERT INTO "public"."orders" ("id", "raw") VALUES (NULL, NULL);\n');
    expect(vi.mocked(ports.run).mock.calls[0].slice(2, 4)).toEqual(['SELECT * FROM "public"."orders" LIMIT 10001;', 10_000]);
    const statement = await api.export("db1", { sql: "SELECT id, raw FROM orders" }, "ndjson");
    expect(statement.content).toBe('{"id":1,"raw":"0xbeef"}\n{"id":null,"raw":null}\n');
    expect(vi.mocked(ports.run).mock.calls[1].slice(2, 4)).toEqual(["SELECT id, raw FROM orders", 10_000]);
  });

  it("refuses to export a statement that returns no result set, or more than one statement", async () => {
    const { api } = makePorts({ run: vi.fn(async () => ({ columns: null, rows: [], summary: RESULT.summary })) });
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
    expect(await api.draft("db2", "SELECT 1")).toEqual({ tabId: "q1", tabName: "Query 1", placed: true });
    expect(ports.focus).toHaveBeenCalledWith("db2");
    expect(ports.draft).toHaveBeenCalledWith("db2", "sqlite", "SELECT 1", "replace", {});
    await api.draft("db2", "SELECT 2", "append", { newTab: true, tabName: "Orders" });
    expect(ports.draft).toHaveBeenLastCalledWith("db2", "sqlite", "SELECT 2", "append", { newTab: true, tabName: "Orders" });
    await expect(api.draft("t1", "SELECT 1")).rejects.toThrow(/no open database tab/);
    expect(ports.draft).toHaveBeenCalledTimes(2);
  });

  it("lists a database tab's query tabs", async () => {
    const { api } = makePorts();
    expect(await api.tabs("db1")).toEqual([TAB]);
    await expect(api.tabs("t1")).rejects.toThrow(/no open database tab/);
  });

  it("records the agent's queries in the host's history, failed ones too, but not refused ones", async () => {
    const { ports, api } = makePorts();
    await api.query("db1", "SELECT * FROM orders");
    expect(ports.record).toHaveBeenLastCalledWith({ hostId: "c-pg", sql: "SELECT * FROM orders", agent: true, rows: 2, durationMs: 4 });
    vi.mocked(ports.run).mockRejectedValueOnce(new Error("permission denied"));
    await expect(api.query("db1", "SELECT secret")).rejects.toThrow("permission denied");
    expect(ports.record).toHaveBeenLastCalledWith(expect.objectContaining({ sql: "SELECT secret", agent: true, rows: null, error: "permission denied" }));
    await expect(api.query("db1", "SELECT 1; SELECT 2")).rejects.toThrow(/one SQL statement/);
    await api.export("db1", { sql: "SELECT 1" }, "csv");
    expect(ports.record).toHaveBeenCalledTimes(2);
  });

  it("stages changes with the connection's read-only flag, then brings the tab forward", async () => {
    const { ports, api } = makePorts();
    const changes = [{ kind: "insert" as const, values: { id: 1 } }];
    expect(await api.stageChanges("db1", changes)).toEqual(STAGED);
    expect(ports.stage).toHaveBeenCalledWith("db1", changes, false);
    expect(ports.focus).toHaveBeenCalledWith("db1");
    await expect(api.stageChanges("db2", changes)).rejects.toThrow(/connecting, not connected/);
    vi.mocked(ports.stage).mockRejectedValueOnce(new Error("Editing is off: this connection is read-only"));
    await expect(api.stageChanges("db1", changes)).rejects.toThrow(/read-only/);
    expect(ports.focus).toHaveBeenCalledTimes(1);
  });

  it("cancels only on a database tab", async () => {
    const { ports, api } = makePorts();
    expect(await api.cancel("db1")).toBe(true);
    await expect(api.cancel("t1")).rejects.toThrow(/no open database tab/);
    expect(ports.cancel).toHaveBeenCalledTimes(1);
  });
});
