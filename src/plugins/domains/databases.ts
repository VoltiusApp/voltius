import type { Connection, DatabaseSettings, TerminalSession } from "@/types";
import type { DbColumn, DbDatabases, DbSchemaTree, dbSplit } from "@/services/database";
import type { DbResult } from "@/stores/databaseStore";
import { formatResults, hasBytePreviews, insertTarget, jsonValue, type ResultExportFormat } from "@/lib/database/export";
import { tableSelectSql, type TableRef } from "@/lib/database/sql";
import type { DraftMode } from "@/lib/database/draft";
import type { RequestedChange, StagedSummary } from "@/lib/database/editing";
import { resultOutcome, withHistory, type DbHistoryInput } from "@/lib/database/history";

export const DATABASE_QUERY_MAX_ROWS = 1000;
export const DATABASE_QUERY_DEFAULT_ROWS = 100;
export const DATABASE_EXPORT_MAX_ROWS = 10_000;
export const DATABASE_CONNECT_WAIT_MS = 120_000;

export interface DatabasePorts {
  sessions(): TerminalSession[];
  subscribe(listener: () => void): () => void;
  connection(id: string): Connection | undefined;
  schema(sessionId: string, database: string | null): Promise<DbSchemaTree>;
  databases(sessionId: string): Promise<DbDatabases>;
  split: typeof dbSplit;
  /** Runs read-only as the agent's run in the tab, so the tab shows it busy and the user can cancel it. */
  run(sessionId: string, engine: DatabaseSettings["engine"], sql: string, rowLimit: number, database: string | null): Promise<DbResult>;
  /** Cancels only the agent's own run. */
  cancel(sessionId: string): Promise<boolean>;
  draft(sessionId: string, engine: DatabaseSettings["engine"], sql: string, mode: DraftMode, options: PluginDatabaseDraftOptions): Promise<PluginDatabaseDraft>;
  stage(sessionId: string, changes: readonly RequestedChange[], readOnly: boolean): Promise<StagedSummary>;
  focus(sessionId: string): void;
  tabs(sessionId: string): Promise<PluginDatabaseTab[]>;
  record(entry: DbHistoryInput): void;
}

/** A query tab inside a database tab. */
export interface PluginDatabaseTab {
  id: string;
  name: string;
  active: boolean;
  running: boolean;
  hasStagedEdits: boolean;
  /** Set on a tool's tab (e.g. "import"), which holds no SQL and takes no draft or query. */
  tool?: string;
}

export interface PluginDatabaseDraftOptions {
  /** Draft into a new query tab instead of the active one. */
  newTab?: boolean;
  tabName?: string;
  /** Always a new query tab on this database; omitted, the host's own database. */
  database?: string;
}

export interface PluginDatabaseDraft {
  tabId: string;
  tabName: string;
  /** False when the tab's editor was not showing: the text goes in when it next opens. */
  placed: boolean;
}

export interface PluginDatabaseSummary {
  engine: DatabaseSettings["engine"];
  database: string | null;
  environment: DatabaseSettings["environment"] | null;
  readOnly: boolean;
}

export interface PluginDatabaseSession extends PluginDatabaseSummary {
  sessionId: string;
  connectionId: string | undefined;
  hostName: string;
  status: TerminalSession["status"];
}

export interface PluginDatabaseQueryResult {
  columns: DbColumn[];
  rows: unknown[][];
  truncated: boolean;
  elapsedMs: number | null;
}

export type PluginDatabaseExportSource =
  | { table: { schema: string; name: string; limit?: number } }
  | { sql: string };

export interface PluginDatabaseExport {
  format: ResultExportFormat;
  rows: number;
  truncated: boolean;
  /** Binary values arrive as a preview of their first bytes, not whole. */
  binaryPreviews: boolean;
  content: string;
}

export const databaseSummary = (settings: DatabaseSettings): PluginDatabaseSummary => ({
  engine: settings.engine,
  database: (settings.engine === "sqlite" ? settings.sqlite_path : settings.database) ?? null,
  environment: settings.environment ?? null,
  readOnly: !!settings.read_only,
});

const clampRows = (rows: number, max: number) => Math.min(Math.max(1, Math.floor(rows)), max);

