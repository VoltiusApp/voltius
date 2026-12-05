import { Channel, invoke } from "@/lib/invoke";
import { prepareSshDial } from "@/services/sftpTarget";
import { withConnectPrompts } from "@/services/authPrompt";
import { reportWakeStep } from "@/services/wakeOnLan";
import type { ResolvedJumpHost } from "@/services/credentials";
import type { ProxySpec } from "@/services/proxy";
import type { KnockSpec } from "@/services/portKnock";
import { shownDatabases } from "@/lib/database/engines";
import type { Connection, DatabaseContainer, DatabaseEngine, DatabaseSettings, DatabaseTlsMode } from "@/types";

export type DbValue =
  | { t: "null" }
  | { t: "bool"; v: boolean }
  | { t: "int"; v: number }
  | { t: "float"; v: number }
  | { t: "text"; v: string }
  /** The first bytes of a longer text; `len` is the whole value's length in bytes. */
  | { t: "text_preview"; v: { len: number; text: string } }
  | { t: "bytes"; v: { len: number; hex: string } };

export interface DbColumn { name: string; type_name: string }
export interface DbExecSummary { rows_affected: number | null; truncated: boolean; elapsed_ms: number }

export type DbEvent =
  | { kind: "begin_result"; columns: DbColumn[] }
  | { kind: "rows"; rows: DbValue[][] }
  | { kind: "done"; summary: DbExecSummary };

export interface DbColumnNode {
  name: string;
  type_name: string;
  nullable: boolean;
  primary_key: boolean;
  /** Computed, identity or row-version: the database writes it. */
  generated: boolean;
  /** A conflict check can match its value as text. */
  comparable: boolean;
}
/** `rows`: the catalog's row estimate, null when there is none. */
export interface DbTableNode { name: string; kind: "table" | "view"; columns: DbColumnNode[]; rows: number | null }
export interface DbRoutineNode { name: string; kind: "function" | "procedure"; arguments: string | null; returns: string | null }
export interface DbTriggerNode { name: string; table: string; timing: string }
export interface DbSequenceNode { name: string; type_name: string | null }
export interface DbSchemaNode {
  name: string;
  tables: DbTableNode[];
  routines: DbRoutineNode[];
  triggers: DbTriggerNode[];
  sequences: DbSequenceNode[];
}
export interface DbSchemaTree { schemas: DbSchemaNode[] }

export interface DbOpenOptions {
  engine: DatabaseEngine;
  host: string;
  port: number;
  database?: string;
  username: string;
  password?: string;
  tlsMode?: DatabaseTlsMode;
  caPem?: string;
  readOnly?: boolean;
  sqlitePath?: string;
  container?: DatabaseContainer;
  databases?: string[] | null;
}

export interface DbRoute {
  jumpHosts?: ResolvedJumpHost[];
  proxy?: ProxySpec | null;
  knock?: KnockSpec | null;
}

export function dbOpen(sessionId: string, options: DbOpenOptions, route: DbRoute = {}): Promise<void> {
  return invoke("db_open", {
    sessionId,
    options,
    jumpHosts: route.jumpHosts?.length ? route.jumpHosts : null,
    proxy: route.proxy ?? null,
    knock: route.knock ?? null,
  });
}

// JSON has no NaN or Infinity, so the backend sends those floats as their names.
function decodeFloats(event: DbEvent): DbEvent {
  if (event.kind === "rows") for (const row of event.rows) for (const v of row) if (v.t === "float") v.v = Number(v.v);
  return event;
}

/** `failed`: a statement aborted the transaction; it can only roll back. */
export interface DbTxState { open: boolean; statements: number; failed: boolean }

/** `readOnly` runs the statement as on a read-only connection whatever the connection's setting; `manual` begins a transaction when none is open;
 *  `generated` runs it like the app's own reads: it neither opens nor counts in a transaction. */
export function dbExecute(
  sessionId: string, database: string | null, sql: string, rowLimit: number, onEvent: (event: DbEvent) => void, readOnly = false,
  manual?: boolean, generated = false,
): Promise<DbTxState> {
  return invoke("db_execute", {
    sessionId, database, sql, rowLimit, readOnly, manual, generated, onEvent: new Channel<DbEvent>((e) => onEvent(decodeFloats(e))),
  });
}

