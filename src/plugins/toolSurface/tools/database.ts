import { z } from "zod";
import type { Tool } from "../types";
import type { ToolSurfacePorts } from "../coreTools";
import { refusal } from "../refusal";
import { makeGate } from "./helpers";

/**
 * Database verbs reach the open database connections through a DatabasePort,
 * not through PluginAPI, so they need no host permission.
 */
export const DATABASE_PERMISSIONS = [] as const;

export const DEFAULT_QUERY_ROWS = 200;
export const MAX_QUERY_ROWS = 1000;
/** Upper bound for the SQL text of one call. */
export const MAX_SQL_LENGTH = 100_000;

export interface DatabaseSessionInfo {
  id: string;
  name: string;
  engine: string;
  database: string;
  serverVersion: string;
  readOnly: boolean;
  /** "", "production", "staging", "development" or "test". */
  environment: string;
  transaction: { mode: "auto" | "manual"; open: boolean };
}

export interface DatabaseQueryResult {
  columns: string[];
  /** Cell values as text; SQL NULL stays null. */
  rows: (string | null)[][];
  /** The server had more rows than `maxRows`. */
  truncated: boolean;
  /** Long cell texts or trailing rows were cut to keep the response small. */
  clipped: boolean;
  affected: number | null;
}

export interface SqlCheck {
  /** Non-empty statements in the text. */
  statements: number;
  readOnly: boolean;
  /** Reasons the UI would ask twice for (drop, truncate, alter, UPDATE/DELETE without WHERE). */
  dangerous: string[];
}

/** What the database verbs need from the app. Tests pass a fake. */
export interface DatabasePort {
  sessions(): DatabaseSessionInfo[];
  /** Splits and classifies SQL with the rules of the session's engine. */
  check(engine: string, sql: string): SqlCheck;
  schema(sessionId: string, options: { schema?: string; table?: string }): Promise<unknown>;
  /** Runs one statement through the session queue with the read-only/transaction guard. */
  query(sessionId: string, sql: string, maxRows: number): Promise<DatabaseQueryResult[]>;
}

const querySchema = z.object({
  sessionId: z.string(),
  sql: z.string().min(1).max(MAX_SQL_LENGTH),
  maxRows: z.number().int().positive().max(MAX_QUERY_ROWS).optional(),
});

const workbenchPort = (): Promise<DatabasePort> =>
  import("@/components/database/workbench/tools/mcpDatabasePort").then((m) => m.workbenchDatabasePort);

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

function noSuchSession(port: DatabasePort) {
  return refusal("no such open database connection; use an id from database_list_sessions", {
    sessions: port.sessions().map((s) => ({ id: s.id, name: s.name, engine: s.engine, database: s.database })),
  });
}

/** Refusal for SQL this session must not run, or null when it may run. */
function sqlRefusal(port: DatabasePort, session: DatabaseSessionInfo, sql: string): unknown {
  let check: SqlCheck;
  try {
    check = port.check(session.engine, sql);
  } catch (err) {
    return refusal(errorText(err));
  }
  if (check.statements !== 1)
    return refusal(
      `database_query runs exactly one statement; this text contains ${check.statements}. Send each statement in its own call.`,
    );
  if (session.readOnly && !check.readOnly)
    return refusal("this database connection is read-only; only reading statements can run on it");
  // One approval card must not cover what the workbench itself double-checks.
  if (check.dangerous.length)
    return refusal(
      `this statement is destructive (${check.dangerous.join(", ")}); ask the user to run it in the Voltius query tab, which confirms it explicitly`,
    );
  if (session.environment === "production" && !check.readOnly)
    return refusal(
      "this connection is marked as production; agents may only run reading statements on it. Ask the user to run the change in the Voltius query tab",
    );
  return null;
}

export function buildDatabaseTools(
  ports: ToolSurfacePorts,
  loadPort: () => Promise<DatabasePort> = workbenchPort,
): Tool[] {
  const gate = makeGate(ports);
  const find = (port: DatabasePort, id: string) => port.sessions().find((s) => s.id === id);

  return [
    {
      name: "database_list_sessions",
      description:
        "List the database connections that are open in Voltius right now (PostgreSQL, SQL Server, "
        + "MySQL, MariaDB, SQLite), including engine, database, read-only flag, environment and "
        + "transaction state. Use an entry's `id` as `sessionId` for database_schema and "
        + "database_query. Connections are opened by the user; there is no verb to open one.",
      risk: "auto",
      schema: z.object({}),
      execute: async () => (await loadPort()).sessions(),
    },
    {
      name: "database_schema",
      description:
        "Describe the structure of an open database connection. Without `table`: the schemas, and "
        + "the tables and views of `schema` (the default schema when omitted) with their column "
        + "names. With `table`: that table's columns (type, nullability, default, key), primary "
        + "key, indexes and foreign keys.",
      risk: "auto",
      schema: z.object({
        sessionId: z.string(),
        schema: z.string().max(512).optional(),
        table: z.string().max(512).optional(),
      }),
      execute: async (raw) => {
        const port = await loadPort();
        const sessionId = String(raw.sessionId);
        if (!find(port, sessionId)) return noSuchSession(port);
        try {
          return await port.schema(sessionId, {
            schema: raw.schema as string | undefined,
            table: raw.table as string | undefined,
          });
        } catch (err) {
          return refusal(errorText(err));
        }
      },
    },
    {
      name: "database_query",
      description:
        "Run exactly ONE SQL statement on an open database connection (`sessionId` from "
        + "database_list_sessions) and return its result sets with every value as text (SQL NULL "
        + "as null). At most `maxRows` rows per result are returned (default 200, max 1000); "
        + "`truncated` is true when the server had more; `clipped` when long values or rows were cut "
        + "to keep the response small. Read-only connections refuse writing "
        + "statements. The statement runs in the connection's transaction mode: with manual "
        + "commit, writes stay uncommitted until the user commits.",
      risk: "prompt",
      schema: querySchema,
      execute: async (raw) => {
        const port = await loadPort();
        // Checked before the gate: a call that is doomed (unknown connection,
        // several statements, a write on a read-only connection) never raises
        // an approval card.
        const before = find(port, String(raw.sessionId));
        if (!before) return noSuchSession(port);
        const early = sqlRefusal(port, before, String(raw.sql));
        if (early) return early;

        const g = await gate("database_query", raw);
        if (!g.ok) return g.result;
        // Again after the gate: approval can take a while, the user may have
        // closed the connection, and a decision may rewrite the arguments.
        const approved = querySchema.safeParse(g.args);
        if (!approved.success) return refusal("the approved arguments are invalid: " + approved.error.message);
        const { sessionId, sql } = approved.data;
        const session = find(port, sessionId);
        if (!session) return noSuchSession(port);
        const late = sqlRefusal(port, session, sql);
        if (late) return late;
        const maxRows = approved.data.maxRows ?? DEFAULT_QUERY_ROWS;

        // Recorded BEFORE dispatch, like run_command: the statement reaches the
        // server whether or not the result comes back. The SQL text stays in
        // localMetadata — it can carry literals (passwords in CREATE USER) that
        // must not reach the team wire.
        ports.audit(
          g.scope,
          "agent.command_run",
          { tool: "database_query", approval: g.via, sessionType: "database", engine: session.engine },
          { sql },
        );
        try {
          const results = await port.query(sessionId, sql, maxRows);
          return {
            sessionId,
            results: results.map((r) => ({ ...r, rowCount: r.rows.length })),
          };
        } catch (err) {
          return refusal(errorText(err));
        }
      },
    },
  ];
}
