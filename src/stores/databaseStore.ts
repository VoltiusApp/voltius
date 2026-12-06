import { useEffect } from "react";
import { create } from "zustand";
import {
  dbApplyChanges, dbCancel, dbClose, dbDatabases, dbDescribeTable, dbEditSource, dbEndTransaction, dbExecute, dbExportResults, dbExportTable, dbObjectDefinition,
  dbObjectNames, dbPreviewChanges, dbSchema, dbStatements, dbTableCount, dbTableQueryText, dbTableReferences, dbTableRows, dbTableValues,
  dbTransactionState,
  type DbRisk, type DbRowFilter, type DbRowsRequest, type DbSort, type DbStatement, type DbTableName, type DbColumn, type DbDatabases,
  type DbEditSource, type DbEvent, type DbExecSummary, type DbIncomingKey, type DbObjectRef, type DbSchemaTree, type DbTableDetails, type DbTableExportFormat,
  type DbTableNode, type DbTxState, type DbValue,
} from "@/services/database";
import { qualifiesTable, statementAt, type TableRef } from "@/lib/database/sql";
import { refKey, signature, tableObjectKey, type DbObjectKey } from "@/lib/database/schemaObjects";
import { DB_TOOLS, serverWide, type DbToolKind, type DbToolOptions, type DbToolTab } from "@/lib/database/tools";
import { exportFileName, formatResults, insertTarget, isBackendResultFormat, RESULTS_TABLE, type ResultExportFormat } from "@/lib/database/export";
import { applyDraft, draftChange, type DraftMode } from "@/lib/database/draft";
import { planReader, type DbPlan } from "@/lib/database/plan";
import { sqlFormatter } from "@/lib/database/format";
import { editInEditor } from "@/lib/database/sqlEditors";
import { NO_FILTER, hasFilter } from "@/lib/database/filters";
import { resultOutcome, withHistory } from "@/lib/database/history";
import { savedQueryDatabase, savedQuerySql } from "@/lib/database/savedQueries";
import { exportTextFile, saveFileVia } from "@/services/saveFile";
import {
  NO_EDITS, blockedKey, changeCount, editPlan, findTable, isPlan, primaryKeyOf, reduceEdits, requestedEdits, toChanges, valueText,
  type EditAction, type EditPlan, type RequestedChange, type StagedEdits, type StagedSummary,
} from "@/lib/database/editing";
import type { PluginDatabaseDraft, PluginDatabaseDraftOptions, PluginDatabaseTab } from "@/plugins/domains/databases";
import { backendErrorCode, describeError } from "@/services/backendErrors";
import { appToast } from "@/services/appToast";
import { useSessionStore } from "@/stores/sessionStore";
import { useTransactionCloseStore } from "@/stores/transactionCloseStore";
import { closeGuarded, disposeTool } from "@/stores/databaseTools";
import { pickDraft, useDatabaseWorkbenchStore, type DbHostDrafts, type DbTabDraft, type DbTableView } from "@/stores/databaseWorkbenchStore";
import { bestEffort } from "@/utils/bestEffort";
import { formatList, formatNumber } from "@/utils/localeFormat";
import i18n from "@/i18n";
import type { DatabaseEngine, Snippet, TerminalSession } from "@/types";

export type DbConnectionStatus = TerminalSession["status"];

export const ROW_LIMITS = [100, 1000, 10000] as const;
export const DEFAULT_ROW_LIMIT = 1000;
export const TABLE_CHUNK_ROWS = 500;
export const TABLE_ROW_CAP = 50_000;
const PLAN_ROW_LIMIT = 10000;

/** One result set, or a statement's outcome when it returned none (`columns` null). */
export interface DbResult {
  columns: DbColumn[] | null;
  rows: DbValue[][];
  summary: DbExecSummary | null;
}

/** A table tab's walk through its rows. */
export interface DbBrowse {
  /** The primary key the walk pages by, fixed when it starts. */
  key: string[];
  more: boolean;
  after: (string | null)[] | null;
  loadingSince: number | null;
  error: Error | null;
  estimate: number | null;
  exact: number | null;
}

export interface DbQueryTab extends DbTabDraft {
  result: DbResult | null;
  runError: Error | null;
  runStartedAt: number | null;
  runOwner: RunOwner | null;
  runKind: "query" | "count" | null;
  resultsFilter: string;
  /** The table a result came from, when it was opened from the schema. */
  resultTable: TableRef | null;
  details: DbTableDetails | null;
  detailsError: Error | null;
  /** Also covers `references` while they load. */
  detailsLoading: boolean;
  references: DbIncomingKey[] | null;
  referencesError: Error | null;
  /** Drafted text waiting for this tab's editor to mount; it lands there as one undo step. */
  pendingDraft: string | null;
  /** The statement that produced `result`, re-run after its edits are applied. */
  resultSql: string | null;
  editSource: DbEditSource | null;
  edits: StagedEdits;
  applying: boolean;
  /** Staged changes a run waits to discard, until the user confirms or cancels. */
  discardPrompt: number | null;
  browse: DbBrowse | null;
  /** The plan EXPLAIN showed in place of a result. */
  plan: DbPlan | null;
  /** Statements a run waits to confirm, and why they ask. */
  riskPrompt: RiskPrompt | null;
}

export interface RiskPrompt { risks: DbRisk[]; statements: string[] }

type CursorTarget = { tabId: string; selection: string } | { tabId: string; text: string; statement: DbStatement };

export type DbTabInit = Partial<Omit<DbTabDraft, "id">>;

export interface DbSessionState {
  engine: DatabaseEngine;
  /** The host's connection id, which keys its tabs and history on this device. */
  hostId: string | null;
  /** By `dbKey`. */
  schemas: Record<string, DbSchemaState>;
  /** By `dbKey`: databases searched by name without loading their schema. */
  objectNames: Record<string, DbSchemaState>;
  /** What the name searches under way asked for, in load order; kept once done so their failures can be counted. */
  nameSearch: (string | null)[];
  /** By `tableDetailsKey`. */
  tableDetails: Record<string, DbTableDetailsState>;
  databases: DbDatabases | null;
  databasesError: Error | null;
  tableExport: DbTableExport | null;
  tabs: DbQueryTab[];
  activeTabId: string;
  manualCommit: boolean;
  /** Open transactions by `dbKey`. */
  transactions: Record<string, DbTransaction>;
  ending: "commit" | "rollback" | null;
}

export interface DbTransaction { statements: number; failed: boolean }

export interface DbTableDetailsState { details: DbTableDetails | null; error: Error | null; loading: boolean }

export interface DbSchemaState { tree: DbSchemaTree | null; loading: boolean; error: Error | null }

export type RunOwner = "user" | "agent";

export interface DbTableExport { table: string; rows: number }

/** `rows`: the rows asked about, as they were, with the previews loaded. `stale`: a new walk replaced them meanwhile. */
export interface CompletedRows { rows: DbValue[][]; partial: boolean; stale: boolean }