export function dbEndTransaction(sessionId: string, database: string | null, commit: boolean): Promise<DbTxState> {
  return invoke("db_end_transaction", { sessionId, database, commit });
}

/** A cached state: never waits behind a running statement or opens a connection. */
export function dbTransactionState(sessionId: string, database: string | null): Promise<DbTxState> {
  return invoke("db_transaction_state", { sessionId, database });
}

export type DbTableExportFormat = "csv" | "ndjson" | "sql";
export interface DbTableName { schema: string; table: string; qualify: boolean }

/** Streams the whole table to `path` in the backend; resolves to the row count. */
export function dbExportTable(
  sessionId: string, database: string | null, table: DbTableName, format: DbTableExportFormat, path: string,
  onProgress: (rows: number) => void,
): Promise<number> {
  return invoke("db_export_table", { sessionId, database, table, format, path, onProgress: new Channel<number>(onProgress) });
}

export type DbCsvDelimiter = "auto" | "comma" | "semicolon" | "tab" | "pipe";
export type DbCsvNull = "empty" | "backslash_n" | "null_word" | "none";
export interface DbCsvFormat { delimiter: DbCsvDelimiter; header: boolean; null: DbCsvNull }
export interface DbCsvPreview {
  columns: string[];
  rows: (string | null)[][];
  delimiter: DbCsvDelimiter;
  encoding: string;
  size: number;
}
export interface DbImportColumn { source: number; target: string }
export interface DbImportRequest { table: DbTableName; columns: DbImportColumn[]; replace: boolean }
export interface DbImportProgress { rows: number; bytes: number; size: number }
export interface DbImportSummary { rows: number; replaced: number | null; elapsedMs: number }

export function dbImportInspect(path: string, format: DbCsvFormat): Promise<DbCsvPreview> {
  return invoke("db_import_inspect", { path, format });
}

export function dbImportTable(args: {
  sessionId: string; database: string | null; request: DbImportRequest; path: string; format: DbCsvFormat;
  runId: string; onProgress: (progress: DbImportProgress) => void;
}): Promise<DbImportSummary> {
  const { onProgress, ...rest } = args;
  return invoke("db_import_table", { ...rest, onProgress: new Channel<DbImportProgress>(onProgress) });
}

/** Stops an import, dump or restore by its run id; a late cancel of the session would fail a committed write. */
export function dbToolCancel(runId: string): Promise<void> {
  return invoke("db_tool_cancel", { runId });
}

export interface DbDumpObject { table: DbTableName; view: boolean }
export interface DbDumpRequest { objects: DbDumpObject[]; structure: boolean; data: boolean; dropExisting: boolean }
export interface DbDumpProgress { objectsDone: number; objects: number; rows: number; current: string | null }
export interface DbDumpSummary { objects: number; rows: number; bytes: number; elapsedMs: number }

export function dbDump(args: {
  sessionId: string; database: string | null; request: DbDumpRequest; path: string; runId: string;
  onProgress: (progress: DbDumpProgress) => void;
}): Promise<DbDumpSummary> {
  const { onProgress, ...rest } = args;
  return invoke("db_dump", { ...rest, onProgress: new Channel<DbDumpProgress>(onProgress) });
}

export interface DbRestoreOptions { transaction: boolean; stopOnError: boolean }
export interface DbRestorePreview {
  statements: number;
  first: string[];
  managesTransactions: number | null;
  usesDatabase: number | null;
  drops: number;
  /** From a Voltius dump's header. */
  dumpEngine: DatabaseEngine | null;
  dumpDatabase: string | null;
  encoding: string;
  size: number;
}
export interface DbRestoreProgress { done: number; total: number; errors: number; bytes: number; size: number }
export interface DbRestoreError { statement: number; firstLine: string; message: string }
export interface DbRestoreSummary { done: number; failed: number; errors: DbRestoreError[]; elapsedMs: number }

export function dbRestoreInspect(sessionId: string, path: string): Promise<DbRestorePreview> {
  return invoke("db_restore_inspect", { sessionId, path });
}

