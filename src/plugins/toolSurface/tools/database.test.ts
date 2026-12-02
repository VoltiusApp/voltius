import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ToolSurfacePorts } from "../coreTools";
import {
  buildDatabaseTools,
  DEFAULT_QUERY_ROWS,
  type DatabasePort,
  type DatabaseSessionInfo,
} from "./database";

const session = (over: Partial<DatabaseSessionInfo> = {}): DatabaseSessionInfo => ({
  id: "db-1",
  name: "shop",
  engine: "postgresql",
  database: "shop",
  serverVersion: "PostgreSQL 16.4",
  readOnly: false,
  environment: "",
  transaction: { mode: "auto", open: false },
  ...over,
});

/** Fake port: statements split on ";", anything starting with SELECT reads, DROP is dangerous. */
function makePort(sessions: DatabaseSessionInfo[] = [session()]) {
  let live = sessions;
  const port = {
    sessions: vi.fn(() => live),
    check: vi.fn((_engine: string, sql: string) => ({
      statements: sql.split(";").filter((s) => s.trim()).length,
      readOnly: /^\s*select\b/i.test(sql),
      dangerous: /^\s*drop\b/i.test(sql) ? ["drop"] : [],
    })),
    schema: vi.fn(async () => ({ schemas: ["public"] })),
    query: vi.fn(async () => [{ columns: ["n"], rows: [["1"], [null]], truncated: false, clipped: false, affected: null }]),
  } satisfies DatabasePort;
  return { port, close: () => (live = []) };
}

function makePorts(approve: ToolSurfacePorts["approve"] = async ({ args }) => ({ approve: true, scope: "mcp", via: "granted", args })) {
  return {
    api: { sessions: { list: () => [] } },
    approve: vi.fn(approve),
    audit: vi.fn(),
    owned: new Set<string>(),
  } as unknown as ToolSurfacePorts & { approve: ReturnType<typeof vi.fn>; audit: ReturnType<typeof vi.fn> };
}

function toolsFor(port: DatabasePort, ports = makePorts()) {
  const tools = buildDatabaseTools(ports, async () => port);
  const tool = (name: string) => tools.find((t) => t.name === name)!;
  return { ports, tool, tools };
}

describe("database tool definitions", () => {
  it("lists and describes without approval, queries with approval", () => {
    const { tool } = toolsFor(makePort().port);
    expect(tool("database_list_sessions").risk).toBe("auto");
    expect(tool("database_schema").risk).toBe("auto");
    expect(tool("database_query").risk).toBe("prompt");
  });

  it("descriptions do not claim an approval policy (MCP clients gate themselves)", () => {
    const { tools } = toolsFor(makePort().port);
    for (const t of tools) {
      expect(t.description.toLowerCase()).not.toMatch(/prompt|agent|workbench/);
    }
  });

  it("caps maxRows at 1000 in the schema", () => {
    const { tool } = toolsFor(makePort().port);
    const schema = tool("database_query").schema as z.ZodType;
    expect(schema.safeParse({ sessionId: "db-1", sql: "SELECT 1", maxRows: 1000 }).success).toBe(true);
    expect(schema.safeParse({ sessionId: "db-1", sql: "SELECT 1", maxRows: 1001 }).success).toBe(false);
    expect(schema.safeParse({ sessionId: "db-1", sql: "" }).success).toBe(false);
  });
});

describe("database_list_sessions", () => {
  it("returns the open connections from the port", async () => {
    const { port } = makePort([session(), session({ id: "db-2", readOnly: true })]);
    const result = await toolsFor(port).tool("database_list_sessions").execute({});
    expect(result).toEqual(port.sessions());
  });
});

describe("database_schema", () => {
  it("refuses an unknown session and lists the open ones", async () => {
    const { port } = makePort();
    const result = await toolsFor(port).tool("database_schema").execute({ sessionId: "nope" });
    expect(result).toMatchObject({ refused: true, sessions: [{ id: "db-1" }] });
    expect(port.schema).not.toHaveBeenCalled();
  });

  it("passes schema and table through", async () => {
    const { port } = makePort();
    await toolsFor(port).tool("database_schema").execute({ sessionId: "db-1", schema: "public", table: "orders" });
    expect(port.schema).toHaveBeenCalledWith("db-1", { schema: "public", table: "orders" });
  });

  it("turns a metadata failure into a refusal", async () => {
    const { port } = makePort();
    port.schema.mockRejectedValueOnce(new Error("permission denied"));
    const result = await toolsFor(port).tool("database_schema").execute({ sessionId: "db-1" });
    expect(result).toMatchObject({ refused: true, error: "permission denied" });
  });
});