interface DatabaseStore {
  sessions: Record<string, DbSessionState>;
  ensure: (sessionId: string, engine: DatabaseEngine) => void;
  close: (sessionId: string) => Promise<void>;
  addTab: (sessionId: string, init?: DbTabInit) => string;
  selectTab: (sessionId: string, tabId: string) => void;
  openSavedQuery: (sessionId: string, query: Pick<Snippet, "id" | "name" | "steps" | "database">) => void;
  updateTab: (sessionId: string, tabId: string, change: Pick<DbTabInit, "name" | "savedQueryId" | "table" | "view" | "tool">) => void;
  /** Cancels the tab's query first; the last tab gives way to an empty one. */
  closeTab: (sessionId: string, tabId: string) => Promise<void>;
  setText: (sessionId: string, text: string, tabId?: string) => void;
  setRowLimit: (sessionId: string, rowLimit: number) => void;
  setResultsFilter: (sessionId: string, filter: string) => void;
  dismissRunError: (sessionId: string) => void;
  dismissDetailsError: (sessionId: string) => void;
  loadDatabases: (sessionId: string, force?: boolean) => Promise<void>;
  /** Skips the host's own schema on a MySQL or MariaDB host without a database: it would be the whole server's. */
  loadSchema: (sessionId: string, database: string | null, force?: boolean) => Promise<void>;
  loadTableDetails: (sessionId: string, database: string | null, ref: TableRef) => Promise<void>;
  /** One database after another, skipping those whose schema or names are loaded or loading. */
  loadObjectNames: (sessionId: string, databases: readonly (string | null)[]) => Promise<void>;
  /** A new query tab holding the definition; a failure lands in its `runError`. */
  openDefinition: (sessionId: string, database: string | null, object: DbObjectRef) => Promise<void>;
  /** The database list, then the host's own schema and the active tab's. */
  loadWorkspace: (sessionId: string) => Promise<void>;
  /** The database list, then every schema loaded so far and every one in `open`, the host's own when none is. */
  reloadSchemas: (sessionId: string, open?: readonly (string | null)[]) => Promise<void>;
  /** False, and nothing changes, on a table's tab or while the tab runs or holds staged edits. */
  setTabDatabase: (sessionId: string, tabId: string, database: string | null) => boolean;
  /** Splits `statementSql` and asks first about destructive statements, like Run all. */
  run: (sessionId: string, statementSql: string) => Promise<void>;
  runAll: (sessionId: string, sql?: string) => Promise<void>;
  runAtCursor: (sessionId: string, from: number, to?: number) => Promise<void>;
  /** Shows the plan of the statement at the cursor, or of the one selected, without running it. */
  explainAtCursor: (sessionId: string, from: number, to?: number) => Promise<void>;
  /** Formats the active tab's selection, or its whole query, as one undo step. */
  formatQuery: (sessionId: string) => Promise<void>;
  /** Selects the tool's tab on the same table and database, or opens one; the database defaults to the active tab's, none for a server-wide tool. */
  openTool: (sessionId: string, kind: DbToolKind, init?: { table?: TableRef | null; schema?: string | null; database?: string | null }) => void;
  /** Selects the table's own tab, or opens one, on `view`. */
  openTable: (sessionId: string, ref: TableRef, view?: DbTableView, database?: string | null, kind?: DbTableNode["kind"]) => Promise<void>;
  setTableView: (sessionId: string, view: DbTableView) => Promise<void>;
  /** The next chunk of a table tab's rows, when there are more and none is loading; `retry` after a failed one. */
  loadMoreRows: (sessionId: string, tabId: string, retry?: boolean) => Promise<void>;
  /** Reloads the active table tab with this order or filter; asks first when edits are staged. */
  setTableBrowse: (sessionId: string, change: { sort?: DbSort | null; filter?: DbRowFilter; resultsFilter?: string }) => Promise<void>;
  /** An exact count of the active table tab's matching rows, run like a query so Cancel stops it. */
  countRows: (sessionId: string) => Promise<void>;
  /** Loads what the active table tab's view shows when it has nothing yet; `force` reloads it. */
  loadTableView: (sessionId: string, force?: boolean) => Promise<void>;
  /** A query tab holding the active table tab's SELECT with its order and filter; a failure lands in its `runError`. */
  openTableAsQuery: (sessionId: string) => Promise<void>;
  cancel: (sessionId: string) => Promise<void>;
  /** One read-only statement for the agent, tracked as the active tab's run; rejects while the connection is busy. */
  runAgent: (sessionId: string, engine: DatabaseEngine, sql: string, rowLimit: number, database: string | null) => Promise<DbResult>;
  /** False when nothing runs; rejects when the running work is the user's. */
  cancelAgentRun: (sessionId: string) => Promise<boolean>;
  draft: (sessionId: string, engine: DatabaseEngine, sql: string, mode: DraftMode, options?: PluginDatabaseDraftOptions) => PluginDatabaseDraft;
  placePendingDraft: (sessionId: string, tabId: string) => void;
  exportResults: (sessionId: string, format: ResultExportFormat) => Promise<void>;
  /** Replaces the previews in these result rows of a table tab by whole values; the tab's rows after, and
   *  `partial` when some stay previews (no primary key, or the row is gone). */
  completeRows: (sessionId: string, tabId: string, indices: readonly number[]) => Promise<CompletedRows>;
  exportTable: (sessionId: string, ref: TableRef, format: DbTableExportFormat, database: string | null) => Promise<void>;
  cancelExport: (sessionId: string) => Promise<void>;
  stage: (sessionId: string, action: EditAction) => void;
  /** Stages an agent's changes through the grid's own actions; throws why they can't be. */
  stageRequested: (sessionId: string, changes: readonly RequestedChange[], readOnly: boolean) => Promise<StagedSummary>;
  previewChanges: (sessionId: string, plan: EditPlan) => Promise<string[]>;
  /** Resolves true once applied and the result re-run; a failure lands in `runError`, edits kept. */
  applyChanges: (sessionId: string, plan: EditPlan) => Promise<boolean>;
  /** Settles the prompt holding back `tabId`'s run: confirmed, the run goes ahead. */
  confirmHeld: (sessionId: string, tabId: string) => Promise<void>;
  cancelHeld: (sessionId: string, tabId: string) => void;
  /** Turning it off does nothing while any transaction is open. */
  setManualCommit: (sessionId: string, on: boolean) => void;
  /** Commits or rolls back the active tab's database; a failure lands in its `runError`. */
  endTransaction: (sessionId: string, commit: boolean) => Promise<void>;
  /** Marks a tool tab running, so the connection reads as busy and closing it asks first. */
  setToolRunning: (sessionId: string, tabId: string, running: boolean) => void;
  setToolTable: (sessionId: string, tabId: string, table: TableRef | null) => void;
  setToolOptions: (sessionId: string, tabId: string, options: DbToolOptions) => void;
  reloadTable: (sessionId: string, ref: TableRef, database: string | null) => Promise<void>;
}

export const toError = (e: unknown) => (e instanceof Error ? e : new Error(String(e)));

const warnCut = (n: number) => {
  if (n > 0) appToast("warning", i18n.t("database.export.cellsCut", { count: n, n: formatNumber(n) }));
};

/** The host's own connection closing moves the tab to its reconnect overlay; another database's reopens on its next use. */
export const failed = (sessionId: string, database: string | null, e: unknown, cancelled = false): Error => {
  if (backendErrorCode(e) !== "db-closed") return toError(e);
  const error = cancelled ? new Error(i18n.t("database.workspace.cancelledClosed")) : toError(e);
  const s = useDatabaseStore.getState().sessions[sessionId];
  if (s && canonicalDatabase(s, database) !== null) transactionLost(sessionId, database);
  else useSessionStore.getState().markError(sessionId, describeError(error, i18n.t), "db-closed");
  return error;
};

export const isRunning = (t: DbQueryTab) => t.runStartedAt !== null;

export const atRowCap = (t: DbQueryTab) => (t.result?.rows.length ?? 0) >= TABLE_ROW_CAP;

/** A header click's next order on `column`: ascending, descending, off. */
export const nextSort = (sort: DbSort | null, column: string): DbSort | null => {
  if (sort?.column !== column) return { column, descending: false };
  return sort.descending ? null : { column, descending: true };
};

export const activeTab = (s: DbSessionState): DbQueryTab => s.tabs.find((t) => t.id === s.activeTabId) ?? s.tabs[0];

/** Where runs, staged edits and exports go: the active tab, or the first that isn't a tool's while a tool's is active. */
const resultsTab = (s: DbSessionState): DbQueryTab | undefined => {
  const active = activeTab(s);
  return active.tool ? s.tabs.find((t) => !t.tool) : active;
};

export const dbKey = (database: string | null) => database ?? "";

const NO_SCHEMA: DbSchemaState = { tree: null, loading: false, error: null };

/** The host's own database by its name is null, so it keys one tab per table and one schema. */
export const canonicalDatabase = (s: DbSessionState, name: string | null): string | null =>
  name !== null && name === s.databases?.default ? null : name;

export const activeDatabase = (s: DbSessionState): string | null => canonicalDatabase(s, activeTab(s).database);

export const schemaOf = (s: DbSessionState, database: string | null): DbSchemaState =>
  s.schemas[dbKey(canonicalDatabase(s, database))] ?? NO_SCHEMA;

export const activeSchema = (s: DbSessionState): DbSchemaState => schemaOf(s, activeDatabase(s));

export const objectNamesOf = (s: DbSessionState, database: string | null): DbSchemaState | undefined =>
  s.objectNames[dbKey(canonicalDatabase(s, database))];

export const objectTree = (s: DbSessionState, database: string | null): DbSchemaTree | null =>
  schemaOf(s, database).tree ?? objectNamesOf(s, database)?.tree ?? null;

export const tableKind = (s: DbSessionState, database: string | null, ref: TableRef): DbTableNode["kind"] | undefined =>
  findTable(objectTree(s, database), ref.schema, ref.table)?.table.kind;

export const objectsLoading = (s: DbSessionState, database: string | null): boolean =>
  schemaOf(s, database).loading || !!objectNamesOf(s, database)?.loading;

export const SERVER_LEVEL: ReadonlySet<DatabaseEngine> = new Set(["mysql", "mariadb"]);

/** A MySQL or MariaDB key into another schema points into that database; elsewhere it stays in `database`. */
export const relatedDatabase = (s: DbSessionState, database: string | null, home: string, schema: string) =>
  (SERVER_LEVEL.has(s.engine) && schema !== home ? schema : database);

export const hasOwnSchema = (s: DbSessionState) => !SERVER_LEVEL.has(s.engine) || (s.databases !== null && s.databases.default !== null);

/** The i18n key of why the tab's staged edits can't change now: its apply or its run, the agent's included. */
export const editLock = (t: DbQueryTab): string | null =>
  t.applying ? "database.workspace.edit.applying" : isRunning(t) ? "database.export.busy" : null;

export const hasStagedEdits = (t: DbQueryTab) => changeCount(t.edits.current) > 0;

/** A query, a table export, an apply or a commit / rollback holds the connection, whichever tab started it. */
export const isBusy = (s: DbSessionState) => !!s.ending || s.tableExport !== null || s.tabs.some((t) => isRunning(t) || t.applying);

const hasOwn = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);

const transactionKey = (s: DbSessionState, database: string | null): string => dbKey(canonicalDatabase(s, database));

const transactionIn = (s: DbSessionState, database: string | null): DbTransaction | null => {
  const key = transactionKey(s, database);
  return hasOwn(s.transactions, key) ? s.transactions[key] : null;
};

export const openTransactionCount = (s: DbSessionState) => Object.keys(s.transactions).length;

export const hasOpenTransaction = (sessionId: string): boolean => {
  const s = useDatabaseStore.getState().sessions[sessionId];
  return !!s && openTransactionCount(s) > 0;
};

const activeKey = (s: DbSessionState): string => dbKey(activeDatabase(s));

/** The databases of `keys`, every open transaction's by default, across sessions as one list. */
export const transactionDatabaseNames = (sessions: readonly DbSessionState[], keys?: readonly string[]): string =>
  formatList([...new Set(sessions.flatMap((s) =>
    (keys ?? Object.keys(s.transactions)).map((key) => key || (s.databases?.default ?? i18n.t("database.transaction.defaultDatabase")))))]);