export function dbRestore(args: {
  sessionId: string; database: string | null; path: string; options: DbRestoreOptions; runId: string;
  onProgress: (progress: DbRestoreProgress) => void;
}): Promise<DbRestoreSummary> {
  const { onProgress, ...rest } = args;
  return invoke("db_restore", { ...rest, onProgress: new Channel<DbRestoreProgress>(onProgress) });
}

export function dbSchema(sessionId: string, database: string | null): Promise<DbSchemaTree> {
  return invoke("db_schema", { sessionId, database });
}

/** The schema tree with each table's and view's `columns` left empty. */
export function dbObjectNames(sessionId: string, database: string | null): Promise<DbSchemaTree> {
  return invoke("db_object_names", { sessionId, database });
}

/** `complete` false: the login may not list the server's databases, and `names` holds only the default.
 *  `cancelCloses`: cancelling a query closes its connection, rolling back its transaction. */
export interface DbDatabases { default: string | null; names: string[]; complete: boolean; cancelCloses?: boolean }

export function dbDatabases(sessionId: string): Promise<DbDatabases> {
  return invoke("db_databases", { sessionId });
}

/** Statement ranges as JS string offsets, comments and separators excluded. */
export function dbSplit(engine: DatabaseEngine, sql: string): Promise<[number, number][]> {
  return invoke("db_split", { engine, sql });
}

export type DbValueKind = "int" | "float" | "text";
export interface DbEditSource { schema: string | null; table: string }
export interface DbEditTarget { schema: string; table: string; primaryKey: string[] }
/** Column name to its value as text, `null` for NULL. */
export type DbRowValues = Record<string, string | null>;
export interface DbRowChange {
  kind: "insert" | "update" | "delete";
  key: DbRowValues;
  values: DbRowValues;
  original: DbRowValues;
  /** The loaded values' kinds, kept by an untyped SQLite column. */
  kinds?: Record<string, DbValueKind>;
}

export interface DbColumnDetail {
  name: string;
  type_name: string;
  nullable: boolean;
  default: string | null;
  primary_key: boolean;
  /** Identity, auto-increment or computed clause, as the engine spells it. */
  extra: string | null;
  comment: string | null;
}
export interface DbIndexDetail {
  name: string;
  columns: string[];
  unique: boolean;
  primary: boolean;
  method: string | null;
  definition: string | null;
  included: string[];
  filter: string | null;
}
export type DbConstraintKind = "primary_key" | "unique" | "foreign_key" | "check" | "exclusion";
export interface DbConstraintDetail {
  name: string | null;
  kind: DbConstraintKind;
  columns: string[];
  definition: string;
  references: { schema: string; table: string; columns: string[] } | null;
}
export interface DbTableDetails {
  columns: DbColumnDetail[];
  indexes: DbIndexDetail[];
  constraints: DbConstraintDetail[];
  comment: string | null;
  ddl: string;
}

export function dbDescribeTable(
  sessionId: string, database: string | null, table: { schema: string; table: string },
): Promise<DbTableDetails> {
  return invoke("db_describe_table", { sessionId, database, table });
}

export interface DbObjectRef {
  schema: string;
  name: string;
  kind: "function" | "procedure" | "trigger" | "sequence";
  arguments: string | null;
  table: string | null;
}

export function dbObjectDefinition(sessionId: string, database: string | null, object: DbObjectRef): Promise<string> {
  return invoke("db_object_definition", { sessionId, database, object });
}

/** The single table a plain `SELECT` reads, its schema as the session resolves it (null when it can't), or null. */
export function dbEditSource(sessionId: string, database: string | null, sql: string): Promise<DbEditSource | null> {
  return invoke("db_edit_source", { sessionId, database, sql });
}

/** Runs every change in one transaction; `manual` leaves it open for a commit or rollback. */
export function dbApplyChanges(
  sessionId: string, database: string | null, target: DbEditTarget, changes: DbRowChange[], manual: boolean,
): Promise<DbTxState> {
  return invoke("db_apply_changes", { sessionId, database, target, changes, manual });
}