export function createDatabasesAPI(ports: DatabasePorts) {
  const describe = (s: TerminalSession): PluginDatabaseSession | null => {
    const conn = s.connectionId ? ports.connection(s.connectionId) : undefined;
    const settings = conn?.database;
    if (s.type !== "database" || !settings) return null;
    return { sessionId: s.id, connectionId: s.connectionId, hostName: s.connectionName, ...databaseSummary(settings), status: s.status };
  };

  const find = (sessionId: string) => ports.sessions().find((s) => s.id === sessionId);

  const open = (sessionId: string): PluginDatabaseSession => {
    const session = find(sessionId);
    const view = session && describe(session);
    if (!view) throw new Error("no open database tab with this sessionId; call database_list_sessions");
    return view;
  };

  const connected = (sessionId: string): PluginDatabaseSession => {
    const view = open(sessionId);
    if (view.status !== "connected") throw new Error(`the database tab is ${view.status}, not connected`);
    return view;
  };

  /** One statement, always on the read-only path whatever the connection allows. */
  const readOnly = async (sessionId: string, sql: string, limit: number, database: string | null, logged = false) => {
    const { engine, connectionId } = connected(sessionId);
    const statements = await ports.split(engine, sql);
    if (statements.length !== 1) {
      throw new Error(statements.length ? "send one SQL statement per call" : "no SQL statement given");
    }
    const run = () => ports.run(sessionId, engine, sql, limit, database);
    const { columns, rows, summary } = await (logged && connectionId
      ? withHistory(ports.record, { hostId: connectionId, sql, agent: true }, run, resultOutcome)
      : run());
    return { engine, columns: columns ?? [], rows, truncated: summary?.truncated ?? false, elapsedMs: summary?.elapsed_ms ?? null };
  };

  return {
    list(): PluginDatabaseSession[] {
      return ports.sessions().flatMap((s) => describe(s) ?? []);
    },

    async schema(sessionId: string, database?: string): Promise<DbSchemaTree> {
      connected(sessionId);
      return ports.schema(sessionId, database ?? null);
    },

    async databases(sessionId: string): Promise<DbDatabases> {
      connected(sessionId);
      return ports.databases(sessionId);
    },

    async tabs(sessionId: string): Promise<PluginDatabaseTab[]> {
      open(sessionId);
      return ports.tabs(sessionId);
    },

    /** Recorded in the host's query history as the agent's. */
    async query(sessionId: string, sql: string, rowLimit = DATABASE_QUERY_DEFAULT_ROWS, database?: string): Promise<PluginDatabaseQueryResult> {
      const { columns, rows, truncated, elapsedMs } = await readOnly(sessionId, sql, clampRows(rowLimit, DATABASE_QUERY_MAX_ROWS), database ?? null, true);
      return { columns, rows: rows.map((r) => r.map(jsonValue)), truncated, elapsedMs };
    },

    async export(sessionId: string, source: PluginDatabaseExportSource, format: ResultExportFormat, database?: string): Promise<PluginDatabaseExport> {
      const { engine } = connected(sessionId);
      let ref: TableRef | null = null;
      let limit = DATABASE_EXPORT_MAX_ROWS;
      let sql: string;
      if ("table" in source) {
        ref = { schema: source.table.schema, table: source.table.name };
        limit = clampRows(source.table.limit ?? limit, DATABASE_EXPORT_MAX_ROWS);
        sql = tableSelectSql(engine, ref, limit + 1);
      } else {
        sql = source.sql;
      }
      const { columns, rows, truncated } = await readOnly(sessionId, sql, limit, database ?? null);
      if (columns.length === 0) throw new Error("the statement returned no result set to export");
      const table = insertTarget(engine, ref);
      const content = formatResults(format, { engine, table, columns, rows });
      return { format, rows: rows.length, truncated, binaryPreviews: hasBytePreviews(rows), content };
    },

    /** Resolves once the tab leaves "connecting" (or after `timeoutMs`, still connecting); rejects on a failed connect. */
    async whenConnected(sessionId: string, timeoutMs = DATABASE_CONNECT_WAIT_MS): Promise<PluginDatabaseSession> {
      const pending = () => find(sessionId)?.status === "connecting";
      if (pending()) {
        await new Promise<void>((settle) => {
          const finish = () => {
            clearTimeout(timer);
            unsubscribe();
            settle();
          };
          const timer = setTimeout(finish, timeoutMs);
          const unsubscribe = ports.subscribe(() => {
            if (!pending()) finish();
          });
        });
      }
      const session = find(sessionId);
      if (session?.status === "error" || session?.status === "disconnected") {
        throw new Error(session.errorMessage ?? `the database tab is ${session.status}`);
      }
      return open(sessionId);
    },

    async cancel(sessionId: string): Promise<boolean> {
      open(sessionId);
      return ports.cancel(sessionId);
    },

    /** Puts SQL in the tab's editor without running it, and brings the tab to the front. */
    async draft(sessionId: string, sql: string, mode: DraftMode = "replace", options: PluginDatabaseDraftOptions = {}): Promise<PluginDatabaseDraft> {
      const { engine } = open(sessionId);
      ports.focus(sessionId);
      return ports.draft(sessionId, engine, sql, mode, options);
    },

    /** Stages row changes in the tab's grid for the user to review and apply; writes nothing. */
    async stageChanges(sessionId: string, changes: readonly RequestedChange[]): Promise<StagedSummary> {
      const { readOnly } = connected(sessionId);
      const staged = await ports.stage(sessionId, changes, readOnly);
      ports.focus(sessionId);
      return staged;
    },
  };
}

export type DatabasesAPI = ReturnType<typeof createDatabasesAPI>;
