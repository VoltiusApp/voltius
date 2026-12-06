import { describe, expect, it, vi } from "vitest";
import { buildDatabaseTools, DATABASE_PERMISSIONS } from "./databases";
import type { ToolSurfacePorts } from "../coreTools";

const DB = {
  sessionId: "db1", connectionId: "c1", hostName: "orders-db", engine: "postgres", database: "shop",
  environment: "production", readOnly: false, status: "connected",
};
const RESULT = { columns: [{ name: "n", type_name: "int4" }], rows: [[1]], truncated: false, elapsedMs: 2 };
const EXPORTED = { format: "csv", rows: 1, truncated: false, binaryPreviews: false, content: "n\r\n1\r\n" };

const TAB = { id: "q1", name: "Query 1", active: true, running: false, hasStagedEdits: true };
const DRAFTED = { tabId: "q1", tabName: "Query 1" };

const STAGED = { table: { schema: "public", name: "t" }, staged: { insert: 1, update: 0, delete: 0 }, pending: 1, statements: ["INSERT …"] };

function makePorts(approve = true) {
  const audit = vi.fn();
  const approveFn = vi.fn(async ({ args }: { tool: string; args: Record<string, unknown> }) =>
    (approve ? { approve: true, scope: "c1", via: "granted", args } : { approve: false, reason: "no" }));
  const connections = [{ id: "c1", name: "orders-db", host: "db", connection_type: "database" }, { id: "c2", name: "web", host: "web" }];
  const api = {
    sessions: {
      list: vi.fn(() => [{ id: "db1", type: "database", status: "connected", connectionId: "c1" }, { id: "t1", type: "ssh", status: "connected", connectionId: "c2" }]),
      open: vi.fn(async () => "db1"),
      close: vi.fn(async () => {}),
    },
    connections: {
      list: vi.fn(async () => connections),
      get: vi.fn(async (id: string) => connections.find((c) => c.id === id) ?? null),
    },
    databases: {
      list: vi.fn(() => [DB]),
      schema: vi.fn(async () => ({ schemas: [] })),
      databases: vi.fn(async () => ({ default: "shop", names: ["shop", "billing"], complete: true })),
      query: vi.fn(async () => RESULT),
      export: vi.fn(async () => EXPORTED),
      whenConnected: vi.fn(async () => DB),
      cancel: vi.fn(async () => true),
      draft: vi.fn(async () => ({ ...DRAFTED, placed: true })),
      stageChanges: vi.fn(async () => STAGED),
      tabs: vi.fn(async () => [TAB]),
    },
  };
  const owned = new Set<string>();
  const ports = { api, approve: approveFn, audit, owned } as unknown as ToolSurfacePorts;
  return { ports, api, audit, approve: approveFn, owned };
}

const tool = (ports: ToolSurfacePorts, name: string) => buildDatabaseTools(ports).find((t) => t.name === name)!;