export function dbPreviewChanges(
  sessionId: string, database: string | null, target: DbEditTarget, changes: DbRowChange[],
): Promise<string[]> {
  return invoke("db_preview_changes", { sessionId, database, target, changes });
}

export interface DbSort { column: string; descending: boolean }
export type DbFilterOp =
  | "eq" | "ne" | "lt" | "le" | "gt" | "ge" | "between" | "in" | "notIn"
  | "contains" | "notContains" | "startsWith" | "endsWith" | "isNull" | "isNotNull";
export type DbCondition =
  | { kind: "column"; id: string; column: string; op: DbFilterOp; values: string[] }
  | { kind: "search"; id: string; text: string };
export interface DbRowFilter { conditions: DbCondition[]; whereText: string }
export interface DbRowsRequest {
  table: DbTableName;
  primaryKey: string[];
  sort: DbSort | null;
  /** The last loaded row's key, as the previous chunk's `after` gave it; null pages by `offset`. */
  after: (string | null)[] | null;
  offset: number;
  limit: number;
  filter: DbRowFilter;
}
export interface DbRowsChunk { columns: DbColumn[]; rows: DbValue[][]; more: boolean; after: (string | null)[] | null }

export async function dbTableRows(sessionId: string, database: string | null, request: DbRowsRequest): Promise<DbRowsChunk> {
  const chunk = await invoke<DbRowsChunk>("db_table_rows", { sessionId, database, request });
  decodeFloats({ kind: "rows", rows: chunk.rows });
  return chunk;
}

/** `exact` false: the catalog's estimate, null when there is none. */
export function dbTableCount(
  sessionId: string, database: string | null, table: DbTableName, filter: DbRowFilter, exact: boolean,
): Promise<number | null> {
  return invoke("db_table_count", { sessionId, database, table, filter, exact });
}

export function dbTableQueryText(sessionId: string, database: string | null, request: DbRowsRequest): Promise<string> {
  return invoke("db_table_query_text", { sessionId, database, request });
}

/** Whole values of `column` for each key; null where no row matches any more. */
export function dbTableValues(
  sessionId: string, database: string | null, target: DbEditTarget, column: string, keys: DbRowValues[],
): Promise<(DbValue | null)[]> {
  return invoke("db_table_values", { sessionId, database, target, column, keys });
}

export function dbCancel(sessionId: string, database: string | null): Promise<void> {
  return invoke("db_cancel", { sessionId, database });
}

export function dbClose(sessionId: string): Promise<void> {
  return invoke("db_close", { sessionId });
}

async function dialPlan(
  conn: Connection,
  settings: DatabaseSettings,
  sessionId: string,
  password?: string,
): Promise<{ username: string; password?: string; route: DbRoute }> {
  if (settings.engine === "sqlite") return { username: "", route: {} };
  const [creds, jumpHosts, { proxy, knock }] = await prepareSshDial(conn, reportWakeStep(`ssh-step-${sessionId}`, conn.host));
  return { username: creds.username, password: password ?? creds.password, route: { jumpHosts, proxy, knock } };
}

/** `password`: one typed but not saved yet, as the host editor's Test sends.
 *  `interactive`: the caller shows `sessionId`'s connection overlay (steps and jump hosts' questions). */
export async function openDatabase(
  conn: Connection,
  { sessionId = crypto.randomUUID(), password, interactive = false }: { sessionId?: string; password?: string; interactive?: boolean } = {},
): Promise<string> {
  const settings = conn.database;
  if (!settings) throw new Error("This host has no database settings");
  const plan = await dialPlan(conn, settings, sessionId, password);
  await withConnectPrompts("ssh-auth-prompt", sessionId, conn, interactive, () => dbOpen(sessionId, {
    engine: settings.engine,
    host: conn.host,
    port: conn.port,
    database: settings.database,
    username: plan.username,
    password: plan.password,
    tlsMode: settings.tls_mode,
    caPem: settings.ca_pem,
    readOnly: settings.read_only,
    sqlitePath: settings.sqlite_path,
    container: settings.container,
    databases: shownDatabases(settings),
  }, plan.route));
  return sessionId;
}