export const activeTransaction = (s: DbSessionState): DbTransaction | null => transactionIn(s, activeDatabase(s));

export const transactionNames = (s: DbSessionState): { active: string; others: string } => ({
  active: transactionDatabaseNames([s], [activeKey(s)]),
  others: transactionDatabaseNames([s], Object.keys(s.transactions).filter((key) => key !== activeKey(s))),
});

/** The open transactions a cancel on `database` rolls back: cancelling closes the connection, and on the
 *  host's own database the whole session with it. */
const cancelRollsBack = (s: DbSessionState, database: string | null): string[] => {
  if (s.databases?.cancelCloses === false) return [];
  const key = transactionKey(s, database);
  return key === "" ? Object.keys(s.transactions) : Object.keys(s.transactions).filter((k) => k === key);
};

export type DbActivity =
  | { kind: "exporting"; table: string; rows: number }
  | { kind: "committing" | "rollingBack" | "applying" | "agent" | "counting" | "running" | "loading" };

export const activityOf = (s: DbSessionState): DbActivity | null => {
  if (s.ending) return { kind: s.ending === "commit" ? "committing" : "rollingBack" };
  if (s.tableExport) return { kind: "exporting", ...s.tableExport };
  if (s.tabs.some((t) => t.applying)) return { kind: "applying" };
  const running = s.tabs.find(isRunning);
  if (running) return { kind: running.runOwner === "agent" ? "agent" : running.runKind === "count" ? "counting" : "running" };
  return activeTab(s).browse?.loadingSince != null ? { kind: "loading" } : null;
};

export interface TransactionLocks { mode: string | null; end: string | null; commit: string | null }

/** The i18n keys of why the commit mode, commit or rollback, and commit alone can't change now. */
export const transactionLocks = (s: DbSessionState, { readOnly, connected }: { readOnly: boolean; connected: boolean }): TransactionLocks => {
  const end = !connected ? "database.transaction.lock.offline" : isBusy(s) ? "database.transaction.lock.busy" : null;
  return {
    mode: readOnly ? "database.transaction.lock.readOnly" : s.manualCommit && openTransactionCount(s) > 0 ? "database.transaction.lock.endFirst" : null,
    end,
    commit: end ?? (activeTransaction(s)?.failed ? "database.transaction.lock.failed" : null),
  };
};

export type CloseGuard = "running" | "staged" | "design";

/** Why closing the tab needs a confirmation, or null. */
export const closeGuard = (t: DbQueryTab): CloseGuard | null =>
  isRunning(t) ? "running" : hasStagedEdits(t) ? "staged" : closeGuarded(t.id) ? "design" : null;

const queryRun = (t: DbQueryTab) => isRunning(t) && t.runKind !== null;

export const tabSummaries = (s: DbSessionState | undefined): PluginDatabaseTab[] =>
  s?.tabs.map((t) => ({
    id: t.id, name: t.name, active: t.id === s.activeTabId, running: isRunning(t), hasStagedEdits: hasStagedEdits(t),
    ...(t.tool ? { tool: t.tool.kind } : {}),
  })) ?? [];

const connectionStatus = (sessions: TerminalSession[], sessionId: string): DbConnectionStatus =>
  sessions.find((x) => x.id === sessionId)?.status ?? "disconnected";

const isConnected = (sessionId: string) => connectionStatus(useSessionStore.getState().sessions, sessionId) === "connected";

const untitledName = (tabs: readonly { name: string }[]) => {
  const taken = new Set(tabs.map((t) => t.name));
  const name = (n: number) => i18n.t("database.tabs.untitled", { n });
  for (let n = 1; n <= tabs.length; n++) if (!taken.has(name(n))) return name(n);
  return name(tabs.length + 1);
};

const tableKey = (database: string | null, ref: TableRef) => JSON.stringify([database, ref.schema, ref.table]);

export const tableDetailsKey = (s: DbSessionState, database: string | null, ref: TableRef) =>
  `${dbKey(canonicalDatabase(s, database))}\u0000${tableKey(null, ref)}`;

const toolKey = (database: string | null, { kind, table, schema }: DbToolTab) => JSON.stringify([kind, database, table?.schema, table?.table, schema]);

const toolTabName = (kind: DbToolKind, table: TableRef | null) => {
  const label = i18n.t(DB_TOOLS[kind].labelKey);
  return table ? `${label} · ${table.table}` : label;
};

export const tableTarget = (engine: DatabaseEngine, ref: TableRef): DbTableName => ({ ...ref, qualify: qualifiesTable(engine) });

const showsTable = (s: DbSessionState, ref: TableRef, database: string | null) => {
  const key = tableKey(canonicalDatabase(s, database), ref);
  return (t: DbQueryTab) => !!t.table && tableKey(canonicalDatabase(s, t.database), t.table) === key;
};

const isQueryTab = (t: DbQueryTab) => !t.table && !t.tool;

const isBlank = (t: DbQueryTab) =>
  !t.table && !t.tool && !t.text.trim() && t.pendingDraft === null && !t.result && !t.plan && !isRunning(t) && !t.runError && !t.savedQueryId;

const NO_RESULT = {
  runError: null, result: null, plan: null, resultsFilter: "", resultTable: null, resultSql: null, editSource: null, edits: NO_EDITS,
} satisfies Partial<DbQueryTab>;

const NO_DETAILS = { details: null, detailsError: null, references: null, referencesError: null } satisfies Partial<DbQueryTab>;

const freshTab = (init: DbTabInit & { name: string; id?: string }): DbQueryTab => ({
  id: crypto.randomUUID(),
  text: "",
  result: null,
  runError: null,
  runStartedAt: null,
  runOwner: null,
  runKind: null,
  rowLimit: DEFAULT_ROW_LIMIT,
  resultsFilter: "",
  resultTable: null,
  ...NO_DETAILS,
  detailsLoading: false,
  table: null,
  view: "data",
  pendingDraft: null,
  resultSql: null,
  editSource: null,
  edits: NO_EDITS,
  applying: false,
  discardPrompt: null,
  browse: null,
  plan: null,
  riskPrompt: null,
  savedQueryId: null,
  database: null,
  sort: null,
  filter: NO_FILTER,
  tool: null,
  ...init,
});

/** Saved tabs another live session of the host holds stay with it: each stored tab is open in one session at most. */
const freshSession = (engine: DatabaseEngine, hostId: string | null, saved: DbHostDrafts | undefined, taken: ReadonlySet<string>): DbSessionState => {
  const restored = saved?.tabs.filter((t) => !taken.has(t.id)).map((draft) => freshTab({ ...draft, database: draft.database ?? null, sort: draft.sort ?? null, filter: draft.filter ?? NO_FILTER, tool: draft.tool ? { ...draft.tool, schema: draft.tool.schema ?? null } : null })) ?? [];
  const tabs = restored.length ? restored : [freshTab({ name: untitledName([]) })];
  const active = tabs.findIndex((t) => t.id === saved?.activeTabId);
  return {
    engine,
    hostId,
    schemas: {},
    objectNames: {},
    nameSearch: [],
    tableDetails: {},
    databases: null,
    databasesError: null,
    tableExport: null,
    tabs,
    activeTabId: tabs[Math.max(0, active)]?.id ?? tabs[0].id,
    manualCommit: false,
    transactions: {},
    ending: null,
  };
};

export const hostDrafts = (s: DbSessionState): DbHostDrafts => ({
  activeTabId: s.activeTabId,
  tabs: s.tabs.map(pickDraft),
});

/** Every tab id each live session held, so its saves replace or drop only those. */
const ownedTabs = new Map<string, Set<string>>();
const DRAFT_SAVE_DELAY_MS = 500;
const unsavedSessions = new Set<string>();
let draftSaveTimer: ReturnType<typeof setTimeout> | null = null;

const takenTabs = (hostId: string): Set<string> =>
  new Set(Object.entries(useDatabaseStore.getState().sessions)
    .filter(([, s]) => s.hostId === hostId)
    .flatMap(([id]) => [...(ownedTabs.get(id) ?? [])]));

/** Writes pending tab drafts now: those of `sessionId`, or of every session. */
export function flushDrafts(sessionId?: string): void {
  for (const id of sessionId ? [sessionId] : [...unsavedSessions]) {
    if (!unsavedSessions.delete(id)) continue;
    const s = useDatabaseStore.getState().sessions[id];
    const owned = ownedTabs.get(id);
    if (s?.hostId && owned) bestEffort(() => useDatabaseWorkbenchStore.getState().saveDrafts(s.hostId!, hostDrafts(s), owned));
  }
  if (!unsavedSessions.size && draftSaveTimer) {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = null;
  }
}

/** Each value is a fresh object: its identity tells a run or export apart from a later one. */
interface Running { database: string | null }

const runs = new Map<string, Running>();
/** By tab id: the run a prompt holds back. */
const heldRuns = new Map<string, { retry: () => Promise<void>; confirmed: Partial<DbQueryTab> }>();
const tableExports = new Map<string, Running>();
/** By tab id: the latest walk through a table tab's rows; a chunk from an older one is dropped. */
const walks = new Map<string, object>();
const listings = new Map<string, Promise<void>>();
/** By session and database key: a schema load in flight, so callers can wait for it. */
const schemaLoads = new Map<string, Promise<void>>();
const schemaLoadKey = (sessionId: string, key: string) => `${sessionId}\u0000${key}`;

const stop = async (tokens: Map<string, Running>, sessionId: string): Promise<void> => {
  const running = tokens.get(sessionId);
  tokens.delete(sessionId);
  await dbCancel(sessionId, running?.database ?? null).catch(() => {});
};

