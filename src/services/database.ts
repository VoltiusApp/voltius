import { Channel, invoke } from "@/lib/invoke";
import { prepareSshDial } from "@/services/sftpTarget";
import { withConnectPrompts } from "@/services/authPrompt";
import { reportWakeStep } from "@/services/wakeOnLan";
import { getSecret } from "@/services/vault";
import { CONNECTION_SECRET_KEYS } from "@/services/teamVaultSecretKeys";
import { DATABASE_ENGINE } from "@/lib/database/engines";
import type { BackendResultFormat } from "@/lib/database/export";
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
  clientCertPem?: string;
  clientKeyPem?: string;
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
 *  `generated` runs it like the app's own reads: it neither opens nor counts in a transaction; `explain` streams one statement's plan instead. */
export function dbExecute(
  sessionId: string, database: string | null, sql: string, rowLimit: number, onEvent: (event: DbEvent) => void, readOnly = false,
  manual?: boolean, generated = false, explain = false,
): Promise<DbTxState> {
  return invoke("db_execute", {
    sessionId, database, sql, rowLimit, readOnly, manual, generated, explain, onEvent: new Channel<DbEvent>((e) => onEvent(decodeFloats(e))),
  });
}

export function dbEndTransaction(sessionId: string, database: string | null, commit: boolean): Promise<DbTxState> {
  return invoke("db_end_transaction", { sessionId, database, commit });
}

/** A cached state: never waits behind a running statement or opens a connection. */
export function dbTransactionState(sessionId: string, database: string | null): Promise<DbTxState> {
  return invoke("db_transaction_state", { sessionId, database });
}

export type DbTableExportFormat = "csv" | "ndjson" | "sql" | "xlsx" | "html";
export interface DbTableName { schema: string; table: string; qualify: boolean }
/** `cutCells` counts values longer than an Excel cell holds. */
export interface DbExportDone { rows: number; cutCells: number }

/** Streams the whole table to `path` in the backend. */
export function dbExportTable(
  sessionId: string, database: string | null, table: DbTableName, format: DbTableExportFormat, path: string,
  onProgress: (rows: number) => void,
): Promise<DbExportDone> {
  return invoke("db_export_table", { sessionId, database, table, format, path, onProgress: new Channel<number>(onProgress) });
}

export function dbExportResults(
  engine: DatabaseEngine, title: string, columns: readonly DbColumn[], rows: readonly DbValue[][], format: BackendResultFormat, path: string,
): Promise<DbExportDone> {
  return invoke("db_export_results", { engine, title, columns, rows, format, path });
}

function invokeWithProgress<R, P>(
  cmd: string, { onProgress, ...rest }: { onProgress: (progress: P) => void } & Record<string, unknown>,
): Promise<R> {
  return invoke(cmd, { ...rest, onProgress: new Channel<P>(onProgress) });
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

/** What writing to a table reaches beyond its rows. */
export interface DbWriteEffects {
  /** Tables a DELETE on it also deletes from (ON DELETE CASCADE). */
  cascades: string[];
  /** Its storage engine when that one has no transactions, so a stopped write stays. */
  noRollback: string | null;
}

export function dbWriteEffects(sessionId: string, database: string | null, table: DbTableName): Promise<DbWriteEffects> {
  return invoke("db_write_effects", { sessionId, database, table });
}

export function dbImportTable(args: {
  sessionId: string; database: string | null; request: DbImportRequest; path: string; format: DbCsvFormat;
  runId: string; onProgress: (progress: DbImportProgress) => void;
}): Promise<DbImportSummary> {
  return invokeWithProgress("db_import_table", args);
}

/** Stops a tool run by its run id; a late cancel of the session would fail a committed write. */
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
  return invokeWithProgress("db_dump", args);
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
  return invokeWithProgress("db_restore", args);
}

/** One side of a comparison: a database of an open session; null is the session's own. */
export interface DbEndpoint { sessionId: string; database: string | null }

export type DbDiffKind = "create" | "drop" | "alter";
export type DbDiffPhase =
  | "dropViews" | "dropForeignKeys" | "dropTables" | "dropKeys" | "createTables"
  | "columns" | "adds" | "foreignKeys" | "createViews";
