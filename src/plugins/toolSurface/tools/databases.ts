import { z } from "zod";
import type { Tool } from "../types";
import type { ToolSurfacePorts } from "../coreTools";
import { refusal } from "../refusal";
import { DATABASE_QUERY_DEFAULT_ROWS, DATABASE_QUERY_MAX_ROWS } from "@/plugins/domains/databases";
import { makeGate, sessionAuditMeta, sessionGate } from "./helpers";

export const DATABASE_PERMISSIONS = ["database:read", "database:query", "sessions:read", "audit"] as const;

const NOT_A_DATABASE = () => refusal("not an open database tab; call database_list_sessions for the current ids");

const failure = (err: unknown) => refusal(err instanceof Error ? err.message : String(err));

export function buildDatabaseTools(ports: ToolSurfacePorts): Tool[] {
  const gate = makeGate(ports);
  const isDatabase = (sessionId: string) => ports.api.databases.list().some((d) => d.sessionId === sessionId);
  return [
    {
      name: "database_list_sessions",
      description:
        "List the database tabs open right now: each tab's `sessionId`, host name, engine, database, "
        + "environment (development, staging, production) and whether its connection is read-only. "
        + "Use a `sessionId` with database_schema and database_query.",
      risk: "auto",
      schema: z.object({}),
      execute: async () => ports.api.databases.list(),
    },
    {
      name: "database_schema",
      description:
        "Read the schema of an open database tab: its schemas, their tables and views, and each "
        + "column's type, nullability and primary key. `sessionId` is an id from database_list_sessions.",
      risk: "auto",
      schema: z.object({ sessionId: z.string() }),
      execute: async (raw) => {
        const sessionId = String(raw.sessionId);
        if (!isDatabase(sessionId)) return NOT_A_DATABASE();
        return ports.api.databases.schema(sessionId).catch(failure);
      },
    },
    {
      name: "database_query",
      description:
        "Run one SQL statement on an open database tab and return its columns and rows. It always "
        + "runs read-only, even on a connection that allows writes: a statement that would change "
        + "data is refused, and the statement runs in a transaction that is rolled back. Send a "
        + `single statement. \`limit\` caps the rows returned (default ${DATABASE_QUERY_DEFAULT_ROWS}, `
        + `at most ${DATABASE_QUERY_MAX_ROWS}); \`truncated\` says when more rows were left out. Prompts the user.`,
      risk: "prompt",
      schema: z.object({
        sessionId: z.string(),
        sql: z.string().trim().min(1),
        limit: z.number().int().min(1).max(DATABASE_QUERY_MAX_ROWS).optional(),
      }),
      execute: async (raw) => {
        const sg = await sessionGate(ports, gate, "database_query", raw, () => (isDatabase(String(raw.sessionId)) ? null : NOT_A_DATABASE()));
        if (!sg.ok) return sg.result;
        const sql = String(sg.g.args.sql);
        ports.audit(sg.g.scope, "agent.command_run", sessionAuditMeta(ports, sg, "database_query"), { command: sql });
        const limit = sg.g.args.limit === undefined ? undefined : Number(sg.g.args.limit);
        return ports.api.databases.query(sg.sessionId, sql, limit).catch(failure);
      },
    },
  ];
}
