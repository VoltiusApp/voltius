import type { Connection, DatabaseSettings, TerminalSession } from "@/types";
import type { DbColumn, DbEvent, DbExecSummary, DbSchemaTree, dbExecute, dbSplit } from "@/services/database";
import { jsonValue } from "@/lib/database/export";

export const DATABASE_QUERY_MAX_ROWS = 1000;
export const DATABASE_QUERY_DEFAULT_ROWS = 100;

export interface DatabasePorts {
  sessions(): TerminalSession[];
  connection(id: string): Connection | undefined;
  schema(sessionId: string): Promise<DbSchemaTree>;
  split: typeof dbSplit;
  execute: typeof dbExecute;
}

export interface PluginDatabaseSession {
  sessionId: string;
  connectionId: string | undefined;
  hostName: string;
  engine: DatabaseSettings["engine"];
  database: string | null;
  environment: DatabaseSettings["environment"] | null;
  readOnly: boolean;
  status: TerminalSession["status"];
}

export interface PluginDatabaseQueryResult {
  columns: DbColumn[];
  rows: unknown[][];
  truncated: boolean;
  elapsedMs: number | null;
}

export function createDatabasesAPI(ports: DatabasePorts) {
  const describe = (s: TerminalSession) => {
    const conn = s.connectionId ? ports.connection(s.connectionId) : undefined;
    const settings = conn?.database;
    if (s.type !== "database" || !settings) return null;
    const view: PluginDatabaseSession = {
      sessionId: s.id,
      connectionId: s.connectionId,
      hostName: s.connectionName,
      engine: settings.engine,
      database: (settings.engine === "sqlite" ? settings.sqlite_path : settings.database) ?? null,
      environment: settings.environment ?? null,
      readOnly: !!settings.read_only,
      status: s.status,
    };
    return view;
  };

  const connected = (sessionId: string): PluginDatabaseSession => {
    const session = ports.sessions().find((s) => s.id === sessionId);
    const view = session && describe(session);
    if (!view) throw new Error("no open database tab with this sessionId; call database_list_sessions");
    if (view.status !== "connected") throw new Error(`the database tab is ${view.status}, not connected`);
    return view;
  };

  return {
    list(): PluginDatabaseSession[] {
      return ports.sessions().flatMap((s) => describe(s) ?? []);
    },

    async schema(sessionId: string): Promise<DbSchemaTree> {
      connected(sessionId);
      return ports.schema(sessionId);
    },

    /** One statement, always on the read-only path whatever the connection allows. */
    async query(sessionId: string, sql: string, rowLimit = DATABASE_QUERY_DEFAULT_ROWS): Promise<PluginDatabaseQueryResult> {
      const { engine } = connected(sessionId);
      const statements = await ports.split(engine, sql);
      if (statements.length !== 1) {
        throw new Error(statements.length ? "send one SQL statement per call" : "no SQL statement given");
      }
      const limit = Math.min(Math.max(1, Math.floor(rowLimit)), DATABASE_QUERY_MAX_ROWS);
      let columns: DbColumn[] = [];
      const rows: unknown[][] = [];
      let summary: DbExecSummary | null = null;
      const onEvent = (event: DbEvent) => {
        if (event.kind === "begin_result") columns = event.columns;
        else if (event.kind === "rows") rows.push(...event.rows.map((r) => r.map(jsonValue)));
        else summary = event.summary;
      };
      await ports.execute(sessionId, sql, limit, onEvent, true);
      const done = summary as DbExecSummary | null;
      return { columns, rows, truncated: done?.truncated ?? false, elapsedMs: done?.elapsed_ms ?? null };
    },
  };
}

export type DatabasesAPI = ReturnType<typeof createDatabasesAPI>;