/** `shared`: several entries carry it; the script runs it once. */
export interface DbDiffStatement { phase: DbDiffPhase; rank: number; sql: string; shared: boolean }
export interface DbConstraintChange {
  constraint: DbConstraintKind;
  columns: string[];
  references: string | null;
  definition: string | null;
}
export type DbSchemaChange =
  | { kind: "columnAdded"; column: string; typeName: string }
  | { kind: "columnRemoved"; column: string }
  | { kind: "columnType"; column: string; from: string; to: string }
  | { kind: "columnNullable"; column: string; nullable: boolean }
  | { kind: "columnDefault"; column: string; from: string | null; to: string | null }
  | { kind: "columnGenerated"; column: string; from: string | null; to: string | null }
  | { kind: "columnCollation"; column: string; from: string | null; to: string | null }
  | ({ kind: "constraintAdded" } & DbConstraintChange)
  | ({ kind: "constraintRemoved" } & DbConstraintChange)
  | { kind: "indexAdded"; name: string }
  | { kind: "indexRemoved"; name: string }
  | { kind: "indexChanged"; name: string }
  | { kind: "rebuilt"; table: string; name: string }
  | { kind: "viewDefinition" }
  | { kind: "viewRebuilt"; reads: string };
export type DbDiffNote =
  | { kind: "sqliteRebuild" }
  | { kind: "sqliteRebuildLoses"; features: string[] }
  | { kind: "generatedColumn" }
  | { kind: "unnamedConstraint" }
  | { kind: "indexNotRebuilt"; name: string; method: string }
  | { kind: "notNullOnExistingRows"; column: string }
  | { kind: "addNotNullWithoutDefault"; column: string }
  | { kind: "dropsColumnData"; column: string }
  | { kind: "typeMissing"; name: string }
  | { kind: "implicitCommit" }
  | { kind: "dependentViews"; views: string[] }
  | { kind: "renameThenChange"; column: string }
  | { kind: "referencingTypeMismatch"; table: string; column: string }
  | { kind: "referencedFromOtherSchemas"; tables: string[] };
export type DbNoSqlReason = { kind: "differentEngines"; source: DatabaseEngine; target: DatabaseEngine };
export interface DbDiffEntry {
  kind: DbDiffKind;
  /** As the target names it. */
  object: DbTableName;
  view: boolean;
  changes: DbSchemaChange[];
  notes: DbDiffNote[];
  statements: DbDiffStatement[];
}
export interface DbSchemaDiff {
  sourceEngine: DatabaseEngine;
  /** The statements are written for this engine. */
  targetEngine: DatabaseEngine;
  entries: DbDiffEntry[];
  sqlAvailable: boolean;
  reason: DbNoSqlReason | null;
}
/** `waiting`: that side's connection is busy with something else, and the run waits for it. */
export type DbDiffProgress<P> = { side: "source" | "target"; waiting: boolean } & Partial<P>;
export type DbSchemaDiffProgress = DbDiffProgress<{ objectsDone: number; objects: number; current: string | null }>;

/** Reads the source (the wanted state), then the target; a null schema is the engine's default. */
export function dbSchemaDiff(args: {
  source: DbEndpoint; target: DbEndpoint; sourceSchema: string | null; targetSchema: string | null; runId: string;
  onProgress: (progress: DbSchemaDiffProgress) => void;
}): Promise<DbSchemaDiff> {
  return invokeWithProgress("db_schema_diff", args);
}

/** The statements of the picked entries (indexes into `diff.entries`), in the order they must run. */
export function dbSchemaDiffScript(diff: DbSchemaDiff, picked: number[]): Promise<string> {
  return invoke("db_schema_diff_script", { diff, picked });
}