describe("database verbs", () => {
  it("declares the verbs that reach nothing auto and the rest prompt", () => {
    const { ports } = makePorts();
    expect(buildDatabaseTools(ports).map((t) => [t.name, t.risk])).toEqual([
      ["database_list_sessions", "auto"],
      ["database_open", "prompt"],
      ["database_close", "prompt"],
      ["database_schema", "auto"],
      ["database_list_databases", "auto"],
      ["database_draft_query", "auto"],
      ["database_stage_changes", "auto"],
      ["database_query", "prompt"],
      ["database_export", "prompt"],
      ["database_cancel", "prompt"],
    ]);
    expect(DATABASE_PERMISSIONS).toEqual(expect.arrayContaining(["database:read", "database:query", "sessions:write"]));
  });

  it("lists the open database tabs with their query tabs", async () => {
    const { ports, api } = makePorts();
    expect(await tool(ports, "database_list_sessions").execute({})).toEqual([{ ...DB, tabs: [TAB] }]);
    expect(api.databases.tabs).toHaveBeenCalledWith("db1");
  });

  it("validates the query arguments at the schema", () => {
    const { ports } = makePorts();
    const schema = tool(ports, "database_query").schema;
    expect(schema.safeParse({ sessionId: "db1", sql: "SELECT 1" }).success).toBe(true);
    expect(schema.safeParse({ sessionId: "db1", sql: "SELECT 1", limit: 1000 }).success).toBe(true);
    expect(schema.safeParse({ sessionId: "db1", sql: "SELECT 1", limit: 1001 }).success).toBe(false);
    expect(schema.safeParse({ sessionId: "db1", sql: "SELECT 1", limit: 0 }).success).toBe(false);
    expect(schema.safeParse({ sessionId: "db1", sql: "SELECT 1", limit: 2.5 }).success).toBe(false);
    expect(schema.safeParse({ sessionId: "db1", sql: "   " }).success).toBe(false);
    expect(schema.safeParse({ sql: "SELECT 1" }).success).toBe(false);
  });

  it("runs an approved query through the read-only domain verb and records it", async () => {
    const { ports, api, audit } = makePorts();
    const result = await tool(ports, "database_query").execute({ sessionId: "db1", sql: "SELECT 1", limit: 10 });
    expect(result).toEqual(RESULT);
    expect(api.databases.query).toHaveBeenCalledWith("db1", "SELECT 1", 10, undefined);
    expect(audit).toHaveBeenCalledWith(
      "c1",
      "agent.command_run",
      { tool: "database_query", approval: "granted", sessionType: "database", ownedByCaller: false },
      { command: "SELECT 1" },
    );
  });

  it("database_query runs on the named database, and its approval and audit name it", async () => {
    const { ports, api, audit, approve } = makePorts();
    await tool(ports, "database_query").execute({ sessionId: "db1", sql: "SELECT 1", database: "billing" });
    expect(api.databases.query).toHaveBeenCalledWith("db1", "SELECT 1", undefined, "billing");
    expect(approve).toHaveBeenCalledWith({ tool: "database_query", args: expect.objectContaining({ database: "billing" }) });
    expect(audit.mock.calls[0][3]).toEqual({ command: "-- database: billing\nSELECT 1" });
  });

  it("omitting database leaves the choice to the domain's own default", async () => {
    const { ports, api } = makePorts();
    await tool(ports, "database_query").execute({ sessionId: "db1", sql: "SELECT 1" });
    expect(api.databases.query).toHaveBeenCalledWith("db1", "SELECT 1", undefined, undefined);
  });

  it("a database the host doesn't show is refused with the setting named", async () => {
    const { ports, api } = makePorts();
    api.databases.query.mockRejectedValueOnce(new Error("not shown; see Databases in the host's settings"));
    expect(await tool(ports, "database_query").execute({ sessionId: "db1", sql: "SELECT 1", database: "secret" }))
      .toMatchObject({ refused: true, error: expect.stringContaining("Databases") });
  });

  it("database_list_databases returns the shown list", async () => {
    const { ports, api } = makePorts();
    expect(await tool(ports, "database_list_databases").execute({ sessionId: "db1" }))
      .toEqual({ default: "shop", databases: ["shop", "billing"], complete: true });
    expect(api.databases.databases).toHaveBeenCalledWith("db1");
  });

  it("database_schema and database_export pass the database", async () => {
    const { ports, api, audit } = makePorts();
    await tool(ports, "database_schema").execute({ sessionId: "db1", database: "billing" });
    expect(api.databases.schema).toHaveBeenCalledWith("db1", "billing");
    await tool(ports, "database_export").execute({ sessionId: "db1", table: { schema: "public", name: "t" }, format: "csv", database: "billing" });
    expect(api.databases.export).toHaveBeenCalledWith("db1", { table: { schema: "public", name: "t" } }, "csv", "billing");
    expect(audit.mock.calls[0][3]).toEqual({ command: '-- database: billing\n{"schema":"public","name":"t"}' });
  });

  it("database_draft_query with database opens the draft on that database", async () => {
    const { ports, api } = makePorts();
    await tool(ports, "database_draft_query").execute({ sessionId: "db1", sql: "SELECT 1", database: "billing" });
    expect(api.databases.draft).toHaveBeenCalledWith("db1", "SELECT 1", "replace", { newTab: false, database: "billing" });
  });

  it("runs nothing when the user rejects the query", async () => {
    const { ports, api, audit } = makePorts(false);
    const result = await tool(ports, "database_query").execute({ sessionId: "db1", sql: "SELECT 1" });
    expect(result).toMatchObject({ refused: true });
    expect(api.databases.query).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("refuses a session that is not a database tab without asking", async () => {
    const { ports, api, approve } = makePorts();
    const names = ["database_close", "database_schema", "database_list_databases", "database_draft_query", "database_query", "database_export", "database_cancel"];
    for (const name of names) {
      const result = await tool(ports, name).execute({ sessionId: "t1", sql: "SELECT 1", format: "csv" });
      expect(result).toMatchObject({ refused: true, error: expect.stringContaining("database_list_sessions") });
    }
    expect(approve).not.toHaveBeenCalled();
    expect(api.sessions.close).not.toHaveBeenCalled();
    for (const verb of ["schema", "databases", "draft", "query", "export", "cancel"] as const) expect(api.databases[verb]).not.toHaveBeenCalled();
  });

  it("hands back the domain's refusal of a write or a second statement", async () => {
    const { ports, api } = makePorts();
    api.databases.query.mockRejectedValueOnce(new Error("send one SQL statement per call"));
    const result = await tool(ports, "database_query").execute({ sessionId: "db1", sql: "SELECT 1; DELETE FROM t" });
    expect(result).toEqual({ refused: true, error: "send one SQL statement per call" });
  });

  it("opens a database host as a tab, owns it and returns it once connected", async () => {
    const { ports, api, audit, owned } = makePorts();
    expect(await tool(ports, "database_open").execute({ connectionId: "c1" })).toEqual(DB);
    expect(api.sessions.open).toHaveBeenCalledWith("c1", { background: true });
    expect(api.databases.whenConnected).toHaveBeenCalledWith("db1");
    expect(owned.has("db1")).toBe(true);
    expect(audit).toHaveBeenCalledWith("c1", "agent.session_opened", { tool: "database_open", approval: "granted" });
  });

  it("hands back the connection error with the tab's id", async () => {
    const { ports, api } = makePorts();
    api.databases.whenConnected.mockRejectedValueOnce(new Error("password authentication failed"));
    expect(await tool(ports, "database_open").execute({ connectionId: "c1" }))
      .toEqual({ refused: true, error: "password authentication failed", sessionId: "db1" });
  });

  it("refuses to open a host that is not a database, or no host, without asking", async () => {
    const { ports, api, approve } = makePorts();
    expect(await tool(ports, "database_open").execute({ connectionId: "c2" })).toMatchObject({ refused: true, error: expect.stringContaining("not a database host") });
    expect(await tool(ports, "database_open").execute({ connectionId: "nope" })).toMatchObject({ refused: true });
    expect(approve).not.toHaveBeenCalled();
    expect(api.sessions.open).not.toHaveBeenCalled();
  });

  it("re-checks a connection the approval swapped for one that is not a database", async () => {
    const { ports, api, approve } = makePorts();
    approve.mockResolvedValueOnce({ approve: true, scope: "c2", via: "prompted", args: { connectionId: "c2" } });
    expect(await tool(ports, "database_open").execute({ connectionId: "c1" })).toMatchObject({ refused: true });
    expect(api.sessions.open).not.toHaveBeenCalled();
  });

  it("closes only a database tab it opened", async () => {
    const { ports, api, audit, owned } = makePorts();
    expect(await tool(ports, "database_close").execute({ sessionId: "db1" })).toMatchObject({ refused: true });
    expect(api.sessions.close).not.toHaveBeenCalled();
    owned.add("db1");
    expect(await tool(ports, "database_close").execute({ sessionId: "db1" })).toEqual({ closed: "db1" });
    expect(api.sessions.close).toHaveBeenCalledWith("db1");
    expect(owned.has("db1")).toBe(false);
    expect(audit).toHaveBeenCalledWith("c1", "agent.session_closed", { tool: "database_close", approval: "granted" });
  });

  it("hands back the refusal to cancel the user's own query", async () => {
    const { ports, api } = makePorts();
    api.databases.cancel.mockRejectedValueOnce(new Error("That query was started by the user; only the user can cancel it"));
    expect(await tool(ports, "database_cancel").execute({ sessionId: "db1" }))
      .toMatchObject({ refused: true, error: expect.stringContaining("started by the user") });
  });

  it("cancels the running query once approved, and records it", async () => {
    const { ports, api, audit } = makePorts();
    expect(await tool(ports, "database_cancel").execute({ sessionId: "db1" })).toEqual({ cancelled: true });
    expect(api.databases.cancel).toHaveBeenCalledWith("db1");
    expect(audit).toHaveBeenCalledWith(
      "c1", "agent.command_run", { tool: "database_cancel", approval: "granted", sessionType: "database", ownedByCaller: false }, undefined,
    );
  });

  it("validates the draft arguments at the schema", () => {
    const { ports } = makePorts();
    const schema = tool(ports, "database_draft_query").schema;
    for (const mode of ["replace", "insert", "append", undefined]) {
      expect(schema.safeParse({ sessionId: "db1", sql: "SELECT 1", mode }).success).toBe(true);
    }
    expect(schema.safeParse({ sessionId: "db1", sql: "SELECT 1", mode: "prepend" }).success).toBe(false);
    expect(schema.safeParse({ sessionId: "db1", sql: " " }).success).toBe(false);
    expect(schema.safeParse({ sessionId: "db1", sql: "SELECT 1", newTab: true, tabName: "Orders" }).success).toBe(true);
    expect(schema.safeParse({ sessionId: "db1", sql: "SELECT 1", newTab: "yes" }).success).toBe(false);
    expect(schema.safeParse({ sessionId: "db1", sql: "SELECT 1", tabName: " " }).success).toBe(false);
  });

  it.each(["replace", "insert", "append"] as const)("drafts with mode %s without asking or recording", async (mode) => {
    const { ports, api, approve, audit } = makePorts();
    expect(await tool(ports, "database_draft_query").execute({ sessionId: "db1", sql: "DELETE FROM t", mode })).toEqual({ drafted: true, mode, ...DRAFTED, placed: "now" });
    expect(api.databases.draft).toHaveBeenCalledWith("db1", "DELETE FROM t", mode, { newTab: false });
    expect(approve).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("drafts by replacing the editor's text by default", async () => {
    const { ports, api } = makePorts();
    expect(await tool(ports, "database_draft_query").execute({ sessionId: "db1", sql: "SELECT 1" })).toEqual({ drafted: true, mode: "replace", ...DRAFTED, placed: "now" });
    expect(api.databases.draft).toHaveBeenCalledWith("db1", "SELECT 1", "replace", { newTab: false });
  });

  it("drafts into a new, named query tab", async () => {
    const { ports, api } = makePorts();
    await tool(ports, "database_draft_query").execute({ sessionId: "db1", sql: "SELECT 1", newTab: true, tabName: "Orders" });
    expect(api.databases.draft).toHaveBeenCalledWith("db1", "SELECT 1", "replace", { newTab: true, tabName: "Orders" });
  });

  it("says when the draft waits for the tab's editor to open", async () => {
    const { ports, api } = makePorts();
    api.databases.draft.mockResolvedValueOnce({ ...DRAFTED, placed: false });
    expect(await tool(ports, "database_draft_query").execute({ sessionId: "db1", sql: "SELECT 1" }))
      .toEqual({ drafted: true, mode: "replace", ...DRAFTED, placed: "on_open" });
  });

  it("validates the export arguments at the schema", () => {
    const { ports } = makePorts();
    const schema = tool(ports, "database_export").schema;
    const table = { schema: "public", name: "orders" };
    for (const format of ["csv", "tsv", "json", "ndjson", "sql", "markdown"]) {
      expect(schema.safeParse({ sessionId: "db1", table, format }).success).toBe(true);
    }
    expect(schema.safeParse({ sessionId: "db1", sql: "SELECT 1", format: "csv" }).success).toBe(true);
    expect(schema.safeParse({ sessionId: "db1", table: { ...table, limit: 10_000 }, format: "csv" }).success).toBe(true);
    expect(schema.safeParse({ sessionId: "db1", table: { ...table, limit: 10_001 }, format: "csv" }).success).toBe(false);
    expect(schema.safeParse({ sessionId: "db1", table, sql: "SELECT 1", format: "csv" }).success).toBe(false);
    expect(schema.safeParse({ sessionId: "db1", format: "csv" }).success).toBe(false);
    for (const format of ["xlsx", "html"]) {
      expect(schema.safeParse({ sessionId: "db1", sql: "SELECT 1", format }).success).toBe(false);
    }
  });

  it.each([
    [{ table: { schema: "public", name: "orders", limit: 5 } }, '{"schema":"public","name":"orders","limit":5}'],
    [{ sql: "SELECT * FROM orders" }, "SELECT * FROM orders"],
  ])("exports %j through the domain's read-only path and returns the text", async (source, command) => {
    const { ports, api, audit } = makePorts();
    expect(await tool(ports, "database_export").execute({ sessionId: "db1", ...source, format: "markdown" })).toEqual(EXPORTED);
    expect(api.databases.export).toHaveBeenCalledWith("db1", source, "markdown", undefined);
    expect(audit).toHaveBeenCalledWith(
      "c1", "agent.command_run", { tool: "database_export", approval: "granted", sessionType: "database", ownedByCaller: false }, { command },
    );
  });

  it("exports nothing when the user rejects it, and hands back the domain's refusal", async () => {
    const rejected = makePorts(false);
    expect(await tool(rejected.ports, "database_export").execute({ sessionId: "db1", sql: "SELECT 1", format: "csv" })).toMatchObject({ refused: true });
    expect(rejected.api.databases.export).not.toHaveBeenCalled();
    const { ports, api } = makePorts();
    api.databases.export.mockRejectedValueOnce(new Error("the statement returned no result set to export"));
    expect(await tool(ports, "database_export").execute({ sessionId: "db1", sql: "SET x = 1", format: "csv" }))
      .toEqual({ refused: true, error: "the statement returned no result set to export" });
  });

  it("validates the staged changes at the schema", () => {
    const { ports } = makePorts();
    const schema = tool(ports, "database_stage_changes").schema;
    const ok = (changes: unknown) => schema.safeParse({ sessionId: "db1", changes }).success;
    expect(ok([
      { kind: "insert", values: { id: 1, name: "x", ok: true, note: null } },
      { kind: "update", key: { id: "2" }, values: { name: null } },
      { kind: "delete", key: { id: 3 } },
    ])).toBe(true);
    expect(ok([])).toBe(false);
    expect(ok([{ kind: "upsert", key: { id: 1 } }])).toBe(false);
    expect(ok([{ kind: "update", key: { id: [1] }, values: { name: "x" } }])).toBe(false);
    expect(ok([{ kind: "insert", values: { blob: { hex: "00" } } }])).toBe(false);
  });

  it("stages changes without asking or recording, and hands back the grid's refusal", async () => {
    const { ports, api, approve, audit } = makePorts();
    const changes = [{ kind: "insert", values: { id: 1 } }];
    expect(await tool(ports, "database_stage_changes").execute({ sessionId: "db1", changes })).toEqual(STAGED);
    expect(api.databases.stageChanges).toHaveBeenCalledWith("db1", changes);
    expect(approve).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
    api.databases.stageChanges.mockRejectedValueOnce(new Error("Editing is off: this connection is read-only"));
    expect(await tool(ports, "database_stage_changes").execute({ sessionId: "db1", changes }))
      .toEqual({ refused: true, error: "Editing is off: this connection is read-only" });
    expect(await tool(ports, "database_stage_changes").execute({ sessionId: "t1", changes })).toMatchObject({ refused: true });
    expect(api.databases.stageChanges).toHaveBeenCalledTimes(2);
  });
});