const confirmCancel = (sessionId: string, database: string | null, go: () => Promise<void>): Promise<void> => {
  const s = useDatabaseStore.getState().sessions[sessionId];
  const lost = s ? cancelRollsBack(s, database) : [];
  if (!s || !lost.length) return go();
  useTransactionCloseStore.getState().askCancel({ count: lost.length, database: transactionDatabaseNames([s], lost), proceed: () => void go() });
  return Promise.resolve();
};

const stopping = (tokens: Map<string, Running>) => (sessionId: string): Promise<void> => {
  const running = tokens.get(sessionId);
  if (!running) return Promise.resolve();
  return confirmCancel(sessionId, running?.database ?? null, () => (tokens.get(sessionId) === running ? stop(tokens, sessionId) : Promise.resolve()));
};

const patchSession = (sessionId: string, change: (current: DbSessionState) => Partial<DbSessionState>): void => {
  useDatabaseStore.setState((s) => {
    const current = s.sessions[sessionId];
    return current ? { sessions: { ...s.sessions, [sessionId]: { ...current, ...change(current) } } } : s;
  });
};

const recordTransaction = (sessionId: string, database: string | null, tx: DbTxState): void =>
  patchSession(sessionId, (s) => {
    const key = transactionKey(s, database);
    const { [key]: _, ...rest } = s.transactions;
    return { transactions: tx.open ? { ...rest, [key]: { statements: tx.statements, failed: tx.failed } } : rest };
  });

/** A failed statement can open, abort or end the transaction; a failed generated read (`opens` false) only end or abort it. */
const resyncTransaction = async (sessionId: string, database: string | null, opens = true): Promise<void> => {
  const s = useDatabaseStore.getState().sessions[sessionId];
  if (!s || (!(opens && s.manualCommit) && transactionIn(s, database) === null)) return;
  await dbTransactionState(sessionId, database).then((tx) => recordTransaction(sessionId, database, tx), () => {});
};

/** Entries recorded under the host's own database by its name, before the list named it, move to its key. */
const canonicalTransactions = (transactions: Record<string, DbTransaction>, name: string | null): Record<string, DbTransaction> => {
  if (name === null || !hasOwn(transactions, name)) return transactions;
  const { [name]: named, ...rest } = transactions;
  const own = hasOwn(rest, "") ? rest[""] : null;
  return { ...rest, "": own && own.statements >= named.statements ? own : named };
};

/** Drops the transactions a closed connection rolled back, saying so once unless the user closed it. */
const forgetTransactions = (sessionId: string, keys: readonly string[], announce = true): void => {
  const s = useDatabaseStore.getState().sessions[sessionId];
  const lost = s ? keys.filter((key) => hasOwn(s.transactions, key)) : [];
  if (!s || !lost.length) return;
  patchSession(sessionId, (cur) => ({ transactions: Object.fromEntries(Object.entries(cur.transactions).filter(([key]) => !lost.includes(key))) }));
  if (!announce) return;
  appToast("warning", i18n.t("database.transaction.lost", { database: transactionDatabaseNames([s], lost) }));
};

/** The connection to `database` closed: its open transaction, if any, rolled back with it. */
export const transactionLost = (sessionId: string, database: string | null): void => {
  const s = useDatabaseStore.getState().sessions[sessionId];
  if (s) forgetTransactions(sessionId, [transactionKey(s, database)]);
};