export interface DbDataDiffRequest {
  source: DbTableName;
  target: DbTableName;
  /** Source column names to compare; null compares every column on both sides. */
  columns: string[] | null;
  /** The SQL leaves rows only in the target alone. */
  skipDeletes: boolean;
}
export type DbDataDiffProgress = DbDiffProgress<{ compared: number; inserts: number; updates: number; deletes: number }>;
export interface DbRowDifference {
  kind: "insert" | "update" | "delete";
  key: (string | null)[];
  /** The changed columns of an update; every compared column of an insert or a delete. */
  columns: string[];
  /** Values of `columns`, empty on the side without the row. */
  source: (string | null)[];
  target: (string | null)[];
}
export interface DbDataDiffSummary {
  key: string[];
  columns: string[];
  skippedColumns: string[];
  /** Generated on either side, so neither compared nor set. */
  generatedColumns: string[];
  /** Compared, but the script never sets them: the target's identity columns. */
  notUpdatableColumns: string[];
  /** On one side only; the comparison and the script leave them alone. */
  unmatchedColumns: string[];
  compared: number;
  inserts: number;
  updates: number;
  deletes: number;
  sample: DbRowDifference[];
  sqlAvailable: boolean;
  reason: DbNoSqlReason | null;
  scriptBytes: number | null;
  /** The SQL passed its size cap and was dropped; counts and sample still hold. */
  scriptTooLarge: boolean;
  /** Tables a DELETE on the target also deletes from (ON DELETE CASCADE). */
  cascades: string[];
  deletesSkipped: boolean;
  elapsedMs: number;
}

/** A run's alignment script path, in a scratch area the app empties at startup. */
export function dbDiffScriptPath(runId: string): Promise<string> {
  return invoke("db_diff_script_path", { runId });
}

export function dbDiffScriptClear(runId: string): Promise<void> {
  return invoke("db_diff_script_clear", { runId });
}

/** `path` gets the SQL that makes the target's rows match the source's; nothing is written when `sqlAvailable` is false. */
export function dbDataDiff(args: {
  source: DbEndpoint; target: DbEndpoint; request: DbDataDiffRequest; path: string | null; runId: string;
  onProgress: (progress: DbDataDiffProgress) => void;
}): Promise<DbDataDiffSummary> {
  return invokeWithProgress("db_data_diff", args);
}

export type DbCopyMode = "create" | "append" | "replace";
/** `mode` null: Create when the target table is missing, else Append. */
export interface DbCopyRequest { source: DbTableName; target: DbTableName; mode: DbCopyMode | null }
export type DbCopyNote =
  | { kind: "storedAsText" }
  | { kind: "losesTimeZone" }
  | { kind: "losesPrecision" }
  | { kind: "losesTime" }
  | { kind: "losesDate" }
  | { kind: "limitsLength"; length: number }
  | { kind: "limitsBytes"; length: number }
  | { kind: "outOfRow" }
  | { kind: "identityAsPlain"; column: string }
  | { kind: "computedAsValues"; column: string }
  | { kind: "computedByTarget"; column: string }
  | { kind: "defaultDropped"; column: string; default: string }
  | { kind: "foreignKeyNotCopied"; columns: string[]; references: string }
  | { kind: "constraintNotCopied"; constraint: DbConstraintKind; columns: string[] }
  | { kind: "indexNotCopied"; name: string }
  | { kind: "targetDefaults"; columns: string[] }
  | { kind: "createNotTransactional" }
  | { kind: "deleteCascades"; tables: string[] }
  | { kind: "notTransactional"; engine: string }
  | { kind: "checksNotCopied" }
  | { kind: "autoincrementNotCopied" };
export type DbCopyRefusal =
  | { kind: "sameTable" }
  | { kind: "tableExists" }
  | { kind: "tableMissing" }
  | { kind: "notATable" }
  | { kind: "missingValues"; columns: string[] }
  | { kind: "noColumns" };
export interface DbCopyColumn { source: string; sourceType: string; target: string; targetType: string; notes: DbCopyNote[] }
export interface DbCopyPlan {
  mode: DbCopyMode;
  targetExists: boolean;
  /** The CREATE script the copy runs (Create only). */
  create: string | null;
  columns: DbCopyColumn[];
  /** Source columns no target column takes. */
  skipped: string[];
  notes: DbCopyNote[];
  refused: DbCopyRefusal | null;
}
export type DbCopyProgress = DbDiffProgress<{ phase: "read" | "write"; rows: number; bytes: number }>;
/** `replaced`: the rows a Replace deleted first, when the engine counts them. */
export interface DbCopySummary { rows: number; mode: DbCopyMode; replaced: number | null; elapsedMs: number }

