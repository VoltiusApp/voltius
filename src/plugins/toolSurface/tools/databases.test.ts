import { describe, expect, it, vi } from "vitest";
import { buildDatabaseTools, DATABASE_PERMISSIONS } from "./databases";
import type { ToolSurfacePorts } from "../coreTools";

const DB = {
  sessionId: "db1", connectionId: "c1", hostName: "orders-db", engine: "postgres", database: "shop",
  environment: "production", readOnly: false, status: "connected",
};
const RESULT = { columns: [{ name: "n", type_name: "int4" }], rows: [[1]], truncated: false, elapsedMs: 2 };

function makePorts(approve = true) {
  const audit = vi.fn();
  const approveFn = vi.fn(async ({ args }: { tool: string; args: Record<string, unknown> }) =>
    (approve ? { approve: true, scope: "c1", via: "granted", args } : { approve: false, reason: "no" }));
  const api = {
    sessions: { list: vi.fn(() => [{ id: "db1", type: "database", status: "connected", connectionId: "c1" }, { id: "t1", type: "ssh", status: "connected", connectionId: "c2" }]) },
    databases: {
      list: vi.fn(() => [DB]),
      schema: vi.fn(async () => ({ schemas: [] })),
      query: vi.fn(async () => RESULT),
    },
  };
  const ports = { api, approve: approveFn, audit, owned: new Set<string>() } as unknown as ToolSurfacePorts;
  return { ports, api, audit, approve: approveFn };
}

const tool = (ports: ToolSurfacePorts, name: string) => buildDatabaseTools(ports).find((t) => t.name === name)!;

describe("database verbs", () => {
  it("declares the read verbs auto and the query verb prompt", () => {
    const { ports } = makePorts();
    expect(buildDatabaseTools(ports).map((t) => [t.name, t.risk])).toEqual([
      ["database_list_sessions", "auto"],
      ["database_schema", "auto"],
      ["database_query", "prompt"],
    ]);
    expect(DATABASE_PERMISSIONS).toEqual(expect.arrayContaining(["database:read", "database:query"]));
  });

  it("lists the open database tabs", async () => {
    const { ports } = makePorts();
    expect(await tool(ports, "database_list_sessions").execute({})).toEqual([DB]);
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
    expect(api.databases.query).toHaveBeenCalledWith("db1", "SELECT 1", 10);
    expect(audit).toHaveBeenCalledWith(
      "c1",
      "agent.command_run",
      { tool: "database_query", approval: "granted", sessionType: "database", ownedByCaller: false },
      { command: "SELECT 1" },
    );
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
    for (const name of ["database_schema", "database_query"]) {
      const result = await tool(ports, name).execute({ sessionId: "t1", sql: "SELECT 1" });
      expect(result).toMatchObject({ refused: true, error: expect.stringContaining("database_list_sessions") });
    }
    expect(approve).not.toHaveBeenCalled();
    expect(api.databases.schema).not.toHaveBeenCalled();
    expect(api.databases.query).not.toHaveBeenCalled();
  });

  it("hands back the domain's refusal of a write or a second statement", async () => {
    const { ports, api } = makePorts();
    api.databases.query.mockRejectedValueOnce(new Error("send one SQL statement per call"));
    const result = await tool(ports, "database_query").execute({ sessionId: "db1", sql: "SELECT 1; DELETE FROM t" });
    expect(result).toEqual({ refused: true, error: "send one SQL statement per call" });
  });
});