export const useDatabaseStore = create<DatabaseStore>()((set, get) => {
  /** A tab closed meanwhile takes nothing: a late run or apply lands nowhere. */
  const patch = (sessionId: string, tabId: string, change: Partial<DbQueryTab>) =>
    patchSession(sessionId, (current) => ({ tabs: current.tabs.map((t) => (t.id === tabId ? { ...t, ...change } : t)) }));

  const session = (sessionId: string): DbSessionState | undefined => get().sessions[sessionId];
  const tabIn = (sessionId: string, tabId: string) => session(sessionId)?.tabs.find((t) => t.id === tabId);
  const current = (sessionId: string) => {
    const s = session(sessionId);
    return s && activeTab(s);
  };

  const patchActive = (sessionId: string, change: Partial<DbQueryTab>) => {
    const tab = current(sessionId);
    if (tab) patch(sessionId, tab.id, change);
  };

  const runnable = (sessionId: string) => {
    const s = session(sessionId);
    return s && !isBusy(s) && isConnected(sessionId) ? s : undefined;
  };

  const execute = async (
    sessionId: string, database: string | null, sql: string, rowLimit: number, readOnly: boolean, show: (next: DbResult) => void,
    manual?: boolean, generated = false,
  ) => {
    let current: DbResult = { columns: null, rows: [], summary: null };
    const update = (next: DbResult) => {
      current = next;
      show(next);
    };
    const tx = await dbExecute(sessionId, database, sql, rowLimit, (event: DbEvent) => {
      if (event.kind === "begin_result") update({ columns: event.columns, rows: [], summary: null });
      else if (event.kind === "rows") update({ ...current, rows: current.rows.concat(event.rows) });
      else update({ ...current, summary: event.summary });
    }, readOnly, manual, generated);
    return { result: current, tx };
  };

  const showResult = (sessionId: string, tabId: string, sql: string) => (next: DbResult) => {
    if (next.columns || !tabIn(sessionId, tabId)?.result?.columns) patch(sessionId, tabId, { result: next, resultSql: next.columns ? sql : null });
  };

  const record = useDatabaseWorkbenchStore.getState().record;
  const executeLogged = (sessionId: string, tab: DbQueryTab, sql: string, manual: boolean, generated: boolean) => {
    const hostId = session(sessionId)?.hostId;
    const run = async () => {
      const { result, tx } = await execute(sessionId, tab.database, sql, tab.rowLimit, false, showResult(sessionId, tab.id, sql), manual, generated);
      recordTransaction(sessionId, tab.database, tx);
      return result;
    };
    return hostId ? withHistory(record, { hostId, sql }, run, resultOutcome) : run();
  };

  /** Records the transaction `call` leaves; a failure lands in the tab's `runError`. True when it succeeded. */
  const settleTransaction = async (sessionId: string, tabId: string, database: string | null, call: () => Promise<DbTxState>) => {
    try {
      recordTransaction(sessionId, database, await call());
      return true;
    } catch (e) {
      patch(sessionId, tabId, { runError: failed(sessionId, database, e) });
      await resyncTransaction(sessionId, database);
      return false;
    }
  };

  /** The connection runs one thing at a time, so `runs` is by session; the run's state lives on its tab. */
  const tracked = async <T>(
    sessionId: string, tabId: string, database: string | null, owner: RunOwner, change: Partial<DbQueryTab>,
    body: (live: () => boolean) => Promise<T>,
  ) => {
    const token: Running = { database };
    const live = () => runs.get(sessionId) === token;
    runs.set(sessionId, token);
    patch(sessionId, tabId, { runKind: "query", ...change, runStartedAt: Date.now(), runOwner: owner });
    try {
      return await body(live);
    } catch (e) {
      throw failed(sessionId, database, e, !live());
    } finally {
      if (live()) runs.delete(sessionId);
      patch(sessionId, tabId, { runStartedAt: null, runOwner: null, runKind: null });
    }
  };

  /** A tab holds one run at a time: a run asked for while one waits is dropped. */
  const hold = (sessionId: string, tabId: string, retry: () => Promise<void>, prompt: Partial<DbQueryTab>, confirmed: Partial<DbQueryTab> = {}) => {
    if (heldRuns.has(tabId)) return;
    heldRuns.set(tabId, { retry, confirmed });
    patch(sessionId, tabId, prompt);
  };

  /** Holds `retry` behind the discard prompt when changes are staged; true when it did. */
  const asksFirst = (sessionId: string, tabId: string, retry: () => Promise<void>) => {
    const count = changeCount(tabIn(sessionId, tabId)?.edits.current ?? NO_EDITS.current);
    if (count === 0) return false;
    hold(sessionId, tabId, retry, { discardPrompt: count }, { edits: NO_EDITS });
    return true;
  };

  const settle = (sessionId: string, tabId: string, confirm: boolean) => {
    const held = heldRuns.get(tabId);
    heldRuns.delete(tabId);
    patch(sessionId, tabId, { ...(confirm ? held?.confirmed : {}), discardPrompt: null, riskPrompt: null });
    return confirm ? held?.retry : undefined;
  };

  /** `generated`: the app re-runs the result's query; it neither opens nor counts in a transaction. */
  const runStatements = async (sessionId: string, tabId: string, statements: string[], generated = false) => {
    const s = runnable(sessionId);
    const tab = tabIn(sessionId, tabId);
    if (!s || !tab || statements.length === 0 || asksFirst(sessionId, tabId, () => runStatements(sessionId, tabId, statements, generated))) return;
    await tracked(sessionId, tabId, tab.database, "user", NO_RESULT, async (live) => {
      for (const sql of statements) {
        if (!live()) break;
        await executeLogged(sessionId, tab, sql, s.manualCommit, generated);
      }
      const done = tabIn(sessionId, tabId);
      if (done?.result?.columns && done.resultSql && live()) {
        const editSource = done.resultTable ?? await dbEditSource(sessionId, tab.database, done.resultSql).catch(() => null);
        if (live()) patch(sessionId, tabId, { editSource });
      }
    }).catch(async (runError: Error) => {
      patch(sessionId, tabId, { runError });
      await resyncTransaction(sessionId, tab.database, !generated);
    });
  };

  const split = async (sessionId: string, tabId: string, sql: string): Promise<DbStatement[]> => {
    const s = session(sessionId);
    if (!s || !sql.trim()) return [];
    try {
      return await dbStatements(s.engine, sql);
    } catch (e) {
      patch(sessionId, tabId, { runError: toError(e) });
      return [];
    }
  };

  /** Typed statements that drop, empty or rewrite data wait behind the risk prompt. */
  const runTyped = async (sessionId: string, tabId: string, text: string, statements: DbStatement[]) => {
    const sql = statements.map(({ range: [a, b] }) => text.slice(a, b));
    const run = () => runStatements(sessionId, tabId, sql);
    const risky = sql.filter((_, i) => statements[i].risks.length > 0);
    if (!risky.length) return run();
    if (!runnable(sessionId)) return;
    const risks = [...new Set(statements.flatMap((st) => st.risks))];
    hold(sessionId, tabId, run, { riskPrompt: { risks, statements: risky } });
  };

  const runScript = async (sessionId: string, tabId: string, text: string) => {
    await runTyped(sessionId, tabId, text, await split(sessionId, tabId, text));
  };

  /** The active tab's selection, or the statement under its cursor. */
  const cursorTarget = async (sessionId: string, from: number, to: number): Promise<CursorTarget | null> => {
    const tab = current(sessionId);
    if (!tab) return null;
    const { id: tabId, text } = tab;
    if (from !== to) return { tabId, selection: text.slice(Math.min(from, to), Math.max(from, to)) };
    const statements = await split(sessionId, tabId, text);
    const range = statementAt(statements.map((st) => st.range), from);
    const statement = statements.find((st) => st.range === range);
    return statement ? { tabId, text, statement } : null;
  };

  /** A plan is a generated read: it never opens a transaction, and a failure only resyncs one. */
  const explain = async (sessionId: string, tabId: string, sql: string): Promise<void> => {
    const s = runnable(sessionId);
    const tab = tabIn(sessionId, tabId);
    if (!s || !tab || !sql.trim() || asksFirst(sessionId, tabId, () => explain(sessionId, tabId, sql))) return;
    await tracked(sessionId, tabId, tab.database, "user", NO_RESULT, async (live) => {
      const reader = planReader(s.engine);
      const tx = await dbExecute(sessionId, tab.database, sql, PLAN_ROW_LIMIT, reader.onEvent, false, false, true, true);
      recordTransaction(sessionId, tab.database, tx);
      if (live()) patch(sessionId, tabId, { plan: reader.plan() });
    }).catch(async (runError: Error) => {
      patch(sessionId, tabId, { runError });
      await resyncTransaction(sessionId, tab.database, false);
    });
  };

  const addTab = (sessionId: string, init: DbTabInit = {}) => {
    const s = session(sessionId);
    if (!s) return "";
    const active = activeTab(s);
    const database = canonicalDatabase(s, init.database === undefined ? active.database : init.database);
    const tab = freshTab({ rowLimit: active.rowLimit, ...init, database, name: init.name?.trim() || untitledName(s.tabs) });
    patchSession(sessionId, (cur) => ({ tabs: [...cur.tabs, tab], activeTabId: tab.id }));
    return tab.id;
  };

  const selectTab = (sessionId: string, tabId: string) => {
    if (tabIn(sessionId, tabId)) patchSession(sessionId, () => ({ activeTabId: tabId }));
  };

  /** `opened` when there is one, else the active tab when blank, else a new one, holding `init`. */
  const placeTab = (sessionId: string, s: DbSessionState, opened: DbQueryTab | undefined, init: DbTabInit & { name: string }) => {
    if (opened) {
      selectTab(sessionId, opened.id);
      return opened.id;
    }
    const active = activeTab(s);
    const tabId = isBlank(active) ? active.id : addTab(sessionId);
    patch(sessionId, tabId, init);
    return tabId;
  };

  /** A tool's tab never carries an agent's run: closing it disposes the tool and would orphan the run. */
  const agentRunTab = (sessionId: string, s: DbSessionState) => {
    const other = resultsTab(s);
    if (other) return other.id;
    const added = addTab(sessionId);
    selectTab(sessionId, activeTab(s).id);
    return added;
  };

  const stageOn = (sessionId: string, tabId: string, action: EditAction) => {
    const tab = tabIn(sessionId, tabId);
    if (tab && !editLock(tab)) patch(sessionId, tabId, { edits: reduceEdits(tab.edits, action) });
  };

  const previewOn = async (sessionId: string, tabId: string, plan: EditPlan) => {
    const tab = tabIn(sessionId, tabId);
    if (!tab?.result) return [];
    return dbPreviewChanges(sessionId, tab.database, plan.target, toChanges(plan, tab.result.rows, tab.edits.current));
  };

  const tableTab = (sessionId: string, s: DbSessionState, ref: TableRef, name: string | null) =>
    placeTab(sessionId, s, s.tabs.find(showsTable(s, ref, name)), {
      name: ref.table, table: { schema: ref.schema, table: ref.table }, database: canonicalDatabase(s, name),
    });

  const patchBrowse = (sessionId: string, tabId: string, change: Partial<DbBrowse>) => {
    const browse = tabIn(sessionId, tabId)?.browse;
    if (browse) patch(sessionId, tabId, { browse: { ...browse, ...change } });
  };

  const rowsRequest = (
    engine: DatabaseEngine, tab: DbQueryTab, table: TableRef, page: Pick<DbRowsRequest, "primaryKey" | "after" | "offset" | "limit">,
  ): DbRowsRequest => ({ table: tableTarget(engine, table), sort: tab.sort, filter: tab.filter, ...page });

  /** `keep`: the previous walk's columns, kept on a failed first chunk so its headers can still change the sort. */
  const fetchChunk = async (sessionId: string, tabId: string, walk: object, keep: DbColumn[] | null = null) => {
    const s = session(sessionId);
    const tab = tabIn(sessionId, tabId);
    const browse = tab?.browse;
    if (!s || !tab?.table || !browse) return;
    const live = () => walks.get(tabId) === walk;
    const loaded = tab.result?.rows ?? [];
    const request = rowsRequest(s.engine, tab, tab.table, { primaryKey: browse.key, after: browse.after, offset: loaded.length, limit: TABLE_CHUNK_ROWS });
    patchBrowse(sessionId, tabId, { loadingSince: Date.now(), error: null });
    try {
      const chunk = await dbTableRows(sessionId, tab.database, request);
      const now = tabIn(sessionId, tabId);
      if (!live() || !now?.browse) return;
      const columns = loaded.length ? now.result?.columns ?? chunk.columns : chunk.columns;
      patch(sessionId, tabId, {
        result: { columns, rows: loaded.length ? (now.result?.rows ?? loaded).concat(chunk.rows) : chunk.rows, summary: null },
        browse: { ...now.browse, more: chunk.more, after: chunk.after, loadingSince: null },
      });
      if (loaded.length === 0 && !hasFilter(tab.filter)) {
        dbTableCount(sessionId, tab.database, request.table, NO_FILTER, false).then(
          (estimate) => live() && patchBrowse(sessionId, tabId, { estimate }),
          () => {},
        );
      }
    } catch (e) {
      if (!live()) return;
      const error = failed(sessionId, tab.database, e);
      patchBrowse(sessionId, tabId, { loadingSince: null, error: loaded.length ? error : null });
      if (!loaded.length) patch(sessionId, tabId, { runError: error, ...(keep ? { result: { columns: keep, rows: [], summary: null } } : {}) });
      await resyncTransaction(sessionId, tab.database, false);
    }
  };

  /** Starts a new walk from the first row; a chunk still loading for the old one is left to finish and dropped. */
  const loadTableData = async (sessionId: string, tabId: string) => {
    const s = session(sessionId);
    const tab = tabIn(sessionId, tabId);
    if (!s || !tab?.table || !isConnected(sessionId) || asksFirst(sessionId, tabId, () => loadTableData(sessionId, tabId))) return;
    const walk = {};
    walks.set(tabId, walk);
    const keep = tab.result?.columns ?? null;
    patch(sessionId, tabId, {
      ...NO_RESULT,
      resultTable: tab.table,
      editSource: { schema: tab.table.schema, table: tab.table.table },
      browse: { key: [], more: true, after: null, loadingSince: Date.now(), error: null, estimate: null, exact: null },
    });
    await get().loadSchema(sessionId, tab.database);
    const now = session(sessionId);
    if (!now || walks.get(tabId) !== walk) return;
    patchBrowse(sessionId, tabId, { key: primaryKeyOf(schemaOf(now, canonicalDatabase(now, tab.database)).tree, tab.table) });
    await fetchChunk(sessionId, tabId, walk, keep);
  };

  const read = async <T>(sessionId: string, database: string | null, call: () => Promise<T>) => {
    try {
      return { value: await call(), error: null };
    } catch (e) {
      const error = failed(sessionId, database, e);
      await resyncTransaction(sessionId, database, false);
      return { value: null, error };
    }
  };

  const needsReferences = (tab: DbQueryTab) => tab.view === "relations" && !tab.references && !tab.referencesError;

  const loadDetails = async (sessionId: string, tabId: string, force: boolean): Promise<void> => {
    const tab = tabIn(sessionId, tabId);
    if (!tab?.table || tab.detailsLoading || !isConnected(sessionId)) return;
    const { database } = tab;
    const table = tab.table;
    const wantDetails = force || (!tab.details && !tab.detailsError);
    const wantReferences = needsReferences(tab) || (force && tab.view === "relations");
    if (!wantDetails && !wantReferences) return;
    patch(sessionId, tabId, {
      detailsLoading: true,
      ...(wantDetails ? { detailsError: null } : {}),
      ...(wantReferences ? { referencesError: null } : force ? { references: null, referencesError: null } : {}),
    });
    const [details, references] = await Promise.all([
      wantDetails ? read(sessionId, database, () => dbDescribeTable(sessionId, database, table)) : null,
      wantReferences ? read(sessionId, database, () => dbTableReferences(sessionId, database, table)) : null,
    ]);
    patch(sessionId, tabId, {
      detailsLoading: false,
      ...(details && (details.error ? { detailsError: details.error } : { details: details.value })),
      ...(references && (references.error ? { referencesError: references.error } : { references: references.value })),
    });
    const now = tabIn(sessionId, tabId);
    if (now && needsReferences(now)) await loadDetails(sessionId, tabId, false);
  };

  const showView = async (sessionId: string, tabId: string, view: DbTableView) => {
    patch(sessionId, tabId, { view });
    await loadView(sessionId, tabId, false);
  };

  const loadView = async (sessionId: string, tabId: string, force: boolean) => {
    const tab = tabIn(sessionId, tabId);
    if (!tab?.table) return;
    if (tab.view !== "data") {
      await Promise.all([loadDetails(sessionId, tabId, force), get().loadSchema(sessionId, tab.database)]);
    } else {
      if (force || (!tab.result && !tab.runError && !tab.browse)) await loadTableData(sessionId, tabId);
      await loadDetails(sessionId, tabId, false);
    }
  };

  const remember = (s: DbSessionState, key: DbObjectKey) => {
    const { hostId } = s;
    if (hostId) bestEffort(() => useDatabaseWorkbenchStore.getState().recordRecent(hostId, key));
  };

  return {
    sessions: {},

    ensure: (sessionId, engine) => {
      if (session(sessionId)) return;
      const hostId = useSessionStore.getState().sessions.find((x) => x.id === sessionId)?.connectionId ?? null;
      const saved = hostId ? useDatabaseWorkbenchStore.getState().drafts[hostId] : undefined;
      const fresh = freshSession(engine, hostId, saved, hostId ? takenTabs(hostId) : new Set());
      ownedTabs.set(sessionId, new Set(fresh.tabs.map((t) => t.id)));
      set((s) => ({ sessions: { ...s.sessions, [sessionId]: fresh } }));
    },

    close: async (sessionId) => {
      flushDrafts(sessionId);
      runs.delete(sessionId);
      tableExports.delete(sessionId);
      listings.delete(sessionId);
      for (const k of schemaLoads.keys()) if (k.startsWith(schemaLoadKey(sessionId, ""))) schemaLoads.delete(k);
      for (const tab of session(sessionId)?.tabs ?? []) {
        heldRuns.delete(tab.id);
        walks.delete(tab.id);
        void disposeTool(tab);
      }
      set((s) => {
        const { [sessionId]: _, ...rest } = s.sessions;
        return { sessions: rest };
      });
      await dbClose(sessionId).catch(() => {});
    },

    addTab,
    selectTab,

    openSavedQuery: (sessionId, query) => {
      const linked = session(sessionId)?.tabs.find((t) => t.savedQueryId === query.id);
      if (linked) selectTab(sessionId, linked.id);
      else addTab(sessionId, { name: query.name, text: savedQuerySql(query), savedQueryId: query.id, database: savedQueryDatabase(query) });
    },

    updateTab: (sessionId, tabId, { name, ...change }) => {
      const tab = tabIn(sessionId, tabId);
      if (!tab) return;
      const trimmed = name?.trim();
      const given = Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)) as Partial<DbQueryTab>;
      const moved = !!given.table && (!tab.table || tableKey(null, given.table) !== tableKey(null, tab.table));
      if (moved) walks.delete(tabId);
      patch(sessionId, tabId, { ...given, ...(moved ? { ...NO_RESULT, ...NO_DETAILS, browse: null } : {}), ...(trimmed ? { name: trimmed } : {}) });
    },

    closeTab: async (sessionId, tabId) => {
      const close = async () => {
        const s = session(sessionId);
        const tab = tabIn(sessionId, tabId);
        if (!s || !tab) return;
        heldRuns.delete(tabId);
        walks.delete(tabId);
        const index = s.tabs.indexOf(tab);
        const rest = s.tabs.filter((t) => t.id !== tabId);
        const tabs = rest.length ? rest : [freshTab({ name: untitledName([]), rowLimit: tab.rowLimit, database: tab.database })];
        const activeTabId = s.activeTabId === tabId ? tabs[Math.min(index, tabs.length - 1)].id : s.activeTabId;
        patchSession(sessionId, () => ({ tabs, activeTabId }));
        if (queryRun(tab)) await stop(runs, sessionId);
        await disposeTool(tab);
      };
      const tab = tabIn(sessionId, tabId);
      await (tab && queryRun(tab) ? confirmCancel(sessionId, runs.get(sessionId)?.database ?? tab.database, close) : close());
    },

    setText: (sessionId, text, tabId) => (tabId ? patch(sessionId, tabId, { text }) : patchActive(sessionId, { text })),

    setRowLimit: (sessionId, rowLimit) => patchActive(sessionId, { rowLimit }),
    setResultsFilter: (sessionId, resultsFilter) => patchActive(sessionId, { resultsFilter }),
    dismissRunError: (sessionId) => patchActive(sessionId, { runError: null }),
    dismissDetailsError: (sessionId) => patchActive(sessionId, { detailsError: null, referencesError: null }),

    loadDatabases: (sessionId, force = false) => {
      const s = session(sessionId);
      const pending = listings.get(sessionId);
      if (pending) return pending;
      if (!s || (s.databases && !force) || !isConnected(sessionId)) return Promise.resolve();
      const listing = dbDatabases(sessionId).then(
        (databases) => patchSession(sessionId, (cur) => ({
          databases, databasesError: null, transactions: canonicalTransactions(cur.transactions, databases.default),
        })),
        (e: unknown) => patchSession(sessionId, () => ({ databasesError: failed(sessionId, null, e) })),
      ).finally(() => listings.delete(sessionId));
      listings.set(sessionId, listing);
      return listing;
    },

    loadSchema: async (sessionId, name, force = false) => {
      const s = session(sessionId);
      if (!s) return;
      const database = canonicalDatabase(s, name);
      const known = schemaOf(s, database);
      const key = dbKey(database);
      const loadKey = schemaLoadKey(sessionId, key);
      if (known.loading) return schemaLoads.get(loadKey);
      if ((known.tree && !force) || (database === null && !hasOwnSchema(s)) || !isConnected(sessionId)) return;
      const put = (change: Partial<DbSchemaState>) =>
        patchSession(sessionId, (cur) => ({ schemas: { ...cur.schemas, [key]: { ...schemaOf(cur, database), ...change } } }));
      put({ loading: true, error: null });
      const load = (async () => {
        try {
          put({ tree: await dbSchema(sessionId, database), loading: false });
        } catch (e) {
          put({ error: failed(sessionId, database, e), loading: false });
        } finally {
          schemaLoads.delete(loadKey);
        }
      })();
      schemaLoads.set(loadKey, load);
      await load;
    },

    loadTableDetails: async (sessionId, database, ref) => {
      const s = session(sessionId);
      if (!s || !isConnected(sessionId)) return;
      const key = tableDetailsKey(s, database, ref);
      const known = s.tableDetails[key];
      if (known?.loading || known?.details) return;
      const pending: DbTableDetailsState = { details: null, error: null, loading: true };
      patchSession(sessionId, (cur) => ({ tableDetails: { ...cur.tableDetails, [key]: pending } }));
      const { value: details, error } = await read(sessionId, database, () => dbDescribeTable(sessionId, database, ref));
      patchSession(sessionId, (cur) =>
        cur.tableDetails[key] === pending ? { tableDetails: { ...cur.tableDetails, [key]: { details, error, loading: false } } } : {});
    },

    loadObjectNames: async (sessionId, names) => {
      const start = session(sessionId);
      if (!start || !isConnected(sessionId)) return;
      const kept = start.nameSearch.some((database) => objectsLoading(start, database)) ? start.nameSearch : [];
      const wanted = names.map((name) => canonicalDatabase(start, name)).filter((database) => !kept.includes(database));
      patchSession(sessionId, () => ({ nameSearch: [...kept, ...wanted] }));
      for (const name of names) {
        const s = session(sessionId);
        if (!s || !isConnected(sessionId)) return;
        const database = canonicalDatabase(s, name);
        const key = dbKey(database);
        if (objectTree(s, database) || objectsLoading(s, database) || (database === null && !hasOwnSchema(s))) continue;
        const pending: DbSchemaState = { tree: null, loading: true, error: null };
        patchSession(sessionId, (cur) => ({ objectNames: { ...cur.objectNames, [key]: pending } }));
        let outcome: DbSchemaState;
        try {
          outcome = { tree: await dbObjectNames(sessionId, database), loading: false, error: null };
        } catch (e) {
          outcome = { tree: null, loading: false, error: failed(sessionId, database, e) };
        }
        patchSession(sessionId, (cur) => (cur.objectNames[key] === pending ? { objectNames: { ...cur.objectNames, [key]: outcome } } : {}));
      }
    },

    openDefinition: async (sessionId, database, object) => {
      const s = session(sessionId);
      if (!s) return;
      remember(s, refKey(object, canonicalDatabase(s, database)));
      const name = signature(object);
      try {
        addTab(sessionId, { name, text: await dbObjectDefinition(sessionId, database, object), database });
      } catch (e) {
        patch(sessionId, addTab(sessionId, { name, database }), { runError: failed(sessionId, database, e) });
        await resyncTransaction(sessionId, database, false);
      }
    },

    loadWorkspace: async (sessionId) => {
      await get().loadDatabases(sessionId);
      const s = session(sessionId);
      if (!s) return;
      const wanted = new Set([null, activeDatabase(s)]);
      await Promise.all([...wanted].map((database) => get().loadSchema(sessionId, database)));
    },

    reloadSchemas: async (sessionId, open = []) => {
      await get().loadDatabases(sessionId, true);
      const s = session(sessionId);
      if (!s) return;
      patchSession(sessionId, () => ({ tableDetails: {}, objectNames: {}, nameSearch: [] }));
      const wanted = new Set([...Object.keys(s.schemas).map((key) => key || null), ...open.map((name) => canonicalDatabase(s, name))]);
      await Promise.all([...(wanted.size ? wanted : [null])].map((database) => get().loadSchema(sessionId, database, true)));
    },

    setTabDatabase: (sessionId, tabId, name) => {
      const s = session(sessionId);
      const tab = tabIn(sessionId, tabId);
      if (!s || !tab || tab.table || tab.tool || closeGuard(tab)) return false;
      const database = canonicalDatabase(s, name);
      if (tab.database !== database) patch(sessionId, tabId, { ...NO_RESULT, ...NO_DETAILS, database });
      return true;
    },

    run: (sessionId, statementSql) => get().runAll(sessionId, statementSql),

    runAll: async (sessionId, sql) => {
      const tab = current(sessionId);
      if (tab) await runScript(sessionId, tab.id, sql ?? tab.text);
    },

    runAtCursor: async (sessionId, from, to = from) => {
      const target = await cursorTarget(sessionId, from, to);
      if (!target) return;
      if ("selection" in target) await runScript(sessionId, target.tabId, target.selection);
      else await runTyped(sessionId, target.tabId, target.text, [target.statement]);
    },

    explainAtCursor: async (sessionId, from, to = from) => {
      const target = await cursorTarget(sessionId, from, to);
      if (!target) return;
      await explain(sessionId, target.tabId, "selection" in target ? target.selection : target.text.slice(...target.statement.range));
    },

    formatQuery: async (sessionId) => {
      const s = session(sessionId);
      const tab = s && activeTab(s);
      if (!s || !tab) return;
      try {
        const format = await sqlFormatter(s.engine);
        editInEditor(tab.id, (doc, { from, to }) => {
          const [start, end] = from === to ? [0, doc.length] : [Math.min(from, to), Math.max(from, to)];
          return { from: start, to: end, insert: format(doc.slice(start, end)) };
        });
      } catch (e) {
        const error = toError(e).message;
        patch(sessionId, tab.id, { runError: new Error(i18n.t("database.workspace.toolbar.formatFailed", { error })) });
      }
    },

    openTool: (sessionId, kind, init = {}) => {
      const s = session(sessionId);
      if (!s) return;
      const table = init.table ? { schema: init.table.schema, table: init.table.table } : null;
      const database = serverWide(kind) ? null : canonicalDatabase(s, init.database === undefined ? activeTab(s).database : init.database);
      const tool = { kind, table, schema: init.schema ?? null };
      const key = toolKey(database, tool);
      const opened = s.tabs.find((t) => t.tool && toolKey(canonicalDatabase(s, t.database), t.tool) === key);
      placeTab(sessionId, s, opened, { name: toolTabName(kind, table), tool, database });
    },

    openTable: async (sessionId, ref, view = "data", database = null, known) => {
      const s = session(sessionId);
      if (!s) return;
      const canonical = canonicalDatabase(s, database);
      const kind = known ?? tableKind(s, canonical, ref) ?? "table";
      remember(s, tableObjectKey(ref, kind, canonical));
      await showView(sessionId, tableTab(sessionId, s, ref, database), view);
    },

    setTableView: async (sessionId, view) => {
      const tab = current(sessionId);
      if (tab?.table) await showView(sessionId, tab.id, view);
    },

    loadTableView: async (sessionId, force = false) => {
      const tab = current(sessionId);
      if (tab) await loadView(sessionId, tab.id, force);
    },

    loadMoreRows: async (sessionId, tabId, retry = false) => {
      const tab = tabIn(sessionId, tabId);
      const browse = tab?.browse;
      const walk = walks.get(tabId);
      if (!tab?.result?.columns || !browse || !walk || !browse.more || browse.loadingSince !== null || atRowCap(tab)) return;
      if ((browse.error && !retry) || !isConnected(sessionId)) return;
      await fetchChunk(sessionId, tabId, walk);
    },

    setTableBrowse: async (sessionId, change) => {
      const tab = current(sessionId);
      if (!tab?.table || !isConnected(sessionId) || asksFirst(sessionId, tab.id, () => get().setTableBrowse(sessionId, change))) return;
      patch(sessionId, tab.id, change);
      await loadTableData(sessionId, tab.id);
    },

    countRows: async (sessionId) => {
      const s = runnable(sessionId);
      const tab = s && activeTab(s);
      if (!s || !tab?.table || !tab.browse) return;
      const name = tableTarget(s.engine, tab.table);
      const walk = walks.get(tab.id);
      await tracked(sessionId, tab.id, tab.database, "user", { runKind: "count" }, async (live) => {
        const exact = await dbTableCount(sessionId, tab.database, name, tab.filter, true);
        if (live() && walks.get(tab.id) === walk) patchBrowse(sessionId, tab.id, { exact });
      }).catch(async (runError: Error) => {
        patch(sessionId, tab.id, { runError });
        await resyncTransaction(sessionId, tab.database, false);
      });
    },

    openTableAsQuery: async (sessionId) => {
      const s = session(sessionId);
      const tab = s && activeTab(s);
      const table = tab?.table;
      if (!s || !tab || !table) return;
      const { database, rowLimit } = tab;
      try {
        const text = await dbTableQueryText(sessionId, database, rowsRequest(s.engine, tab, table, { primaryKey: tab.browse?.key ?? [], after: null, offset: 0, limit: rowLimit }));
        addTab(sessionId, { name: table.table, text, rowLimit, database });
      } catch (e) {
        patch(sessionId, tab.id, { runError: failed(sessionId, database, e) });
      }
    },

    cancel: stopping(runs),

    runAgent: (sessionId, engine, sql, rowLimit, database) => {
      get().ensure(sessionId, engine);
      const s = runnable(sessionId);
      if (!s) return Promise.reject(new Error("the database tab is busy with another query or export; try again once it finishes"));
      const target = canonicalDatabase(s, database);
      return tracked(sessionId, agentRunTab(sessionId, s), target, "agent", {}, async () => (await execute(sessionId, target, sql, rowLimit, true, () => {})).result);
    },

    cancelAgentRun: async (sessionId) => {
      const s = session(sessionId);
      if (!s || !isBusy(s)) return false;
      if (!s.tabs.some((t) => t.runOwner === "agent")) throw new Error("That query was started by the user; only the user can cancel it");
      if (cancelRollsBack(s, runs.get(sessionId)?.database ?? null).length) {
        throw new Error("Cancelling would close the connection and roll back the user's open transaction; wait for the query to finish");
      }
      await stop(runs, sessionId);
      return true;
    },

    draft: (sessionId, engine, sql, mode, { newTab = false, tabName, database } = {}) => {
      get().ensure(sessionId, engine);
      const into = newTab || database !== undefined ? null : current(sessionId)!;
      const tabId = into && isQueryTab(into) ? into.id : addTab(sessionId, { name: tabName, database: database ?? null });
      if (into && tabId === into.id && tabName) get().updateTab(sessionId, tabId, { name: tabName });
      const placed = editInEditor(tabId, (doc, cursor) => draftChange(doc, cursor, sql, mode));
      const tab = tabIn(sessionId, tabId);
      if (!placed) {
        const base = tab?.pendingDraft ?? tab?.text ?? "";
        patch(sessionId, tabId, { pendingDraft: applyDraft(base, draftChange(base, { from: base.length, to: base.length }, sql, mode)) });
      }
      return { tabId, tabName: tab?.name ?? "", placed };
    },

    placePendingDraft: (sessionId, tabId) => {
      const pending = tabIn(sessionId, tabId)?.pendingDraft;
      if (pending == null) return;
      if (editInEditor(tabId, (doc) => ({ from: 0, to: doc.length, insert: pending }))) patch(sessionId, tabId, { pendingDraft: null });
    },

    exportResults: async (sessionId, format) => {
      const s = session(sessionId);
      const tab = s && resultsTab(s);
      const columns = tab?.result?.columns;
      if (!s || !tab?.result || !columns) return;
      const { resultTable } = tab;
      const { rows } = await get().completeRows(sessionId, tab.id, tab.result.rows.map((_, i) => i));
      const title = resultTable?.table ?? RESULTS_TABLE;
      const fileName = exportFileName(title, format);
      if (isBackendResultFormat(format)) {
        await saveFileVia(fileName, async (path) => warnCut((await dbExportResults(s.engine, title, columns, rows, format, path)).cutCells));
        return;
      }
      const table = insertTarget(s.engine, resultTable);
      await exportTextFile(fileName, formatResults(format, { engine: s.engine, table, columns, rows }));
    },

    exportTable: async (sessionId, ref, format, database) => {
      const s = runnable(sessionId);
      if (!s) return;
      const target = tableTarget(s.engine, ref);
      const progress = (tableExport: DbTableExport | null) => patchSession(sessionId, () => ({ tableExport }));
      await saveFileVia(exportFileName(ref.table, format), async (path) => {
        if (!runnable(sessionId)) return false;
        const token: Running = { database };
        tableExports.set(sessionId, token);
        const onRows = (rows: number) => {
          if (tableExports.get(sessionId) === token) progress({ table: ref.table, rows });
        };
        onRows(0);
        try {
          warnCut((await dbExportTable(sessionId, database, target, format, path, onRows)).cutCells);
          return true;
        } catch (e) {
          const cancelled = tableExports.get(sessionId) !== token;
          const error = failed(sessionId, database, e, cancelled);
          if (cancelled) return false;
          throw error;
        } finally {
          if (tableExports.get(sessionId) === token) tableExports.delete(sessionId);
          progress(null);
        }
      });
    },

    cancelExport: stopping(tableExports),

    completeRows: async (sessionId, tabId, indices) => {
      const tab = tabIn(sessionId, tabId);
      const result = tab?.result;
      const columns = result?.columns;
      if (!tab?.table || !result || !columns) return { rows: result?.rows ?? [], partial: false, stale: false };
      const wanted = indices.filter((i) => result.rows[i]?.some((v) => v.t === "text_preview"));
      if (!wanted.length) return { rows: result.rows, partial: false, stale: false };
      const key = tab.browse?.key ?? [];
      const keyAt = key.map((name) => columns.findIndex((c) => c.name === name));
      if (!key.length || keyAt.some((c) => c < 0)) return { rows: result.rows, partial: true, stale: false };
      const walk = walks.get(tabId);
      const target = { schema: tab.table.schema, table: tab.table.table, primaryKey: key };
      const keyOf = (row: DbValue[]) => Object.fromEntries(key.map((name, k) => [name, valueText(row[keyAt[k]])]));
      const whole = new Map<number, DbValue[]>();
      let partial = false;
      for (const [c, column] of columns.entries()) {
        const at = wanted.filter((i) => result.rows[i][c].t === "text_preview");
        if (!at.length) continue;
        const values = await dbTableValues(sessionId, tab.database, target, column.name, at.map((i) => keyOf(result.rows[i])));
        at.forEach((i, n) => {
          const value = values[n];
          if (!value) {
            partial = true;
            return;
          }
          const row = whole.get(i) ?? [...result.rows[i]];
          row[c] = value;
          whole.set(i, row);
        });
      }
      const rows = result.rows.map((row, i) => whole.get(i) ?? row);
      const now = tabIn(sessionId, tabId)?.result;
      if (!now || walks.get(tabId) !== walk) return { rows, partial, stale: true };
      if (whole.size) patch(sessionId, tabId, { result: { ...now, rows: now.rows.map((row, i) => (row === result.rows[i] ? whole.get(i) ?? row : row)) } });
      return { rows, partial, stale: false };
    },

    stage: (sessionId, action) => {
      const tab = current(sessionId);
      if (tab) stageOn(sessionId, tab.id, action);
    },

    stageRequested: async (sessionId, changes, readOnly) => {
      const s = session(sessionId);
      const tab = s && resultsTab(s);
      const columns = tab?.result?.columns ?? null;
      const planned = s && tab ? editPlan(s.engine, schemaOf(s, tab.database).tree, tab.editSource, columns, readOnly) : "noTable";
      const blocked = blockedKey(tab ? editLock(tab) : null, planned);
      if (blocked || !tab?.result || !columns || !isPlan(planned)) {
        throw new Error(i18n.t(blocked ?? "database.workspace.edit.blocked.noTable", { lng: "en" }));
      }
      const requested = requestedEdits(planned, columns, tab.result.rows, tab.edits.current, changes);
      if ("errors" in requested) throw new Error(requested.errors.join("; "));
      stageOn(sessionId, tab.id, { type: "batch", actions: requested.actions });
      const staged = { insert: 0, update: 0, delete: 0 };
      for (const change of changes) staged[change.kind] += 1;
      return {
        table: { schema: planned.target.schema, name: planned.target.table },
        staged,
        pending: changeCount(tabIn(sessionId, tab.id)?.edits.current ?? NO_EDITS.current),
        ...(await previewOn(sessionId, tab.id, planned).then(
          (statements) => ({ statements }),
          (e: unknown) => ({ statements: [], previewError: toError(e).message }),
        )),
      };
    },

    previewChanges: async (sessionId, plan) => {
      const tab = current(sessionId);
      return tab ? previewOn(sessionId, tab.id, plan) : [];
    },

    applyChanges: async (sessionId, plan) => {
      const s = runnable(sessionId);
      const tab = s && activeTab(s);
      const changes = tab && tab.result ? toChanges(plan, tab.result.rows, tab.edits.current) : [];
      if (!s || !tab || tab.applying || changes.length === 0) return false;
      patch(sessionId, tab.id, { applying: true, runError: null });
      const applied = await settleTransaction(sessionId, tab.id, tab.database, () => dbApplyChanges(sessionId, tab.database, plan.target, changes, s.manualCommit));
      patch(sessionId, tab.id, applied ? { applying: false, edits: NO_EDITS } : { applying: false });
      if (!applied) return false;
      if (tab.table) await loadTableData(sessionId, tab.id);
      else if (tab.resultSql) await runStatements(sessionId, tab.id, [tab.resultSql], true);
      return true;
    },

    confirmHeld: async (sessionId, tabId) => {
      if (runnable(sessionId)) await settle(sessionId, tabId, true)?.();
    },

    cancelHeld: (sessionId, tabId) => {
      settle(sessionId, tabId, false);
    },

    setManualCommit: (sessionId, on) => patchSession(sessionId, (s) => (on || !openTransactionCount(s) ? { manualCommit: on } : {})),

    endTransaction: async (sessionId, commit) => {
      const s = runnable(sessionId);
      if (!s) return;
      const { id, database } = activeTab(s);
      patchSession(sessionId, () => ({ ending: commit ? "commit" : "rollback" }));
      await settleTransaction(sessionId, id, database, () => dbEndTransaction(sessionId, database, commit));
      patchSession(sessionId, () => ({ ending: null }));
    },

    setToolRunning: (sessionId, tabId, running) =>
      patch(sessionId, tabId, running ? { runStartedAt: Date.now(), runOwner: "user" } : { runStartedAt: null, runOwner: null }),

    setToolTable: (sessionId, tabId, table) => {
      const tab = tabIn(sessionId, tabId);
      if (!tab?.tool) return;
      const tool = tab.tool;
      const generated = tab.name === toolTabName(tool.kind, tool.table);
      patch(sessionId, tabId, { tool: { ...tool, table }, ...(generated ? { name: toolTabName(tool.kind, table) } : {}) });
    },

    setToolOptions: (sessionId, tabId, options) => {
      const tool = tabIn(sessionId, tabId)?.tool;
      if (tool) patch(sessionId, tabId, { tool: { ...tool, ...options } });
    },

    reloadTable: async (sessionId, ref, database) => {
      const s = session(sessionId);
      if (!s) return;
      const cached = tableDetailsKey(s, database, ref);
      patchSession(sessionId, (cur) => ({ tableDetails: Object.fromEntries(Object.entries(cur.tableDetails).filter(([key]) => key !== cached)) }));
      await get().loadSchema(sessionId, database, true);
      await Promise.all(s.tabs.filter(showsTable(s, ref, database)).map((t) => loadView(sessionId, t.id, true)));
    },
  };
});