/** `onProgress` only says when a side waits for its busy connection. */
export function dbCopyPlan(
  source: DbEndpoint, target: DbEndpoint, request: DbCopyRequest, onProgress: (progress: DbCopyProgress) => void = () => {},
): Promise<DbCopyPlan> {
  return invokeWithProgress("db_copy_plan", { source, target, request, onProgress });
}

/** Plans the target again when it runs; pass the previewed plan's `mode` so a changed target refuses instead. */
export function dbCopyTable(args: {
  source: DbEndpoint; target: DbEndpoint; request: DbCopyRequest; runId: string;
  onProgress: (progress: DbCopyProgress) => void;
}): Promise<DbCopySummary> {
  return invokeWithProgress("db_copy_table", args);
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

export type DbRisk = "drop" | "truncate" | "alter" | "delete_all" | "update_all";
/** `range` in JS string offsets, comments and separators excluded; `risks` why running it asks first. */
export interface DbStatement { range: [number, number]; risks: DbRisk[] }

export function dbStatements(engine: DatabaseEngine, sql: string): Promise<DbStatement[]> {
  return invoke("db_split", { engine, sql });
}

/** Statement ranges as JS string offsets, comments and separators excluded. */
export async function dbSplit(engine: DatabaseEngine, sql: string): Promise<[number, number][]> {
  return (await dbStatements(engine, sql)).map((s) => s.range);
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
  /** MySQL and MariaDB only: its `CHARACTER SET … COLLATE …` clause, when not its table's default. */
  collation: string | null;
  /** `default` as SQL, which MySQL's catalog does not keep. */
  default_expression: string | null;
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
export interface DbConstraintTarget {
  schema: string; table: string; columns: string[]; on_delete: string | null; on_update: string | null;
}
export interface DbConstraintDetail {
  name: string | null;
  kind: DbConstraintKind;
  columns: string[];
  definition: string;
  references: DbConstraintTarget | null;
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

export interface DbIncomingKey { schema: string; table: string; key: DbConstraintDetail }

export function dbTableReferences(
  sessionId: string, database: string | null, table: { schema: string; table: string },
): Promise<DbIncomingKey[]> {
  return invoke("db_table_references", { sessionId, database, table });
}

/** `original`: the index of what it edits in the described table's details; null when new. */
export interface DbDesignColumn {
  original: number | null;
  name: string;
  typeName: string;
  nullable: boolean;
  default: string | null;
  identity: boolean;
  comment: string | null;
}
export interface DbDesignConstraint {
  original: number | null;
  kind: DbConstraintKind;
  name: string | null;
  columns: string[];
  references: DbConstraintTarget | null;
  expression: string | null;
}
export interface DbDesignIndex { original: number | null; name: string; columns: string[]; unique: boolean }
/** `original`: the edited table's current name, null to create it; `baseDdl`: its `ddl` when it was described. */
export interface DbTableDesign {
  table: DbTableName;
  original: string | null;
  baseDdl: string | null;
  comment: string | null;
  columns: DbDesignColumn[];
  constraints: DbDesignConstraint[];
  indexes: DbDesignIndex[];
}
export interface DbRename { what: "table" | "column" | "constraint" | "index"; from: string; to: string }
/** `blocked`: why it can't run; `alsoChanges`: other tables whose foreign keys it rebuilds; `script`: `statements` as run by hand. */
export interface DbDesignPlan {
  statements: string[];
  script: string[];
  renames: DbRename[];
  changes: DbSchemaChange[];
  notes: DbDiffNote[];
  alsoChanges: DbTableName[];
  transactional: boolean;
  rebuild: boolean;
  blocked: DbDiffNote | null;
}
/** `error`: why a run without a transaction stopped after `done` statements, leaving `remaining`. */
export interface DbDesignOutcome { done: number; error: string | null; remaining: string[] }

export function dbDesignPlan(sessionId: string, database: string | null, design: DbTableDesign): Promise<DbDesignPlan> {
  return invoke("db_design_plan", { sessionId, database, design });
}

/** Plans again and refuses unless it gives `statements`; `dbToolCancel(runId)` stops it. */
export function dbDesignApply(
  sessionId: string, database: string | null, design: DbTableDesign, statements: string[], runId: string,
): Promise<DbDesignOutcome> {
  return invoke("db_design_apply", { sessionId, database, design, statements, runId });
}

export interface DbSnapshotObject { table: DbTableName; view: boolean; details: DbTableDetails }
export interface DbSchemaSnapshot {
  engine: DatabaseEngine;
  schema: string;
  objects: DbSnapshotObject[];
  types: string[];
}
export interface DbSnapshotProgress { objectsDone: number; objects: number; current: string | null }

/** Reads every table and view of a schema; a null schema is the engine's default. */
export function dbSchemaSnapshot(args: {
  sessionId: string; database: string | null; schema: string | null; runId: string;
  onProgress: (progress: DbSnapshotProgress) => void;
}): Promise<DbSchemaSnapshot> {
  return invokeWithProgress("db_schema_snapshot", args);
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

export type DbSessionState = "active" | "idle" | "idleInTransaction" | "waiting" | "background" | "other";
export type DbOwnSession = "monitor" | "workspace";
export interface DbServerSession {
  id: number;
  started: string | null;
  user: string | null;
  database: string | null;
  client: string | null;
  application: string | null;
  state: DbSessionState;
  stateDetail: string | null;
  runningMs: number | null;
  transactionMs: number | null;
  query: string | null;
  wait: string | null;
  blockedBy: number[];
  current: boolean;
  own: DbOwnSession | null;
}
export interface DbServerLock { session: number; object: string; mode: string; granted: boolean; blockedBy: number[] }
export type DbActivityNote =
  | { kind: "onlyOwnSessions"; privilege: string }
  | { kind: "queryTextHidden" }
  | { kind: "locksUnavailable"; message: string }
  | { kind: "locksSummaryOnly" }
  | { kind: "lockNamesCurrentDatabase" };
export interface DbServerActivity { sessions: DbServerSession[]; locks: DbServerLock[]; notes: DbActivityNote[] }

export type DbEndMode = "cancel" | "terminate";
export type DbEndOutcome = "done" | "alreadyEnded" | "notSupported";
/** The listed row the end must still match: PostgreSQL and SQL Server compare `started`, MySQL `user` and `host`. */
export interface DbEndTarget { id: number; started: string | null; user: string | null; host: string | null }

export function endTarget(row: DbServerSession): DbEndTarget {
  return { id: row.id, started: row.started, user: row.user, host: row.client };
}

export function dbServerActivity(sessionId: string): Promise<DbServerActivity> {
  return invoke("db_server_activity", { sessionId });
}

/** `workspace` names the pool connection of this window's tabs that ended with it; null database is the host's own. */
export interface DbEnded { outcome: DbEndOutcome; workspace: { database: string | null } | null }

export function dbEndSession(sessionId: string, target: DbEndTarget, mode: DbEndMode): Promise<DbEnded> {
  return invoke("db_end_session", { sessionId, target, mode });
}

export interface DbPrincipalId { name: string; host: string | null }
export type DbPrincipalKind = "user" | "role" | "login";
export type DbPrincipalFlag =
  | "superuser" | "createDb" | "createRole" | "replication" | "bypassRls" | "locked" | "passwordExpired" | "disabled" | "contained";
export interface DbPrincipal {
  id: DbPrincipalId;
  kind: DbPrincipalKind;
  canLogin: boolean;
  flags: DbPrincipalFlag[];
  memberOf: DbPrincipalId[];
  current: boolean;
  fixed: boolean;
}
export type DbGrantObjectKind = "server" | "database" | "schema" | "table" | "sequence" | "function" | "procedure" | "column";
export interface DbGrantObject { kind: DbGrantObjectKind; schema: string | null; name: string | null; detail: string | null }
export type DbGrantState = "granted" | "withGrantOption" | "denied";
export interface DbGrant { object: DbGrantObject; privilege: string; state: DbGrantState }
export interface DbPrivilegeSet { object: DbGrantObjectKind; names: string[] }
export type DbUsersNote =
  | { kind: "accountsFromGrants" }
  | { kind: "loginsLimited" }
  | { kind: "grantsUnavailable"; message: string };
export interface DbUsersOverview { principals: DbPrincipal[]; grantable: DbPrivilegeSet[]; notes: DbUsersNote[] }
export type DbPrincipalChange =
  | { kind: "create"; name: string; host: string | null; role: boolean; login: boolean; password: string | null; forLogin: string | null }
  | { kind: "drop"; id: DbPrincipalId; principal: DbPrincipalKind }
  | { kind: "password"; id: DbPrincipalId; principal: DbPrincipalKind; password: string }
  | { kind: "setLogin"; id: DbPrincipalId; principal: DbPrincipalKind; enabled: boolean }
  | { kind: "grant"; id: DbPrincipalId; object: DbGrantObject; privileges: string[]; grantOption: boolean }
  | { kind: "revoke"; id: DbPrincipalId; principal: DbPrincipalKind; object: DbGrantObject; privileges: string[] }
  | { kind: "membership"; id: DbPrincipalId; role: DbPrincipalId; add: boolean };

export function dbUsers(sessionId: string, database: string | null): Promise<DbUsersOverview> {
  return invoke("db_users", { sessionId, database });
}

/** `kind` "login": a SQL Server login with no user in this database, so only its server grants. */
export function dbUserGrants(sessionId: string, database: string | null, principal: DbPrincipalId, kind: DbPrincipalKind): Promise<DbGrant[]> {
  return invoke("db_user_grants", { sessionId, database, principal, kind });
}

export function dbUserStatements(sessionId: string, database: string | null, change: DbPrincipalChange): Promise<string[]> {
  return invoke("db_user_statements", { sessionId, database, change });
}

export function dbUserChange(sessionId: string, database: string | null, change: DbPrincipalChange): Promise<void> {
  return invoke("db_user_change", { sessionId, database, change });
}

export function dbMonitorClose(sessionId: string): Promise<void> {
  return invoke("db_monitor_close", { sessionId });
}

export function dbClose(sessionId: string): Promise<void> {
  return invoke("db_close", { sessionId });
}

export interface UnsavedDatabaseSecrets { password?: string; clientKey?: string }

export async function clientIdentity(conn: Connection, settings: DatabaseSettings, unsavedKey?: string) {
  const cert = DATABASE_ENGINE[settings.engine].clientCertificates && settings.tls_mode !== "disable" ? settings.client_cert_pem : undefined;
  if (!cert) return {};
  const key = unsavedKey ?? (await getSecret(CONNECTION_SECRET_KEYS.private_key(conn.id)));
  return { clientCertPem: cert, clientKeyPem: key || undefined };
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

/** `interactive`: the caller shows `sessionId`'s connection overlay (steps and jump hosts' questions). */
export async function openDatabase(
  conn: Connection,
  { sessionId = crypto.randomUUID(), unsaved = {}, interactive = false }: { sessionId?: string; unsaved?: UnsavedDatabaseSecrets; interactive?: boolean } = {},
): Promise<string> {
  const settings = conn.database;
  if (!settings) throw new Error("This host has no database settings");
  const plan = await dialPlan(conn, settings, sessionId, unsaved.password);
  const identity = await clientIdentity(conn, settings, unsaved.clientKey);
  await withConnectPrompts("ssh-auth-prompt", sessionId, conn, interactive, () => dbOpen(sessionId, {
    engine: settings.engine,
    host: conn.host,
    port: conn.port,
    database: settings.database,
    username: plan.username,
    password: plan.password,
    tlsMode: settings.tls_mode,
    caPem: settings.ca_pem,
    ...identity,
    readOnly: settings.read_only,
    sqlitePath: settings.sqlite_path,
    container: settings.container,
    databases: shownDatabases(settings),
  }, plan.route));
  return sessionId;
}