describe("database_query", () => {
  it("runs one approved statement with the default row limit and audits it first", async () => {
    const { port } = makePort();
    const { tool, ports } = toolsFor(port);
    const order: string[] = [];
    ports.audit.mockImplementation(() => order.push("audit"));
    port.query.mockImplementationOnce(async () => {
      order.push("query");
      return [{ columns: ["n"], rows: [["1"]], truncated: true, clipped: false, affected: null }];
    });
    const result = await tool("database_query").execute({ sessionId: "db-1", sql: "SELECT n FROM t" });
    expect(port.query).toHaveBeenCalledWith("db-1", "SELECT n FROM t", DEFAULT_QUERY_ROWS);
    expect(order).toEqual(["audit", "query"]);
    expect(ports.audit).toHaveBeenCalledWith(
      "mcp",
      "agent.command_run",
      { tool: "database_query", approval: "granted", sessionType: "database", engine: "postgresql" },
      { sql: "SELECT n FROM t" },
    );
    expect(result).toEqual({
      sessionId: "db-1",
      results: [{ columns: ["n"], rows: [["1"]], truncated: true, clipped: false, affected: null, rowCount: 1 }],
    });
  });

  it("honors maxRows", async () => {
    const { port } = makePort();
    await toolsFor(port).tool("database_query").execute({ sessionId: "db-1", sql: "SELECT 1", maxRows: 25 });
    expect(port.query).toHaveBeenCalledWith("db-1", "SELECT 1", 25);
  });

  it("refuses several statements before asking for approval", async () => {
    const { port } = makePort();
    const { tool, ports } = toolsFor(port);
    const result = await tool("database_query").execute({ sessionId: "db-1", sql: "SELECT 1; SELECT 2" });
    expect(result).toMatchObject({ refused: true });
    expect(String((result as { error: string }).error)).toMatch(/exactly one statement/);
    expect(ports.approve).not.toHaveBeenCalled();
    expect(port.query).not.toHaveBeenCalled();
  });

  it("refuses writes on a read-only connection before asking for approval", async () => {
    const { port } = makePort([session({ readOnly: true })]);
    const { tool, ports } = toolsFor(port);
    const result = await tool("database_query").execute({ sessionId: "db-1", sql: "DELETE FROM orders" });
    expect(result).toMatchObject({ refused: true });
    expect(String((result as { error: string }).error)).toMatch(/read-only/);
    expect(ports.approve).not.toHaveBeenCalled();
    expect(ports.audit).not.toHaveBeenCalled();
  });

  it("refuses destructive statements even on a writable connection, without a card", async () => {
    const { port } = makePort();
    const { tool, ports } = toolsFor(port);
    const result = await tool("database_query").execute({ sessionId: "db-1", sql: "DROP TABLE orders" });
    expect(result).toMatchObject({ refused: true });
    expect(String((result as { error: string }).error)).toMatch(/destructive/);
    expect(ports.approve).not.toHaveBeenCalled();
    expect(port.query).not.toHaveBeenCalled();
  });

  it("only reads on a connection marked as production", async () => {
    const { port } = makePort([session({ environment: "production" })]);
    const { tool, ports } = toolsFor(port);
    const write = await tool("database_query").execute({ sessionId: "db-1", sql: "UPDATE orders SET paid = 1 WHERE id = 7" });
    expect(write).toMatchObject({ refused: true });
    expect(String((write as { error: string }).error)).toMatch(/production/);
    expect(ports.approve).not.toHaveBeenCalled();
    await tool("database_query").execute({ sessionId: "db-1", sql: "SELECT 1" });
    expect(port.query).toHaveBeenCalledTimes(1);
  });

  it("still reads on a read-only connection", async () => {
    const { port } = makePort([session({ readOnly: true })]);
    await toolsFor(port).tool("database_query").execute({ sessionId: "db-1", sql: "SELECT 1" });
    expect(port.query).toHaveBeenCalled();
  });

  it("refuses an unknown session without a card", async () => {
    const { port } = makePort();
    const { tool, ports } = toolsFor(port);
    const result = await tool("database_query").execute({ sessionId: "gone", sql: "SELECT 1" });
    expect(result).toMatchObject({ refused: true });
    expect(ports.approve).not.toHaveBeenCalled();
  });

  it("does nothing when the user rejects", async () => {
    const { port } = makePort();
    const ports = makePorts(async () => ({ approve: false, reason: "no" }));
    const result = await toolsFor(port, ports).tool("database_query").execute({ sessionId: "db-1", sql: "SELECT 1" });
    expect(result).toMatchObject({ refused: true, error: "rejected by user" });
    expect(port.query).not.toHaveBeenCalled();
    expect(ports.audit).not.toHaveBeenCalled();
  });

  it("re-checks the connection after approval", async () => {
    const { port, close } = makePort();
    const ports = makePorts(async ({ args }) => {
      close();
      return { approve: true, scope: "mcp", via: "prompted", args };
    });
    const result = await toolsFor(port, ports).tool("database_query").execute({ sessionId: "db-1", sql: "SELECT 1" });
    expect(result).toMatchObject({ refused: true });
    expect(port.query).not.toHaveBeenCalled();
    expect(ports.audit).not.toHaveBeenCalled();
  });

  it("re-validates SQL rewritten by the approval decision", async () => {
    const { port } = makePort([session({ readOnly: true })]);
    const ports = makePorts(async ({ args }) => ({ approve: true, scope: "mcp", via: "prompted", args: { ...args, sql: "DROP TABLE t" } }));
    const result = await toolsFor(port, ports).tool("database_query").execute({ sessionId: "db-1", sql: "SELECT 1" });
    expect(result).toMatchObject({ refused: true });
    expect(port.query).not.toHaveBeenCalled();
  });

  it("refuses approved arguments that break the schema (e.g. a rewritten maxRows)", async () => {
    const { port } = makePort();
    const ports = makePorts(async ({ args }) => ({ approve: true, scope: "mcp", via: "prompted", args: { ...args, maxRows: -5 } }));
    const result = await toolsFor(port, ports).tool("database_query").execute({ sessionId: "db-1", sql: "SELECT 1" });
    expect(result).toMatchObject({ refused: true });
    expect(port.query).not.toHaveBeenCalled();
  });

  it("reports a failing statement as a refusal with the server message", async () => {
    const { port } = makePort();
    port.query.mockRejectedValueOnce(new Error('relation "missing" does not exist'));
    const result = await toolsFor(port).tool("database_query").execute({ sessionId: "db-1", sql: "SELECT * FROM missing" });
    expect(result).toMatchObject({ refused: true, error: 'relation "missing" does not exist' });
  });
});