useDatabaseStore.subscribe((state, prev) => {
  for (const id of Object.keys(prev.sessions)) {
    if (state.sessions[id]) continue;
    ownedTabs.delete(id);
    unsavedSessions.delete(id);
  }
  let changed = false;
  for (const [id, s] of Object.entries(state.sessions)) {
    const before = prev.sessions[id];
    if (!s.hostId || (s.tabs === before?.tabs && s.activeTabId === before.activeTabId)) continue;
    const owned = ownedTabs.get(id);
    for (const t of s.tabs) owned?.add(t.id);
    unsavedSessions.add(id);
    changed = true;
  }
  if (!changed) return;
  if (draftSaveTimer) clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(() => flushDrafts(), DRAFT_SAVE_DELAY_MS);
});

export function watchSessionConnections(): () => void {
  return useSessionStore.subscribe(({ sessions }) => {
    for (const [id, s] of Object.entries(useDatabaseStore.getState().sessions)) {
      const row = sessions.find((x) => x.id === id);
      if (openTransactionCount(s) && row?.status !== "connected") forgetTransactions(id, Object.keys(s.transactions), row !== undefined);
    }
  });
}

if (typeof window !== "undefined") window.addEventListener("pagehide", () => flushDrafts());

export function useDbSession(sessionId: string): DbSessionState | undefined {
  return useDatabaseStore((s) => s.sessions[sessionId]);
}

const useDbStatus = (sessionId: string) => useSessionStore((s) => connectionStatus(s.sessions, sessionId));

export const useDbConnected = (sessionId: string) => useDbStatus(sessionId) === "connected";

export function useWorkspaceSession(sessionId: string, engine: DatabaseEngine) {
  const ensure = useDatabaseStore((s) => s.ensure);
  const loadWorkspace = useDatabaseStore((s) => s.loadWorkspace);
  const session = useDbSession(sessionId);
  const status = useDbStatus(sessionId);
  const connected = status === "connected";
  const exists = !!session;
  const tab = session && activeTab(session);
  const database = tab?.database ?? null;
  const tableView = session && tab?.table ? [tab.id, tab.view, !!tab.result, !!tab.details, isBusy(session)].join("|") : null;
  const loadTableView = useDatabaseStore((s) => s.loadTableView);
  useEffect(() => ensure(sessionId, engine), [ensure, sessionId, engine]);
  useEffect(() => {
    if (connected && exists) void loadWorkspace(sessionId);
  }, [connected, exists, database, loadWorkspace, sessionId]);
  useEffect(() => {
    if (connected && tableView) void loadTableView(sessionId);
  }, [connected, tableView, loadTableView, sessionId]);
  return { session, status, connected };
}
