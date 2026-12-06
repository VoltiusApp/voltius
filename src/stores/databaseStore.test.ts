// @vitest-environment jsdom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbColumnNode, DbEvent, DbIncomingKey, DbRowFilter, DbRowsChunk, DbRisk, DbRowsRequest, DbSchemaTree, DbTxState, DbValue } from "@/services/database";
import type { TerminalSession } from "@/types";

const db = vi.hoisted(() => ({
  dbExecute: vi.fn().mockResolvedValue({ open: false, statements: 0, failed: false }),
  dbStatements: vi.fn(),
  dbSchema: vi.fn(),
  dbDatabases: vi.fn(),
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
  dbExportTable: vi.fn(async (..._args: unknown[]) => ({ rows: 0, cutCells: 0 })),
  dbExportResults: vi.fn(async (..._args: unknown[]) => ({ rows: 0, cutCells: 0 })),
  dbEditSource: vi.fn(async () => null),
  dbApplyChanges: vi.fn(async (): Promise<DbTxState> => ({ open: false, statements: 0, failed: false })),
  dbEndTransaction: vi.fn(async (): Promise<DbTxState> => ({ open: false, statements: 0, failed: false })),
  dbTransactionState: vi.fn(async (): Promise<DbTxState> => ({ open: false, statements: 0, failed: false })),
  dbPreviewChanges: vi.fn(async () => []),
  dbDescribeTable: vi.fn(),
  dbObjectDefinition: vi.fn(),
  dbObjectNames: vi.fn(),
  dbTableRows: vi.fn(),
  dbTableCount: vi.fn(async (): Promise<number | null> => null),
  dbTableQueryText: vi.fn(async (): Promise<string> => ""),
  dbTableReferences: vi.fn(async (): Promise<DbIncomingKey[]> => []),
  dbTableValues: vi.fn(),
}));
vi.mock("@/services/database", () => db);
const files = vi.hoisted(() => ({
  exportTextFile: vi.fn(async () => true),
  saveFileVia: vi.fn(async (_name: string, write: (path: string) => Promise<unknown>) => (await write("/tmp/out")) !== false),
}));
vi.mock("@/services/saveFile", () => files);
const appToast = vi.hoisted(() => vi.fn());
vi.mock("@/services/appToast", () => ({ appToast }));

import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
import { registerSqlEditor } from "@/lib/database/sqlEditors";
import {
  activeTab, activeTransaction, activityOf, atRowCap, closeGuard, flushDrafts, isBusy, isRunning, nextSort, openTransactionCount, schemaOf, tableDetailsKey,
  tabSummaries, transactionLocks, transactionNames, useDatabaseStore, watchSessionConnections, type DbQueryTab, type DbSessionState,
} from "./databaseStore";
import { useTransactionCloseStore } from "./transactionCloseStore";
import { pickDraft, useDatabaseWorkbenchStore, type DbTabDraft } from "./databaseWorkbenchStore";
import { useDatabaseImportStore } from "./databaseImportStore";
import { useToggleSettingsStore } from "./toggleSettingsStore";
import { NO_EDITS, changeCount } from "@/lib/database/editing";
import { NO_FILTER } from "@/lib/database/filters";
import { loadedSchemas, schemaNode, tableNode } from "@/lib/database/schemaTestFixtures";
import { useSessionStore } from "./sessionStore";
import { BackendError } from "@/services/backendErrors";
import { formatList } from "@/utils/localeFormat";
import i18n from "@/i18n";

const ID = "s1";
const store = () => useDatabaseStore.getState();
const session = () => store().sessions[ID];
const state = () => activeTab(session());
const setSession = (change: Partial<DbSessionState>) =>
  useDatabaseStore.setState((s) => ({ sessions: { ...s.sessions, [ID]: { ...s.sessions[ID], ...change } } }));
const tab = (status: TerminalSession["status"]) =>
  useSessionStore.setState({ sessions: [{ id: ID, connectionId: "c1", connectionName: "db", status, type: "database" }] });

const selectOne = (value: number): DbEvent[] => [
  { kind: "begin_result", columns: [{ name: "n", type_name: "int4" }] },
  { kind: "rows", rows: [[{ t: "int", v: value }]] },
  { kind: "done", summary: { rows_affected: null, truncated: false, elapsed_ms: 3 } },
];
const closed = () => new BackendError("db-closed", "session closed");
const split = (...ranges: [number, number][]) => ranges.map((range) => ({ range, risks: [] as DbRisk[] }));
const tabState = () => useSessionStore.getState().sessions[0];
const NO_TX: DbTxState = { open: false, statements: 0, failed: false };
const updated = { rows_affected: 2, truncated: false, elapsed_ms: 1 };
const update: DbEvent[] = [{ kind: "done", summary: updated }];

const hold = () => {
  let release = () => {};
  db.dbExecute.mockImplementationOnce(async (_id: string, _db: string | null, _sql: string, _limit: number, onEvent: (e: DbEvent) => void) => {
    await new Promise<void>((done) => { release = done; });
    selectOne(5).forEach(onEvent);
    return NO_TX;
  });
  return () => release();
};

const chunk = (values: number[], more = false, after: (string | null)[] | null = null): DbRowsChunk =>
  ({ columns: [{ name: "n", type_name: "int4" }], rows: values.map((v) => [{ t: "int", v }]), more, after });

/** Each table's one row, by `schema.table`. */
function tables(rows: Record<string, number>) {
  db.dbTableRows.mockImplementation(async (_id: string, _db: string | null, req: DbRowsRequest) => chunk([rows[`${req.table.schema}.${req.table.table}`]]));
}

const rowsRequest = (call: number) => db.dbTableRows.mock.calls[call][2] as DbRowsRequest;

function scripted(outcomes: Record<string, DbEvent[] | Error>) {
  db.dbExecute.mockImplementation(async (_id: string, _db: string | null, sql: string, _limit: number, onEvent: (e: DbEvent) => void) => {
    const outcome = outcomes[sql];
    if (outcome instanceof Error) throw outcome;
    outcome.forEach(onEvent);
    return NO_TX;
  });
}

let stopWatching = (): void => {};
beforeAll(() => {
  stopWatching = watchSessionConnections();
});
afterAll(() => stopWatching());

/** A run starts after its statements are split and checked. */
const started = () => vi.waitFor(() => expect(isRunning(state())).toBe(true));
const whole = async (_engine: string, sql: string) => (sql.trim() ? split([0, sql.length]) : []);

beforeEach(() => {
  vi.clearAllMocks();
  db.dbStatements.mockImplementation(whole);
  useTransactionCloseStore.setState({ pending: null, quit: false, cancel: null });
  useDatabaseWorkbenchStore.setState({ drafts: {}, history: [], objects: {} });
  useToggleSettingsStore.setState({ values: {} });
  useDatabaseStore.setState({ sessions: {} });
  tab("connected");
  store().ensure(ID, "postgres");
});

describe("databaseStore", () => {
  it("collects one result set from the event channel", async () => {
    scripted({ "SELECT 1": selectOne(1) });
    await store().run(ID, "SELECT 1");
    expect(state().result).toEqual({
      columns: [{ name: "n", type_name: "int4" }],
      rows: [[{ t: "int", v: 1 }]],
      summary: { rows_affected: null, truncated: false, elapsed_ms: 3 },
    });
    expect(state().runStartedAt).toBeNull();
    expect(db.dbExecute).toHaveBeenCalledWith(ID, null, "SELECT 1", 1000, expect.any(Function), false, false, false);
  });

  it("runs every statement in order and keeps the last result set over a later write", async () => {
    const sql = "SELECT 1; SELECT 2; UPDATE t SET a = 1";
    db.dbStatements.mockResolvedValue(split([0, 8], [10, 18], [20, 38]));
    scripted({ "SELECT 1": selectOne(1), "SELECT 2": selectOne(2), "UPDATE t SET a = 1": update });
    await store().runAll(ID, sql);
    expect(db.dbExecute.mock.calls.map((c) => c[2])).toEqual(["SELECT 1", "SELECT 2", "UPDATE t SET a = 1"]);
    expect(state().result?.rows).toEqual([[{ t: "int", v: 2 }]]);
  });

  it("shows a write's outcome when no statement returned rows", async () => {
    scripted({ "UPDATE t SET a = 1": update });
    await store().run(ID, "UPDATE t SET a = 1");
    expect(state().result).toEqual({ columns: null, rows: [], summary: updated });
  });

  it("stops at the first failing statement", async () => {
    const sql = "SELECT 1; BAD; SELECT 2";
    db.dbStatements.mockResolvedValue(split([0, 8], [10, 13], [15, 23]));
    scripted({ "SELECT 1": selectOne(1), BAD: new Error("syntax error"), "SELECT 2": selectOne(2) });
    await store().runAll(ID, sql);
    expect(db.dbExecute).toHaveBeenCalledTimes(2);
    expect(state().runError?.message).toBe("syntax error");
    expect(state().runStartedAt).toBeNull();
    expect(db.dbTransactionState).not.toHaveBeenCalled();
  });

  it("runs the statement under the cursor, or the selection as a script", async () => {
    const text = "SELECT 1;\nSELECT 2;";
    store().setText(ID, text);
    db.dbStatements.mockResolvedValue(split([0, 8], [10, 18]));
    scripted({ "SELECT 1": selectOne(1), "SELECT 2": selectOne(2) });
    await store().runAtCursor(ID, 12);
    expect(db.dbExecute.mock.calls.map((c) => c[2])).toEqual(["SELECT 2"]);

    db.dbExecute.mockClear();
    db.dbStatements.mockResolvedValue(split([0, 8]));
    await store().runAtCursor(ID, 0, 8);
    expect(db.dbStatements).toHaveBeenLastCalledWith("postgres", "SELECT 1");
    expect(db.dbExecute.mock.calls.map((c) => c[2])).toEqual(["SELECT 1"]);
  });

  describe("destructive statements", () => {
    const risky = (ranges: [number, number][], risks: DbRisk[][]) => ranges.map((range, i) => ({ range, risks: risks[i] }));

    it("ask before Run all runs anything, then run every statement once confirmed", async () => {
      db.dbStatements.mockResolvedValue(risky([[0, 8], [10, 23]], [[], ["delete_all"]]));
      scripted({ "SELECT 1": selectOne(1), "DELETE FROM t": update });
      await store().runAll(ID, "SELECT 1; DELETE FROM t");
      expect(state().riskPrompt).toEqual({ risks: ["delete_all"], statements: ["DELETE FROM t"] });
      expect(db.dbExecute).not.toHaveBeenCalled();
      await store().confirmHeld(ID, state().id);
      expect(state().riskPrompt).toBeNull();
      expect(db.dbExecute.mock.calls.map((c) => c[2])).toEqual(["SELECT 1", "DELETE FROM t"]);
    });

    it("run nothing once cancelled, and never ask for a safe statement", async () => {
      store().setText(ID, "DROP TABLE t;\nSELECT 2;");
      db.dbStatements.mockResolvedValue(risky([[0, 12], [14, 22]], [["drop"], []]));
      scripted({ "SELECT 2": selectOne(2) });
      await store().runAtCursor(ID, 3);
      expect(state().riskPrompt).toEqual({ risks: ["drop"], statements: ["DROP TABLE t"] });
      store().cancelHeld(ID, state().id);
      expect(state().riskPrompt).toBeNull();
      await store().runAtCursor(ID, 16);
      expect(state().riskPrompt).toBeNull();
      expect(db.dbExecute.mock.calls.map((c) => c[2])).toEqual(["SELECT 2"]);
    });

    it("ask about the statement first, then about the staged changes it would discard", async () => {
      scripted({ "SELECT n FROM t": selectOne(1), "TRUNCATE t": update });
      await store().run(ID, "SELECT n FROM t");
      store().stage(ID, { type: "add" });
      store().setText(ID, "TRUNCATE t");
      db.dbStatements.mockResolvedValue(risky([[0, 10]], [["truncate"]]));
      await store().runAtCursor(ID, 0);
      expect(state()).toMatchObject({ riskPrompt: { risks: ["truncate"] }, discardPrompt: null });
      await store().confirmHeld(ID, state().id);
      expect(state()).toMatchObject({ riskPrompt: null, discardPrompt: 1 });
      await store().confirmHeld(ID, state().id);
      expect(db.dbExecute.mock.calls.map((c) => c[2])).toEqual(["SELECT n FROM t", "TRUNCATE t"]);
    });

    it("ask before the run action runs one too", async () => {
      db.dbStatements.mockResolvedValueOnce(risky([[0, 12]], [["drop"]]));
      await store().run(ID, "DROP TABLE t");
      expect(state().riskPrompt).toEqual({ risks: ["drop"], statements: ["DROP TABLE t"] });
      expect(db.dbExecute).not.toHaveBeenCalled();
    });

    it("hold one run per tab, and settle the tab that holds it after a switch", async () => {
      scripted({ "SELECT n FROM t": selectOne(1) });
      await store().run(ID, "SELECT n FROM t");
      store().stage(ID, { type: "add" });
      const owner = state().id;
      await store().run(ID, "SELECT n FROM t");
      db.dbStatements.mockResolvedValueOnce(risky([[0, 12]], [["drop"]]));
      await store().run(ID, "DROP TABLE t");
      expect(state()).toMatchObject({ discardPrompt: 1, riskPrompt: null });
      store().addTab(ID);
      await store().confirmHeld(ID, owner);
      const held = session().tabs.find((t) => t.id === owner);
      expect(held).toMatchObject({ discardPrompt: null, riskPrompt: null });
      expect(held?.edits.current.added).toEqual([]);
      expect(db.dbExecute.mock.calls.map((c) => c[2])).toEqual(["SELECT n FROM t", "SELECT n FROM t"]);
      expect(state().result).toBeNull();
    });
  });

  describe("explain", () => {
    const planned: DbEvent[] = [
      { kind: "begin_result", columns: [{ name: "QUERY PLAN", type_name: "text" }] },
      { kind: "rows", rows: [[{ t: "text", v: "Delete on t" }], [{ t: "text", v: "  ->  Seq Scan on t" }]] },
      { kind: "done", summary: { rows_affected: null, truncated: false, elapsed_ms: 2 } },
    ];

    it("shows the plan of the statement under the cursor as text, without running or recording it", async () => {
      store().setText(ID, "SELECT 1;\nDELETE FROM t;");
      db.dbStatements.mockResolvedValueOnce(split([0, 8], [10, 23]));
      db.dbExecute.mockImplementation(async (_id: string, _db: string | null, _sql: string, _limit: number, onEvent: (e: DbEvent) => void) => {
        planned.forEach(onEvent);
        return NO_TX;
      });
      await store().explainAtCursor(ID, 12);
      expect(db.dbExecute).toHaveBeenCalledWith(ID, null, "DELETE FROM t", 10000, expect.any(Function), false, false, true, true);
      expect(state()).toMatchObject({ plan: { text: "Delete on t\n  ->  Seq Scan on t", elapsedMs: 2 }, result: null, riskPrompt: null });
      expect(useDatabaseWorkbenchStore.getState().history).toEqual([]);
      scripted({ "SELECT 1": selectOne(1) });
      await store().run(ID, "SELECT 1");
      expect(state().plan).toBeNull();
    });

    it("sends a selection as it is, and shows why it has no plan", async () => {
      store().setText(ID, "SELECT 1; SELECT 2");
      db.dbExecute.mockRejectedValueOnce(new BackendError("db-not-explainable", "Only one statement has a plan"));
      await store().explainAtCursor(ID, 0, 18);
      expect(db.dbStatements).not.toHaveBeenCalled();
      expect(db.dbExecute.mock.calls[0][2]).toBe("SELECT 1; SELECT 2");
      expect(state().runError).toBeInstanceOf(BackendError);
      expect(state().plan).toBeNull();
    });
  });

  it("opens a table in its own tab and loads its rows, leaving the editor text alone", async () => {
    tables({ "public.orders": 7 });
    await store().openTable(ID, { schema: "public", table: "orders" });
    expect(state().table).toEqual({ schema: "public", table: "orders" });
    expect(state().view).toBe("data");
    expect(state().text).toBe("");
    expect(state().result?.rows).toEqual([[{ t: "int", v: 7 }]]);
    expect(state().editSource).toEqual({ schema: "public", table: "orders" });
    expect(db.dbEditSource).not.toHaveBeenCalled();
    expect(db.dbExecute).not.toHaveBeenCalled();
    expect(rowsRequest(0)).toEqual({
      table: { schema: "public", table: "orders", qualify: true }, primaryKey: [], sort: null, filter: NO_FILTER, after: null, offset: 0, limit: 500,
    });
    expect(useDatabaseWorkbenchStore.getState().history).toEqual([]);
  });

  it("names a result's SQL export after the table it was opened from", async () => {
    tables({ "public.orders": 7 });
    scripted({ "SELECT 1": selectOne(1) });
    await store().openTable(ID, { schema: "public", table: "orders" });
    await store().exportResults(ID, "sql");
    expect(files.exportTextFile).toHaveBeenLastCalledWith("orders.sql", 'INSERT INTO "public"."orders" ("n") VALUES (7);\n');
    store().addTab(ID);
    await store().run(ID, "SELECT 1");
    expect(state().resultTable).toBeNull();
    await store().exportResults(ID, "csv");
    expect(files.exportTextFile).toHaveBeenLastCalledWith("results.csv", "n\r\n1\r\n");
  });

  it("hands an Excel export of the results to the backend and warns about values Excel cut", async () => {
    scripted({ "SELECT 1": selectOne(1) });
    await store().run(ID, "SELECT 1");
    db.dbExportResults.mockResolvedValueOnce({ rows: 1, cutCells: 2 });
    await store().exportResults(ID, "xlsx");
    expect(files.saveFileVia).toHaveBeenCalledWith("results.xlsx", expect.any(Function));
    expect(db.dbExportResults).toHaveBeenCalledWith("postgres", "results", [{ name: "n", type_name: "int4" }], [[{ t: "int", v: 1 }]], "xlsx", "/tmp/out");
    expect(files.exportTextFile).not.toHaveBeenCalled();
    expect(appToast).toHaveBeenCalledWith("warning", i18n.t("database.export.cellsCut", { count: 2, n: "2" }));
  });

  it("warns when a table export cut values to fit Excel, and stays quiet otherwise", async () => {
    db.dbExportTable.mockResolvedValueOnce({ rows: 3, cutCells: 0 });
    await store().exportTable(ID, { schema: "public", table: "orders" }, "html", null);
    expect(appToast).not.toHaveBeenCalledWith("warning", expect.anything());
    db.dbExportTable.mockResolvedValueOnce({ rows: 3, cutCells: 1 });
    await store().exportTable(ID, { schema: "public", table: "orders" }, "xlsx", null);
    expect(appToast).toHaveBeenCalledWith("warning", i18n.t("database.export.cellsCut", { count: 1, n: "1" }));
  });

  it("streams a table export with progress and holds back runs until it ends", async () => {
    let finish = () => {};
    db.dbExportTable.mockImplementation(async (...args: unknown[]) => {
      const onProgress = args[5] as (n: number) => void;
      onProgress(500);
      await new Promise<void>((done) => { finish = done; });
      return { rows: 500, cutCells: 0 };
    });
    const exporting = store().exportTable(ID, { schema: "public", table: "orders" }, "ndjson", null);
    await vi.waitFor(() => expect(session().tableExport).toEqual({ table: "orders", rows: 500 }));
    expect(db.dbExportTable).toHaveBeenCalledWith(ID, null, { schema: "public", table: "orders", qualify: true }, "ndjson", "/tmp/out", expect.any(Function));
    await store().run(ID, "SELECT 1");
    expect(db.dbExecute).not.toHaveBeenCalled();
    finish();
    await exporting;
    expect(session().tableExport).toBeNull();
  });

  it("loads the schema once unless forced", async () => {
    db.dbSchema.mockResolvedValue({ schemas: [] });
    await store().loadSchema(ID, null);
    await store().loadSchema(ID, null);
    expect(db.dbSchema).toHaveBeenCalledTimes(1);
    await store().loadSchema(ID, null, true);
    expect(db.dbSchema).toHaveBeenCalledTimes(2);
  });

  it("ignores a run and a schema load while the tab is not connected", async () => {
    tab("connecting");
    await store().run(ID, "SELECT 1");
    await store().loadSchema(ID, null);
    expect(db.dbExecute).not.toHaveBeenCalled();
    expect(db.dbSchema).not.toHaveBeenCalled();
  });

  it("moves the tab to its reconnect overlay when the backend session closed, keeping the editor", async () => {
    store().setText(ID, "SELECT 1");
    scripted({ "SELECT 1": closed() });
    await store().run(ID, "SELECT 1");
    expect(tabState()).toMatchObject({ status: "error", errorCode: "db-closed" });
    expect(state().text).toBe("SELECT 1");
    await store().run(ID, "SELECT 1");
    expect(db.dbExecute).toHaveBeenCalledTimes(1);
  });

  it("keeps the session when another database's connection closed, and runs there again next time", async () => {
    store().addTab(ID, { database: "billing" });
    scripted({ "SELECT 1": closed() });
    await store().run(ID, "SELECT 1");
    expect(tabState().status).toBe("connected");
    expect(state().runError?.message).toBe("session closed");
    scripted({ "SELECT 1": selectOne(1) });
    await store().run(ID, "SELECT 1");
    expect(db.dbExecute).toHaveBeenLastCalledWith(ID, "billing", "SELECT 1", 1000, expect.any(Function), false, false, false);
    expect(state().result?.rows).toEqual([[{ t: "int", v: 1 }]]);
  });

  it("says so when a cancel closed the connection", async () => {
    let reject: (e: unknown) => void = () => {};
    db.dbExecute.mockImplementation(() => new Promise((_, fail) => { reject = fail; }));
    const running = store().run(ID, "SELECT 1");
    await started();
    await store().cancel(ID);
    reject(closed());
    await running;
    const message = i18n.t("database.workspace.cancelledClosed");
    expect(state().runError?.message).toBe(message);
    expect(tabState()).toMatchObject({ status: "error", errorMessage: message });
  });

  describe("staged edits", () => {
    const plan = {
      target: { schema: "public", table: "t", primaryKey: ["n"] },
      columns: [{ name: "n", type_name: "int4", nullable: false, primary_key: true, generated: false, comparable: true }],
      key: [0],
    };
    const stageInsert = () => {
      store().stage(ID, { type: "add" });
      store().stage(ID, { type: "set", row: "n1", cells: { 0: "5" } });
    };
    const insert = { kind: "insert", key: {}, values: { n: "5" }, original: {} };

    it("applies them, then re-runs the query that produced the result", async () => {
      scripted({ "SELECT n FROM t": selectOne(1) });
      await store().run(ID, "SELECT n FROM t");
      expect(db.dbEditSource).toHaveBeenCalledWith(ID, null, "SELECT n FROM t");
      stageInsert();
      expect(await store().applyChanges(ID, plan)).toBe(true);
      expect(db.dbApplyChanges).toHaveBeenCalledWith(ID, null, plan.target, [insert], false);
      expect(db.dbExecute).toHaveBeenCalledTimes(2);
      expect(state().edits.current.added).toEqual([]);
    });

    it("re-runs the result's query as the app's own read in manual commit mode, so it counts no statement", async () => {
      scripted({ "SELECT n FROM t": selectOne(1) });
      await store().run(ID, "SELECT n FROM t");
      store().setManualCommit(ID, true);
      stageInsert();
      expect(await store().applyChanges(ID, plan)).toBe(true);
      expect(db.dbExecute).toHaveBeenLastCalledWith(ID, null, "SELECT n FROM t", 1000, expect.any(Function), false, true, true);
    });

    it("go into the open transaction in manual commit mode", async () => {
      tables({ "public.t": 1 });
      await store().openTable(ID, { schema: "public", table: "t" });
      store().setManualCommit(ID, true);
      stageInsert();
      db.dbApplyChanges.mockResolvedValueOnce({ open: true, statements: 1, failed: false });
      expect(await store().applyChanges(ID, plan)).toBe(true);
      expect(db.dbApplyChanges).toHaveBeenCalledWith(ID, null, plan.target, [insert], true);
      expect(activeTransaction(session())?.statements).toBe(1);
    });

    it("keeps them and shows the conflict when applying fails", async () => {
      scripted({ "SELECT n FROM t": selectOne(1) });
      await store().run(ID, "SELECT n FROM t");
      stageInsert();
      db.dbApplyChanges.mockRejectedValueOnce(new BackendError("db-conflict", "changed", { row: "n = 1" }));
      expect(await store().applyChanges(ID, plan)).toBe(false);
      expect(state().runError).toBeInstanceOf(BackendError);
      expect(state().edits.current.added).toHaveLength(1);
      expect(db.dbExecute).toHaveBeenCalledTimes(1);
    });

    it("asks before a run or a table reload drops them, but not when the table is only reselected", async () => {
      tables({ "public.t": 2 });
      scripted({ "SELECT n FROM t": selectOne(1) });
      await store().openTable(ID, { schema: "public", table: "t" });
      stageInsert();
      await store().run(ID, "SELECT n FROM t");
      expect(state().discardPrompt).toBe(1);
      expect(db.dbExecute).not.toHaveBeenCalled();
      store().cancelHeld(ID, state().id);
      expect(state().discardPrompt).toBeNull();
      expect(state().edits.current.added).toHaveLength(1);

      store().addTab(ID);
      await store().openTable(ID, { schema: "public", table: "t" });
      expect(session().tabs).toHaveLength(2);
      expect(state().name).toBe("t");
      expect(state().discardPrompt).toBeNull();
      await store().loadTableView(ID, true);
      expect(state().discardPrompt).toBe(1);
      await store().confirmHeld(ID, state().id);
      expect(state().edits.current.added).toEqual([]);
      expect(db.dbTableRows).toHaveBeenCalledTimes(2);
      expect(state().resultTable).toEqual({ schema: "public", table: "t" });
    });

    it("locks staging while applying and clears what it applied", async () => {
      scripted({ "SELECT n FROM t": selectOne(1) });
      await store().run(ID, "SELECT n FROM t");
      stageInsert();
      let finish = () => {};
      db.dbApplyChanges.mockImplementationOnce(() => new Promise<DbTxState>((done) => { finish = () => done(NO_TX); }));
      const applying = store().applyChanges(ID, plan);
      store().stage(ID, { type: "add" });
      store().stage(ID, { type: "discard" });
      await store().run(ID, "SELECT n FROM t");
      expect(state().edits.current.added).toHaveLength(1);
      expect(db.dbExecute).toHaveBeenCalledTimes(1);
      finish();
      expect(await applying).toBe(true);
      expect(state().edits.current.added).toEqual([]);
      expect(state().discardPrompt).toBeNull();
      expect(db.dbExecute).toHaveBeenCalledTimes(2);
    });

    it("survive an agent run, which locks staging, applying and discarding until it ends", async () => {
      scripted({ "SELECT n FROM t": selectOne(1) });
      await store().run(ID, "SELECT n FROM t");
      stageInsert();
      await store().run(ID, "SELECT n FROM t");
      expect(state().discardPrompt).toBe(1);
      const { result, edits } = state();
      const release = hold();
      const agent = store().runAgent(ID, "postgres", "SELECT 5", 10, null);
      store().stage(ID, { type: "discard" });
      await store().confirmHeld(ID, state().id);
      expect(await store().applyChanges(ID, plan)).toBe(false);
      expect(state().discardPrompt).toBe(1);
      release();
      await agent;
      expect(state().result).toBe(result);
      expect(state().edits).toBe(edits);
      expect(db.dbApplyChanges).not.toHaveBeenCalled();
      store().cancelHeld(ID, state().id);
    });
  });

  describe("agent-staged changes", () => {
    const node = (name: string, extra: Partial<DbColumnNode> = {}): DbColumnNode =>
      ({ name, type_name: "text", nullable: true, primary_key: false, generated: false, comparable: true, ...extra });
    const tableColumns = [node("id", { type_name: "int4", nullable: false, primary_key: true }), node("name"), node("made", { generated: true })];
    const tree = (columns = tableColumns): DbSchemaTree => ({ schemas: [schemaNode({ tables: [tableNode("t", { columns })] })] });
    const resultColumns = [{ name: "id", type_name: "int4" }, { name: "name", type_name: "text" }, { name: "made", type_name: "text" }];
    const loaded = ({ schema = tree(), ...over }: Partial<DbQueryTab> & { schema?: DbSchemaTree } = {}) => useDatabaseStore.setState((s) => ({
      sessions: {
        ...s.sessions,
        [ID]: {
          ...s.sessions[ID],
          schemas: loadedSchemas(schema.schemas),
          tabs: s.sessions[ID].tabs.map((tab) => ({
            ...tab,
            editSource: { schema: "public", table: "t" },
            result: {
              columns: resultColumns,
              rows: [[{ t: "int", v: 1 }, { t: "text", v: "Ann" }, { t: "null" }], [{ t: "int", v: 2 }, { t: "text", v: "Bob" }, { t: "null" }]],
              summary: null,
            },
            ...over,
          })),
        },
      },
    }));
    const blocked = (key: string) => i18n.t(`database.workspace.edit.blocked.${key}`, { lng: "en" });

    it("stages them exactly like grid edits and previews the SQL, without applying", async () => {
      loaded();
      db.dbPreviewChanges.mockResolvedValueOnce(["DELETE …", "UPDATE …", "INSERT …"] as never);
      const summary = await store().stageRequested(ID, [
        { kind: "insert", values: { id: 3, name: "Cy" } },
        { kind: "update", key: { id: 2 }, values: { name: null } },
        { kind: "delete", key: { id: 1 } },
      ], false);
      expect(summary).toEqual({
        table: { schema: "public", name: "t" }, staged: { insert: 1, update: 1, delete: 1 }, pending: 3,
        statements: ["DELETE …", "UPDATE …", "INSERT …"],
      });
      expect(state().edits.current).toEqual({ cells: { 1: { 1: null } }, added: [{ id: 1, values: { 0: "3", 1: "Cy" } }], deleted: [0], nextId: 2 });
      expect(state().edits.past).toHaveLength(1);
      const [, database, target, changes] = db.dbPreviewChanges.mock.calls[0] as unknown as [string, string | null, unknown, { kind: string }[]];
      expect(database).toBeNull();
      expect(target).toEqual({ schema: "public", table: "t", primaryKey: ["id"] });
      expect(changes.map((c) => c.kind)).toEqual(["delete", "update", "insert"]);
      expect(db.dbApplyChanges).not.toHaveBeenCalled();
      expect(db.dbExecute).not.toHaveBeenCalled();
    });

    it("stages requested changes as one undo step", async () => {
      loaded();
      db.dbPreviewChanges.mockResolvedValueOnce([] as never);
      await store().stageRequested(ID, [
        { kind: "update", key: { id: 1 }, values: { name: "A" } },
        { kind: "update", key: { id: 2 }, values: { name: "B" } },
        { kind: "insert", values: { id: 3, name: "Cy" } },
      ], false);
      expect(changeCount(state().edits.current)).toBe(3);
      store().stage(ID, { type: "undo" });
      expect(changeCount(state().edits.current)).toBe(0);
    });

    it("stages on the query tab while a tool's tab is active", async () => {
      loaded();
      const query = state().id;
      const tool = store().addTab(ID, { name: "Import", tool: { kind: "import", table: null, schema: null } });
      db.dbPreviewChanges.mockResolvedValueOnce([] as never);
      const summary = await store().stageRequested(ID, [{ kind: "delete", key: { id: 1 } }], false);
      expect(summary.pending).toBe(1);
      expect(session().tabs.find((t) => t.id === query)?.edits.current.deleted).toEqual([0]);
      expect(state().id).toBe(tool);
      expect(changeCount(state().edits.current)).toBe(0);
    });

    it("plans staged changes against the query tab's database, not an active tool tab's", async () => {
      loaded();
      const query = state().id;
      store().addTab(ID, { name: "Import", tool: { kind: "import", table: null, schema: null }, database: "billing" });
      useDatabaseStore.setState((s) => ({
        sessions: { ...s.sessions, [ID]: { ...s.sessions[ID], schemas: { ...s.sessions[ID].schemas, billing: { tree: { schemas: [] }, loading: false, error: null } } } },
      }));
      db.dbPreviewChanges.mockResolvedValueOnce([] as never);
      const summary = await store().stageRequested(ID, [{ kind: "delete", key: { id: 1 } }], false);
      expect(summary.table).toEqual({ schema: "public", name: "t" });
      expect(session().tabs.find((t) => t.id === query)?.edits.current.deleted).toEqual([0]);
    });

    it("keeps the changes staged and reports a failed preview instead of throwing", async () => {
      loaded();
      db.dbPreviewChanges.mockRejectedValueOnce(new Error("preview down") as never);
      const summary = await store().stageRequested(ID, [{ kind: "delete", key: { id: 1 } }], false);
      expect(summary.statements).toEqual([]);
      expect(summary.previewError).toBe("preview down");
      expect(state().edits.current.deleted).toEqual([0]);
    });

    it.each([
      ["readOnly", {}, true],
      ["noTable", { result: null }, false],
      ["noTable", { editSource: null }, false],
      ["noSchema", { editSource: { schema: null, table: "t" } }, false],
      ["noKey", { schema: tree(tableColumns.map((c) => ({ ...c, primary_key: false }))) }, false],
      ["keyType", { schema: tree(tableColumns.map((c, i) => (i === 0 ? { ...c, comparable: false } : c))) }, false],
      ["duplicateColumns", { result: { columns: [...resultColumns, { name: "ID", type_name: "int4" }], rows: [], summary: null } }, false],
    ] as const)("refuses with the grid's %s reason", async (reason, over, readOnly) => {
      loaded(over as Parameters<typeof loaded>[0]);
      await expect(store().stageRequested(ID, [{ kind: "insert" }], readOnly)).rejects.toThrow(blocked(reason));
      expect(state().edits).toBe(NO_EDITS);
      expect(db.dbPreviewChanges).not.toHaveBeenCalled();
    });

    it("refuses while changes apply, and a generated column", async () => {
      loaded({ applying: true });
      await expect(store().stageRequested(ID, [{ kind: "insert" }], false))
        .rejects.toThrow(i18n.t("database.workspace.edit.applying", { lng: "en" }));
      loaded({ applying: false });
      await expect(store().stageRequested(ID, [{ kind: "update", key: { id: 1 }, values: { made: "x" } }], false))
        .rejects.toThrow('changes[0]: column "made" can\'t be edited');
      expect(state().edits).toBe(NO_EDITS);
    });
  });

  it("keeps the tab connected after a plain query error", async () => {
    scripted({ BAD: new BackendError("db-cancelled", "query cancelled") });
    await store().run(ID, "BAD");
    expect(tabState().status).toBe("connected");
  });

  describe("draft", () => {
    const mountEditor = (doc: string, cursor: number) => {
      const view = new EditorView({
        state: EditorState.create({
          doc,
          selection: EditorSelection.single(cursor),
          extensions: [history(), EditorView.updateListener.of((u) => { if (u.docChanged) store().setText(ID, u.state.doc.toString()); })],
        }),
      });
      store().setText(ID, doc);
      const unregister = registerSqlEditor(state().id, view);
      return { view, release: () => { unregister(); view.destroy(); } };
    };

    it.each([
      ["replace", "SELECT 2"],
      ["insert", "SELECT SELECT 21;"],
      ["append", "SELECT 1;\n\nSELECT 2"],
    ] as const)("%s puts the SQL in the editor as one undo step, without running it", (mode, expected) => {
      const { view, release } = mountEditor("SELECT 1", 7);
      try {
        view.dispatch({ changes: { from: 8, insert: ";" }, userEvent: "input.type" });
        store().draft(ID, "postgres", "SELECT 2", mode);
        expect(view.state.doc.toString()).toBe(expected);
        expect(state().text).toBe(expected);
        undo(view);
        expect(view.state.doc.toString()).toBe("SELECT 1;");
        expect(db.dbExecute).not.toHaveBeenCalled();
      } finally {
        release();
      }
    });

    it("holds the draft until the editor mounts, then places it as one undo step", () => {
      useDatabaseStore.setState({ sessions: {} });
      expect(store().draft(ID, "sqlite", "SELECT 1", "append").placed).toBe(false);
      store().setText(ID, "SELECT 0");
      store().draft(ID, "sqlite", "SELECT 2", "append");
      store().draft(ID, "sqlite", "SELECT 3", "insert");
      expect(session().engine).toBe("sqlite");
      expect(state()).toMatchObject({ text: "SELECT 0", pendingDraft: "SELECT 1\n\nSELECT 2SELECT 3" });
      const { view, release } = mountEditor("SELECT 0", 0);
      try {
        store().placePendingDraft(ID, state().id);
        expect(view.state.doc.toString()).toBe("SELECT 1\n\nSELECT 2SELECT 3");
        expect(state()).toMatchObject({ text: "SELECT 1\n\nSELECT 2SELECT 3", pendingDraft: null });
        undo(view);
        expect(view.state.doc.toString()).toBe("SELECT 0");
        expect(store().draft(ID, "sqlite", "SELECT 4", "replace").placed).toBe(true);
        expect(state().pendingDraft).toBeNull();
      } finally {
        release();
      }
    });

    it("formats the whole query, or only the selection, as one undo step", async () => {
      const { view, release } = mountEditor("select a, b from t", 0);
      try {
        await store().formatQuery(ID);
        expect(view.state.doc.toString()).toBe("SELECT\n  a,\n  b\nFROM\n  t");
        expect(state().text).toBe("SELECT\n  a,\n  b\nFROM\n  t");
        undo(view);
        expect(view.state.doc.toString()).toBe("select a, b from t");
        view.dispatch({ changes: { from: 0, insert: "select 1;\n" }, selection: EditorSelection.range(10, 28) });
        await store().formatQuery(ID);
        expect(view.state.doc.toString()).toBe("select 1;\nSELECT\n  a,\n  b\nFROM\n  t");
      } finally {
        release();
      }
    });

    it("drafts into a new tab without touching the open tab's editor", () => {
      const { view, release } = mountEditor("SELECT 1", 0);
      try {
        const first = state().id;
        const drafted = store().draft(ID, "postgres", "SELECT 2", "replace", { newTab: true });
        expect(drafted).toMatchObject({ placed: false, tabName: "Query 2" });
        expect(view.state.doc.toString()).toBe("SELECT 1");
        expect(session().tabs.find((t) => t.id === first)).toMatchObject({ text: "SELECT 1", pendingDraft: null });
        expect(state()).toMatchObject({ id: drafted.tabId, text: "", pendingDraft: "SELECT 2" });
      } finally {
        release();
      }
    });
  });

  describe("agent runs", () => {
    it("run read-only as the tab's tracked run, keeping the user's result and holding back the user's Run", async () => {
      scripted({ "SELECT 1": selectOne(1) });
      await store().run(ID, "SELECT 1");
      const shown = state().result;
      const release = hold();
      const agent = store().runAgent(ID, "postgres", "SELECT 5", 10, null);
      expect(state()).toMatchObject({ runOwner: "agent", runStartedAt: expect.any(Number) });
      await store().run(ID, "SELECT 1");
      expect(db.dbExecute).toHaveBeenCalledTimes(2);
      expect(db.dbExecute).toHaveBeenLastCalledWith(ID, null, "SELECT 5", 10, expect.any(Function), true, undefined, false);
      release();
      expect(await agent).toEqual({ columns: [{ name: "n", type_name: "int4" }], rows: [[{ t: "int", v: 5 }]], summary: { rows_affected: null, truncated: false, elapsed_ms: 3 } });
      expect(state()).toMatchObject({ runOwner: null, runStartedAt: null });
      expect(state().result).toBe(shown);
    });

    it("refuse to start while the user's query holds the tab", async () => {
      const release = hold();
      const user = store().run(ID, "SELECT 1");
      await started();
      expect(state().runOwner).toBe("user");
      await expect(store().runAgent(ID, "postgres", "SELECT 5", 10, null)).rejects.toThrow(/busy/);
      release();
      await user;
      expect(db.dbExecute).toHaveBeenCalledTimes(1);
    });

    it("cancel only the agent's own run, never the user's query or export", async () => {
      expect(await store().cancelAgentRun(ID)).toBe(false);
      const release = hold();
      const user = store().run(ID, "SELECT 1");
      await started();
      await expect(store().cancelAgentRun(ID)).rejects.toThrow("That query was started by the user");
      expect(db.dbCancel).not.toHaveBeenCalled();
      release();
      await user;
      setSession({ tableExport: { table: "orders", rows: 3 } });
      await expect(store().cancelAgentRun(ID)).rejects.toThrow("That query was started by the user");
      setSession({ tableExport: null });

      db.dbExecute.mockImplementationOnce(() => new Promise((_, fail) => { db.dbCancel.mockImplementationOnce(async () => fail(new BackendError("db-cancelled", "query cancelled"))); }));
      const agent = store().runAgent(ID, "postgres", "SELECT pg_sleep(60)", 10, null);
      expect(await store().cancelAgentRun(ID)).toBe(true);
      expect(db.dbCancel).toHaveBeenCalledWith(ID, null);
      await expect(agent).rejects.toThrow("query cancelled");
      expect(state()).toMatchObject({ runOwner: null, runStartedAt: null });
    });
  });

  describe("query tabs", () => {
    const tabs = () => session().tabs;
    const names = () => tabs().map((t) => t.name);

    it("starts with one untitled tab and numbers new ones after the names taken", () => {
      expect(names()).toEqual(["Query 1"]);
      const second = store().addTab(ID);
      store().addTab(ID, { name: "Orders" });
      store().addTab(ID);
      expect(names()).toEqual(["Query 1", "Query 2", "Orders", "Query 3"]);
      expect(session().activeTabId).toBe(tabs()[3].id);
      store().selectTab(ID, second);
      expect(state().name).toBe("Query 2");
    });

    it("starts a new tab at the active tab's row limit unless told otherwise", () => {
      store().setRowLimit(ID, 100);
      store().addTab(ID);
      expect(state().rowLimit).toBe(100);
      store().setRowLimit(ID, 10000);
      store().addTab(ID, { rowLimit: 1000 });
      expect(tabs().map((t) => t.rowLimit)).toEqual([100, 10000, 1000]);
    });

    it("opens a saved query in its own tab once, then selects that tab", () => {
      const saved = { id: "q1", name: "Totals", steps: [{ kind: "script" as const, content: "SELECT 1" }], database: { connection_id: "c1", database: "billing" } };
      store().openSavedQuery(ID, saved);
      expect(state()).toMatchObject({ name: "Totals", text: "SELECT 1", savedQueryId: "q1", database: "billing" });
      const opened = state().id;
      store().addTab(ID);
      store().openSavedQuery(ID, saved);
      expect(tabs()).toHaveLength(3);
      expect(session().activeTabId).toBe(opened);
    });

    it("runs, filters, limits and stages on the active tab only", async () => {
      scripted({ "SELECT 1": selectOne(1), "SELECT 2": selectOne(2) });
      const first = state().id;
      await store().run(ID, "SELECT 1");
      store().setResultsFilter(ID, "1");
      store().stage(ID, { type: "add" });
      const second = store().addTab(ID);
      store().setRowLimit(ID, 100);
      store().setText(ID, "SELECT 2");
      await store().run(ID, "SELECT 2");
      const [a, b] = tabs();
      expect(a).toMatchObject({ id: first, resultsFilter: "1", rowLimit: 1000, text: "" });
      expect(a.result?.rows).toEqual([[{ t: "int", v: 1 }]]);
      expect(a.edits.current.added).toHaveLength(1);
      expect(b).toMatchObject({ id: second, resultsFilter: "", rowLimit: 100, text: "SELECT 2" });
      expect(b.result?.rows).toEqual([[{ t: "int", v: 2 }]]);
      expect(b.edits.current.added).toEqual([]);
      expect(db.dbExecute).toHaveBeenLastCalledWith(ID, null, "SELECT 2", 100, expect.any(Function), false, false, false);
    });

    it("keeps a run's results in the tab that started it after switching away", async () => {
      let finish = () => {};
      db.dbExecute.mockImplementation(async (_id: string, _db: string | null, _sql: string, _limit: number, onEvent: (e: DbEvent) => void) => {
        await new Promise<void>((done) => { finish = done; });
        selectOne(9).forEach(onEvent);
        return NO_TX;
      });
      const first = state().id;
      const running = store().run(ID, "SELECT 9");
      await started();
      store().addTab(ID);
      await store().run(ID, "SELECT 1");
      expect(db.dbExecute).toHaveBeenCalledTimes(1);
      finish();
      await running;
      expect(tabs().find((t) => t.id === first)?.result?.rows).toEqual([[{ t: "int", v: 9 }]]);
      expect(state().result).toBeNull();
    });

    it("opens a table in the tab named after it, reusing a blank one or that table's tab", async () => {
      tables({ "public.orders": 1, "public.users": 2 });
      await store().openTable(ID, { schema: "public", table: "orders" });
      expect(names()).toEqual(["orders"]);
      await store().openTable(ID, { schema: "public", table: "users" });
      expect(names()).toEqual(["orders", "users"]);
      await store().openTable(ID, { schema: "public", table: "orders" });
      expect(names()).toEqual(["orders", "users"]);
      expect(state().name).toBe("orders");
    });

    it("reuses only that exact table's tab, never a look-alike or a query tab named after it", async () => {
      tables({ "public.orders": 1, "audit.orders": 2 });
      store().setText(ID, "SELECT 42");
      store().updateTab(ID, tabs()[0].id, { name: "orders" });
      await store().openTable(ID, { schema: "public", table: "orders" });
      expect(names()).toEqual(["orders", "orders"]);
      expect(tabs()[0]).toMatchObject({ text: "SELECT 42", table: null });
      await store().openTable(ID, { schema: "audit", table: "orders" });
      expect(tabs()).toHaveLength(3);
      const opened = tabs()[1].id;
      await store().openTable(ID, { schema: "public", table: "orders" });
      expect(session().activeTabId).toBe(opened);
      expect(db.dbTableRows).toHaveBeenCalledTimes(2);
    });

    it("loads a table's rows while a query in another tab holds the connection", async () => {
      tables({ "public.orders": 1 });
      const release = hold();
      const running = store().run(ID, "SELECT 9");
      await started();
      store().addTab(ID);
      await store().openTable(ID, { schema: "public", table: "orders" });
      expect(state().result?.rows).toEqual([[{ t: "int", v: 1 }]]);
      release();
      await running;
      expect(db.dbExecute).toHaveBeenCalledTimes(1);
    });

    it("reloads a table tab after Apply and keeps the table as the export target", async () => {
      tables({ "public.t": 1 });
      await store().openTable(ID, { schema: "public", table: "t" });
      store().stage(ID, { type: "add" });
      store().stage(ID, { type: "set", row: "n1", cells: { 0: "5" } });
      const plan = {
        target: { schema: "public", table: "t", primaryKey: ["n"] },
        columns: [{ name: "n", type_name: "int4", nullable: false, primary_key: true, generated: false, comparable: true }],
        key: [0],
      };
      expect(await store().applyChanges(ID, plan)).toBe(true);
      expect(db.dbTableRows).toHaveBeenCalledTimes(2);
      expect(state().resultTable).toEqual({ schema: "public", table: "t" });
    });

    it("loads a table's structure once per view and reloads it on demand", async () => {
      const details = { columns: [], indexes: [], constraints: [], comment: null, ddl: "CREATE TABLE t ();" };
      db.dbDescribeTable.mockResolvedValue(details);
      db.dbSchema.mockResolvedValue({ schemas: [] });
      await store().openTable(ID, { schema: "public", table: "orders" }, "structure");
      expect(db.dbTableRows).not.toHaveBeenCalled();
      expect(db.dbSchema).toHaveBeenCalledWith(ID, null);
      expect(db.dbDescribeTable).toHaveBeenCalledWith(ID, null, { schema: "public", table: "orders" });
      expect(state()).toMatchObject({ view: "structure", details, detailsLoading: false });
      await store().setTableView(ID, "ddl");
      expect(db.dbDescribeTable).toHaveBeenCalledTimes(1);
      await store().loadTableView(ID, true);
      expect(db.dbDescribeTable).toHaveBeenCalledTimes(2);
      expect(db.dbSchema).toHaveBeenCalledTimes(1);
      db.dbDescribeTable.mockRejectedValueOnce(new Error("permission denied"));
      await store().loadTableView(ID, true);
      expect(state().detailsError?.message).toBe("permission denied");
      expect(state().details).toEqual(details);
      store().dismissDetailsError(ID);
      expect(state().detailsError).toBeNull();
    });

    describe("relations", () => {
      const ref = { schema: "public", table: "orders" };
      const details = { columns: [], indexes: [], constraints: [], comment: null, ddl: "" };
      const references: DbIncomingKey[] = [{
        schema: "public",
        table: "invoices",
        key: {
          name: "invoices_order_id_fkey", kind: "foreign_key", columns: ["order_id"], definition: "",
          references: { schema: "public", table: "orders", columns: ["id"], on_delete: "CASCADE", on_update: null },
        },
      }];

      beforeEach(() => {
        db.dbDescribeTable.mockResolvedValue(details);
        db.dbTableReferences.mockResolvedValue(references);
        db.dbSchema.mockResolvedValue({ schemas: [] });
      });

      it("reads incoming keys only once Relations shows, with the details, once", async () => {
        await store().openTable(ID, ref, "structure");
        expect(db.dbTableReferences).not.toHaveBeenCalled();
        await store().setTableView(ID, "relations");
        expect(db.dbDescribeTable).toHaveBeenCalledTimes(1);
        expect(db.dbTableReferences).toHaveBeenCalledWith(ID, null, ref);
        expect(state()).toMatchObject({ view: "relations", details, references, referencesError: null, detailsLoading: false });
        await store().setTableView(ID, "ddl");
        await store().setTableView(ID, "relations");
        await store().loadTableView(ID);
        expect(db.dbDescribeTable).toHaveBeenCalledTimes(1);
        expect(db.dbTableReferences).toHaveBeenCalledTimes(1);
        await store().loadTableView(ID, true);
        expect(db.dbDescribeTable).toHaveBeenCalledTimes(2);
        expect(db.dbTableReferences).toHaveBeenCalledTimes(2);
      });

      it("a refresh on another view drops the incoming keys, read again when Relations shows", async () => {
        await store().openTable(ID, ref, "relations");
        await store().setTableView(ID, "structure");
        expect(state().references).toEqual(references);
        await store().loadTableView(ID, true);
        expect(db.dbDescribeTable).toHaveBeenCalledTimes(2);
        expect(db.dbTableReferences).toHaveBeenCalledTimes(1);
        expect(state()).toMatchObject({ details, references: null, referencesError: null });
        await store().setTableView(ID, "relations");
        expect(db.dbTableReferences).toHaveBeenCalledTimes(2);
        expect(db.dbDescribeTable).toHaveBeenCalledTimes(2);
        expect(state().references).toEqual(references);
      });

      it("opened on Relations, reads the details and incoming keys together", async () => {
        await store().openTable(ID, ref, "relations");
        expect(db.dbDescribeTable).toHaveBeenCalledTimes(1);
        expect(db.dbTableReferences).toHaveBeenCalledTimes(1);
        expect(state()).toMatchObject({ details, references, detailsLoading: false });
      });

      it("a failed read of incoming keys keeps the details, and dismissing clears it", async () => {
        db.dbTableReferences.mockRejectedValueOnce(new Error("permission denied"));
        await store().openTable(ID, ref, "relations");
        expect(state().referencesError?.message).toBe("permission denied");
        expect(state()).toMatchObject({ details, detailsError: null, references: null, detailsLoading: false });
        await store().loadTableView(ID);
        expect(db.dbTableReferences).toHaveBeenCalledTimes(1);
        store().dismissDetailsError(ID);
        expect(state().referencesError).toBeNull();
        expect(state().details).toEqual(details);
      });

      it("reads incoming keys when Relations was picked while the details were loading", async () => {
        let finish: (d: typeof details) => void = () => {};
        db.dbDescribeTable.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
        const opening = store().openTable(ID, ref, "structure");
        await vi.waitFor(() => expect(state().detailsLoading).toBe(true));
        await store().setTableView(ID, "relations");
        expect(db.dbTableReferences).not.toHaveBeenCalled();
        finish(details);
        await opening;
        expect(db.dbTableReferences).toHaveBeenCalledTimes(1);
        expect(state()).toMatchObject({ details, references, detailsLoading: false });
      });
    });

    it("reads a table's details after its first rows on Data, once, for the grid's foreign-key marks", async () => {
      tables({ "public.orders": 1 });
      const details = { columns: [], indexes: [], constraints: [], comment: null, ddl: "" };
      db.dbDescribeTable.mockResolvedValue(details);
      await store().openTable(ID, { schema: "public", table: "orders" });
      expect(db.dbTableRows).toHaveBeenCalledTimes(1);
      expect(db.dbDescribeTable).toHaveBeenCalledTimes(1);
      expect(state().details).toEqual(details);
      await store().loadTableView(ID, true);
      expect(db.dbTableRows).toHaveBeenCalledTimes(2);
      expect(db.dbDescribeTable).toHaveBeenCalledTimes(1);
    });

    it("opens a table's SELECT as a query tab, and drafts land in a query tab, never a table's", async () => {
      tables({ "public.orders": 1 });
      await store().openTable(ID, { schema: "public", table: "orders" });
      const table = state().id;
      db.dbTableQueryText.mockResolvedValueOnce('SELECT * FROM "public"."orders" LIMIT 1000;');
      await store().openTableAsQuery(ID);
      expect(state()).toMatchObject({ name: "orders", table: null, text: 'SELECT * FROM "public"."orders" LIMIT 1000;' });
      store().selectTab(ID, table);
      const { tabId } = store().draft(ID, "postgres", "SELECT 2", "replace");
      expect(tabId).not.toBe(table);
      expect(tabs().find((t) => t.id === table)?.pendingDraft).toBeNull();
    });

    it("guards closing a running tab or one with staged edits, and cancels the run when closed", async () => {
      db.dbExecute.mockImplementation(() => new Promise(() => {}));
      expect(closeGuard(state())).toBeNull();
      store().stage(ID, { type: "add" });
      expect(closeGuard(state())).toBe("staged");
      const running = store().addTab(ID);
      void store().run(ID, "SELECT 1");
      await started();
      expect(closeGuard(state())).toBe("running");
      expect(tabSummaries(session())).toEqual([
        { id: tabs()[0].id, name: "Query 1", active: false, running: false, hasStagedEdits: true },
        { id: running, name: "Query 2", active: true, running: true, hasStagedEdits: false },
      ]);
      await store().closeTab(ID, running);
      expect(db.dbCancel).toHaveBeenCalledWith(ID, null);
      expect(names()).toEqual(["Query 1"]);
    });

    it("replaces the last tab with an empty one and activates a neighbour", async () => {
      const [a] = tabs();
      const b = store().addTab(ID);
      store().addTab(ID);
      store().selectTab(ID, b);
      await store().closeTab(ID, b);
      expect(names()).toEqual(["Query 1", "Query 3"]);
      expect(state().name).toBe("Query 3");
      await store().closeTab(ID, state().id);
      await store().closeTab(ID, a.id);
      expect(tabs()).toHaveLength(1);
      expect(state()).toMatchObject({ name: "Query 1", text: "" });
      expect(state().id).not.toBe(a.id);
    });

    it("drafts into a new named tab, or names the active one", () => {
      expect(store().draft(ID, "postgres", "SELECT 1", "replace", { newTab: true, tabName: "Agent" })).toEqual({ tabId: state().id, tabName: "Agent", placed: false });
      expect(names()).toEqual(["Query 1", "Agent"]);
      expect(state().pendingDraft).toBe("SELECT 1");
      store().draft(ID, "postgres", "SELECT 2", "append", { tabName: "Renamed" });
      expect(names()).toEqual(["Query 1", "Renamed"]);
      expect(state().pendingDraft).toBe("SELECT 1\n\nSELECT 2");
    });

    it("tracks an agent run on its tab: busy there, Run held in the others, staging locked only there", async () => {
      scripted({ "SELECT 1": selectOne(1) });
      const first = state().id;
      await store().run(ID, "SELECT 1");
      const second = store().addTab(ID);
      const release = hold();
      const agent = store().runAgent(ID, "postgres", "SELECT 5", 10, null);
      expect(tabSummaries(session()).map((t) => t.running)).toEqual([false, true]);
      expect(state()).toMatchObject({ id: second, runOwner: "agent" });
      store().stage(ID, { type: "add" });
      expect(state().edits).toBe(NO_EDITS);
      store().selectTab(ID, first);
      await store().run(ID, "SELECT 1");
      expect(db.dbExecute).toHaveBeenCalledTimes(2);
      store().stage(ID, { type: "add" });
      expect(state().edits.current.added).toHaveLength(1);
      release();
      await agent;
      expect(session().tabs.map((t) => t.runOwner)).toEqual([null, null]);
      expect(state().result?.rows).toEqual([[{ t: "int", v: 1 }]]);
    });

    it("restores each host's tab texts, names and active tab, not their results", async () => {
      scripted({ "SELECT 1": selectOne(1) });
      store().setText(ID, "SELECT 1");
      await store().run(ID, "SELECT 1");
      store().addTab(ID, { name: "Orders", text: "SELECT * FROM orders" });
      store().setRowLimit(ID, 100);
      store().selectTab(ID, tabs()[0].id);
      await store().close(ID);
      store().ensure(ID, "postgres");
      expect(tabs().map(({ name, text, rowLimit, result }) => ({ name, text, rowLimit, result }))).toEqual([
        { name: "Query 1", text: "SELECT 1", rowLimit: 1000, result: null },
        { name: "Orders", text: "SELECT * FROM orders", rowLimit: 100, result: null },
      ]);
      expect(state().name).toBe("Query 1");
    });

    it("saves tab drafts once typing pauses, not on every keystroke", () => {
      vi.useFakeTimers();
      try {
        const drafts = () => useDatabaseWorkbenchStore.getState().drafts.c1?.tabs.map((t) => t.text);
        flushDrafts();
        for (const text of ["S", "SE", "SEL"]) {
          store().setText(ID, text);
          vi.advanceTimersByTime(300);
        }
        expect(drafts()).toEqual([""]);
        vi.advanceTimersByTime(200);
        expect(drafts()).toEqual(["SEL"]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("gives each stored tab to one live session of the host, and each session saves only its own", async () => {
      const S2 = "s2";
      useSessionStore.setState({ sessions: [
        { id: ID, connectionId: "c1", connectionName: "db", status: "connected", type: "database" },
        { id: S2, connectionId: "c1", connectionName: "db", status: "connected", type: "database" },
      ] });
      store().setText(ID, "SELECT mine");
      const linked = store().addTab(ID, { name: "Saved", text: "SELECT saved", savedQueryId: "q1" });
      flushDrafts();
      store().ensure(S2, "postgres");
      const second = () => store().sessions[S2].tabs;
      expect(second().map(({ name, text, savedQueryId }) => ({ name, text, savedQueryId }))).toEqual([{ name: "Query 1", text: "", savedQueryId: null }]);
      store().setText(S2, "SELECT theirs");
      flushDrafts();
      await store().closeTab(ID, linked);
      store().setText(ID, "SELECT mine, edited");
      flushDrafts();
      const stored = () => useDatabaseWorkbenchStore.getState().drafts.c1.tabs.map((t) => t.text);
      expect(stored()).toEqual(["SELECT mine, edited", "SELECT theirs"]);
      await store().close(ID);
      await store().close(S2);
      store().ensure(ID, "postgres");
      expect(tabs().map((t) => t.text)).toEqual(["SELECT mine, edited", "SELECT theirs"]);
    });

    it("reports a query's result even when storage is full", async () => {
      const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
      vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        scripted({ "SELECT 1": selectOne(1) });
        await store().run(ID, "SELECT 1");
        expect(state().runError).toBeNull();
        expect(state().result?.rows).toEqual([[{ t: "int", v: 1 }]]);
        expect(setItem).toHaveBeenCalled();
      } finally {
        setItem.mockRestore();
      }
    });

    it("records every executed statement in the host's history, unless command history is off", async () => {
      db.dbStatements.mockResolvedValueOnce(split([0, 8], [10, 13]));
      scripted({ "SELECT 1": selectOne(1), BAD: new Error("syntax error") });
      await store().runAll(ID, "SELECT 1; BAD");
      const history = useDatabaseWorkbenchStore.getState().history;
      expect(history.map(({ hostId, sql, rows, durationMs, error }) => ({ hostId, sql, rows, durationMs, error }))).toEqual([
        { hostId: "c1", sql: "SELECT 1", rows: 1, durationMs: 3, error: undefined },
        { hostId: "c1", sql: "BAD", rows: null, durationMs: expect.any(Number), error: "syntax error" },
      ]);
      useToggleSettingsStore.setState({ values: { "command-history": false } });
      await store().run(ID, "SELECT 1");
      expect(useDatabaseWorkbenchStore.getState().history).toHaveLength(2);
    });
  });

  describe("tool tabs", () => {
    const orders = { schema: "public", table: "orders" };
    const tabs = () => session().tabs;
    const openTool = () => store().addTab(ID, { name: "Import", tool: { kind: "import", table: orders, schema: null } });

    it("a running tool marks its tab running, so the connection is busy and closing asks first", () => {
      const id = openTool();
      store().setToolRunning(ID, id, true);
      expect(state().runOwner).toBe("user");
      expect(closeGuard(state())).toBe("running");
      expect(isBusy(session())).toBe(true);
      store().setToolRunning(ID, id, false);
      expect(closeGuard(state())).toBeNull();
      expect(isBusy(session())).toBe(false);
    });

    it("opening a table from a tool tab keeps the tool and opens the table in its own tab", async () => {
      tables({ "public.orders": 1 });
      const id = openTool();
      await store().openTable(ID, orders);
      expect(tabs().find((t) => t.id === id)).toMatchObject({ table: null, tool: { kind: "import", table: orders } });
      expect(state()).toMatchObject({ table: orders, tool: null });
    });

    it("keeps its tool and target table across a restart", () => {
      const id = openTool();
      store().setToolTable(ID, id, { schema: "public", table: "users" });
      flushDrafts();
      useDatabaseStore.setState({ sessions: {} });
      store().ensure(ID, "postgres");
      expect(tabs().find((t) => t.id === id)?.tool).toEqual({ kind: "import", table: { schema: "public", table: "users" }, schema: null });
    });

    it("reloadTable reloads the schema and every open tab on that table", async () => {
      tables({ "public.orders": 1 });
      await store().openTable(ID, orders);
      openTool();
      db.dbSchema.mockClear();
      db.dbTableRows.mockClear();
      await store().reloadTable(ID, orders, null);
      expect(db.dbSchema).toHaveBeenCalledWith(ID, null);
      expect(db.dbTableRows).toHaveBeenCalledTimes(1);
    });

    it("openTool takes the blank tab, then focuses the tab already open on the same table", () => {
      store().openTool(ID, "import", { table: orders });
      expect(tabs()).toHaveLength(1);
      const first = state().id;
      expect(state()).toMatchObject({ name: "Import CSV · orders", tool: { kind: "import", table: orders }, database: null });
      store().addTab(ID);
      store().openTool(ID, "import", { table: orders });
      expect(state().id).toBe(first);
      expect(tabs()).toHaveLength(2);
    });

    it("openTool on another table or none opens a tab of its own", () => {
      store().setText(ID, "SELECT 1");
      store().openTool(ID, "import");
      expect(state()).toMatchObject({ name: "Import CSV", tool: { kind: "import", table: null } });
      store().openTool(ID, "import", { table: orders });
      expect(tabs().map((t) => t.name)).toEqual(["Query 1", "Import CSV", "Import CSV · orders"]);
      expect(state().tool).toEqual({ kind: "import", table: orders, schema: null });
    });

    it("openTool runs on the active tab's database unless told another", () => {
      store().setText(ID, "SELECT 1");
      store().addTab(ID, { database: "sales", text: "SELECT 2" });
      store().openTool(ID, "import");
      expect(state().database).toBe("sales");
      store().openTool(ID, "import", { table: orders, database: null });
      expect(state().database).toBeNull();
    });

    it("keeps its tool in the saved draft, and reads a draft saved before tools as none", () => {
      store().openTool(ID, "import", { table: orders });
      const draft = pickDraft(state());
      expect(draft.tool).toEqual({ kind: "import", table: orders, schema: null });
      const { tool: _, ...old } = { ...draft, id: "old" };
      useDatabaseStore.setState({ sessions: {} });
      useDatabaseWorkbenchStore.setState({ drafts: { c1: { tabs: [old as DbTabDraft], activeTabId: "old" } } });
      store().ensure(ID, "postgres");
      expect(state().tool).toBeNull();
    });

    it("closing a tool tab disposes its import and never cancels the session's own run", async () => {
      const dispose = vi.spyOn(useDatabaseImportStore.getState(), "dispose").mockResolvedValue(undefined);
      const id = openTool();
      store().setToolRunning(ID, id, true);
      await store().closeTab(ID, id);
      expect(dispose).toHaveBeenCalledWith(id);
      expect(db.dbCancel).not.toHaveBeenCalled();
      dispose.mockRestore();
    });

    it("an agent's draft never lands on an active tool tab", () => {
      store().setText(ID, "SELECT 1");
      const tool = openTool();
      const drafted = store().draft(ID, "postgres", "SELECT 2", "replace", { tabName: "Report" });
      expect(drafted.tabId).not.toBe(tool);
      expect(tabs().find((t) => t.id === drafted.tabId)).toMatchObject({ tool: null, table: null, name: "Report", pendingDraft: "SELECT 2" });
      expect(tabs().find((t) => t.id === tool)).toMatchObject({ name: "Import", text: "", pendingDraft: null });
    });

    it("an agent's run started on an active tool tab is tracked on a query tab, so closing the tool leaves it cancellable", async () => {
      const query = state().id;
      store().setText(ID, "SELECT 1");
      const tool = openTool();
      const release = hold();
      const agent = store().runAgent(ID, "postgres", "SELECT 5", 10, null);
      expect(tabs().find((t) => t.id === query)).toMatchObject({ runOwner: "agent" });
      expect(tabs().find((t) => t.id === tool)).toMatchObject({ runOwner: null, runStartedAt: null });
      expect(state().id).toBe(tool);
      await store().closeTab(ID, tool);
      expect(db.dbCancel).not.toHaveBeenCalled();
      expect(await store().cancelAgentRun(ID)).toBe(true);
      expect(db.dbCancel).toHaveBeenCalledWith(ID, null);
      release();
      await agent;
    });

    it("an agent's run with only a tool tab open takes a new query tab behind it", async () => {
      store().openTool(ID, "import");
      const tool = state().id;
      scripted({ "SELECT 5": selectOne(5) });
      await store().runAgent(ID, "postgres", "SELECT 5", 10, null);
      expect(tabs()).toHaveLength(2);
      expect(tabs()[1].tool).toBeNull();
      expect(state().id).toBe(tool);
    });

    it("lists a tool's tab to the agent with its kind", () => {
      const tool = openTool();
      expect(tabSummaries(session()).find((t) => t.id === tool)).toMatchObject({ tool: "import" });
      expect(tabSummaries(session())[0]).not.toHaveProperty("tool");
    });

    it("renames a tool tab with its target table while its name is still the generated one", () => {
      const users = { schema: "public", table: "users" };
      store().openTool(ID, "import", { table: orders });
      const id = state().id;
      store().setToolTable(ID, id, users);
      expect(state()).toMatchObject({ name: "Import CSV · users", tool: { kind: "import", table: users } });
      store().updateTab(ID, id, { name: "Monthly load" });
      store().setToolTable(ID, id, orders);
      expect(state()).toMatchObject({ name: "Monthly load", tool: { kind: "import", table: orders } });
    });

    it("a tool tab's database never changes", () => {
      const id = openTool();
      expect(store().setTabDatabase(ID, id, "billing")).toBe(false);
      expect(state().database).toBeNull();
    });

    it("exports the query tab's results while a tool's tab is active", async () => {
      scripted({ "SELECT 1": selectOne(1) });
      await store().run(ID, "SELECT 1");
      openTool();
      await store().exportResults(ID, "csv");
      expect(files.exportTextFile).toHaveBeenLastCalledWith("results.csv", "n\r\n1\r\n");
    });

    it("closing the session disposes every tool tab's import", async () => {
      const dispose = vi.spyOn(useDatabaseImportStore.getState(), "dispose").mockResolvedValue(undefined);
      const id = openTool();
      await store().close(ID);
      expect(dispose).toHaveBeenCalledWith(id);
      dispose.mockRestore();
    });
  });

  describe("table chunks", () => {
    const orders = { schema: "public", table: "orders" };
    const column = (name: string, primary_key: boolean): DbColumnNode =>
      ({ name, type_name: "int4", nullable: !primary_key, primary_key, generated: false, comparable: true });
    const keyed = schemaNode({ tables: [tableNode("orders", { columns: [column("id", true), column("name", false)] })] });
    const withSchema = () => setSession({ schemas: loadedSchemas([keyed]) });
    const sortBy = (column: string) => store().setTableBrowse(ID, { sort: nextSort(state().sort, column) });
    const filter: DbRowFilter = { conditions: [{ kind: "column", id: "c1", column: "n", op: "gt", values: ["5"] }], whereText: "" };
    const numbers = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);
    const pending = () => {
      let release = (_: DbRowsChunk) => {};
      db.dbTableRows.mockImplementationOnce(() => new Promise<DbRowsChunk>((done) => { release = done; }));
      return (next: DbRowsChunk) => release(next);
    };

    it("pages by the primary key, appends each chunk and reads the estimate", async () => {
      withSchema();
      db.dbTableRows.mockResolvedValueOnce(chunk(numbers(1, 500), true, ["500"])).mockResolvedValueOnce(chunk(numbers(501, 2)));
      db.dbTableCount.mockResolvedValueOnce(2_300_000);
      await store().openTable(ID, orders);
      expect(rowsRequest(0)).toMatchObject({ primaryKey: ["id"], after: null, offset: 0, limit: 500 });
      await vi.waitFor(() => expect(state().browse?.estimate).toBe(2_300_000));
      expect(db.dbTableCount).toHaveBeenCalledWith(ID, null, { ...orders, qualify: true }, NO_FILTER, false);
      await store().loadMoreRows(ID, state().id);
      expect(rowsRequest(1)).toMatchObject({ primaryKey: ["id"], after: ["500"], offset: 500 });
      expect(state().result?.rows).toHaveLength(502);
      expect(state().browse).toMatchObject({ more: false, loadingSince: null });
      await store().loadMoreRows(ID, state().id);
      expect(db.dbTableRows).toHaveBeenCalledTimes(2);
    });

    it("discards a chunk that finishes after a sort change", async () => {
      db.dbTableRows.mockResolvedValueOnce(chunk([1], true));
      await store().openTable(ID, orders);
      const release = pending();
      const more = store().loadMoreRows(ID, state().id);
      db.dbTableRows.mockResolvedValueOnce(chunk([9]));
      await sortBy("name");
      release(chunk([2]));
      await more;
      expect(state().result?.rows).toEqual([[{ t: "int", v: 9 }]]);
      expect(rowsRequest(2)).toMatchObject({ sort: { column: "name", descending: false }, offset: 0, after: null });
      expect(db.dbCancel).not.toHaveBeenCalled();
    });

    it("keeps the rows loaded when a later chunk fails, and retries only when asked", async () => {
      db.dbTableRows.mockResolvedValueOnce(chunk([1], true)).mockRejectedValueOnce(new Error("timeout"));
      await store().openTable(ID, orders);
      await store().loadMoreRows(ID, state().id);
      expect(state().browse?.error?.message).toBe("timeout");
      expect(state().runError).toBeNull();
      expect(state().result?.rows).toHaveLength(1);
      await store().loadMoreRows(ID, state().id);
      expect(db.dbTableRows).toHaveBeenCalledTimes(2);
      db.dbTableRows.mockResolvedValueOnce(chunk([2]));
      await store().loadMoreRows(ID, state().id, true);
      expect(state().result?.rows).toHaveLength(2);
      expect(state().browse?.error).toBeNull();
    });

    it("stops at 50,000 rows", async () => {
      db.dbTableRows.mockResolvedValueOnce(chunk(numbers(1, 50_000), true));
      await store().openTable(ID, orders);
      await store().loadMoreRows(ID, state().id);
      expect(db.dbTableRows).toHaveBeenCalledTimes(1);
      expect(atRowCap(state())).toBe(true);
    });

    it("cycles a column's sort and keeps it with the tab", async () => {
      tables({ "public.orders": 1 });
      await store().openTable(ID, orders);
      const sorts = [];
      for (let i = 0; i < 3; i++) {
        await sortBy("name");
        sorts.push(state().sort);
      }
      expect(sorts).toEqual([{ column: "name", descending: false }, { column: "name", descending: true }, null]);
      await sortBy("id");
      await sortBy("name");
      expect(state().sort).toEqual({ column: "name", descending: false });
      flushDrafts();
      expect(useDatabaseWorkbenchStore.getState().drafts.c1.tabs[0].sort).toEqual({ column: "name", descending: false });
    });

    it("reads a stored tab saved before sorting existed as unsorted", () => {
      useDatabaseStore.setState({ sessions: {} });
      const old = { id: "t1", name: "orders", text: "", rowLimit: 1000, savedQueryId: null, table: orders, view: "data", database: null };
      useDatabaseWorkbenchStore.setState({ drafts: { c1: { tabs: [old as unknown as DbTabDraft], activeTabId: "t1" } } });
      store().ensure(ID, "postgres");
      expect(state().sort).toBeNull();
    });

    it("restores a tab's saved filter, and reads one saved before filters existed as none", () => {
      useDatabaseStore.setState({ sessions: {} });
      const saved: DbTabDraft = { id: "t1", name: "orders", text: "", rowLimit: 1000, savedQueryId: null, table: orders, view: "data", database: null, sort: null, filter, tool: null };
      const { filter: _, ...old } = { ...saved, id: "t2" };
      useDatabaseWorkbenchStore.setState({ drafts: { c1: { tabs: [saved, old as DbTabDraft], activeTabId: "t1" } } });
      store().ensure(ID, "postgres");
      expect(session().tabs.map((t) => t.filter)).toEqual([filter, NO_FILTER]);
    });

    it("sends the filter with every chunk and count, keeps it with the tab, and asks no estimate for it", async () => {
      db.dbTableRows.mockResolvedValueOnce(chunk([1], true)).mockResolvedValueOnce(chunk([2], true)).mockResolvedValueOnce(chunk([3]));
      await store().openTable(ID, orders);
      expect(rowsRequest(0).filter).toBe(NO_FILTER);
      expect(db.dbTableCount).toHaveBeenCalledTimes(1);
      await store().setTableBrowse(ID, { filter });
      await store().loadMoreRows(ID, state().id);
      expect(rowsRequest(1)).toMatchObject({ filter, offset: 0 });
      expect(rowsRequest(2)).toMatchObject({ filter, offset: 1 });
      expect(state().result?.rows).toHaveLength(2);
      expect(db.dbTableCount).toHaveBeenCalledTimes(1);
      db.dbTableCount.mockResolvedValueOnce(42);
      await store().countRows(ID);
      expect(db.dbTableCount).toHaveBeenLastCalledWith(ID, null, { ...orders, qualify: true }, filter, true);
      expect(state().browse?.exact).toBe(42);
      flushDrafts();
      expect(useDatabaseWorkbenchStore.getState().drafts.c1.tabs[0].filter).toEqual(filter);
    });

    it("drops a chunk and an estimate that finish after a filter change", async () => {
      db.dbTableRows.mockResolvedValueOnce(chunk([1], true));
      let estimate = (_: number | null) => {};
      db.dbTableCount.mockImplementationOnce(() => new Promise<number | null>((done) => { estimate = done; }));
      await store().openTable(ID, orders);
      const release = pending();
      const more = store().loadMoreRows(ID, state().id);
      db.dbTableRows.mockResolvedValueOnce(chunk([9], true));
      await store().setTableBrowse(ID, { filter });
      release(chunk([2]));
      estimate(2_300_000);
      await more;
      await new Promise((r) => setTimeout(r));
      expect(state().result?.rows).toEqual([[{ t: "int", v: 9 }]]);
      expect(state().browse).toMatchObject({ estimate: null, more: true, loadingSince: null });
      expect(rowsRequest(2)).toMatchObject({ filter, offset: 0, after: null });
      expect(db.dbTableCount).toHaveBeenCalledTimes(1);
    });

    it("drops an exact count that finishes after a filter change", async () => {
      tables({ "public.orders": 1 });
      await store().openTable(ID, orders);
      let finish = (_: number | null) => {};
      db.dbTableCount.mockImplementationOnce(() => new Promise<number | null>((done) => { finish = done; }));
      const counting = store().countRows(ID);
      await store().setTableBrowse(ID, { filter });
      finish(1234);
      await counting;
      expect(state().browse?.exact).toBeNull();
    });

    it("asks before a filter drops staged edits, and keeps the search box's text until the filter applies", async () => {
      tables({ "public.orders": 1 });
      await store().openTable(ID, orders);
      store().setResultsFilter(ID, "door");
      store().stage(ID, { type: "add" });
      await store().setTableBrowse(ID, { filter, resultsFilter: "" });
      expect(state().discardPrompt).toBe(1);
      expect(state()).toMatchObject({ filter: NO_FILTER, resultsFilter: "door" });
      store().cancelHeld(ID, state().id);
      expect(state()).toMatchObject({ filter: NO_FILTER, resultsFilter: "door" });
      await store().setTableBrowse(ID, { filter, resultsFilter: "" });
      expect(db.dbTableRows).toHaveBeenCalledTimes(1);
      await store().confirmHeld(ID, state().id);
      expect(state()).toMatchObject({ filter, resultsFilter: "" });
      expect(db.dbTableRows).toHaveBeenCalledTimes(2);
    });

    it("opens the table's rendered SELECT, order and filter included, as a query tab, or says why it can't", async () => {
      withSchema();
      tables({ "public.orders": 1 });
      await store().openTable(ID, orders);
      const sort = { column: "name", descending: true };
      await store().setTableBrowse(ID, { sort, filter });
      const table = state().id;
      const text = 'SELECT * FROM "public"."orders" WHERE "n" > $1 ORDER BY "name" DESC LIMIT 1000;';
      db.dbTableQueryText.mockResolvedValueOnce(text);
      await store().openTableAsQuery(ID);
      expect(db.dbTableQueryText).toHaveBeenCalledWith(ID, null, {
        table: { ...orders, qualify: true }, primaryKey: ["id"], sort, filter, after: null, offset: 0, limit: 1000,
      });
      expect(state()).toMatchObject({ name: "orders", table: null, text, database: null });
      store().selectTab(ID, table);
      db.dbTableQueryText.mockRejectedValueOnce(new Error("the WHERE text ends the statement"));
      await store().openTableAsQuery(ID);
      expect(session().tabs).toHaveLength(2);
      expect(state().id).toBe(table);
      expect(state().runError?.message).toBe("the WHERE text ends the statement");
    });

    it("asks before a sort drops staged edits", async () => {
      tables({ "public.orders": 1 });
      await store().openTable(ID, orders);
      store().stage(ID, { type: "add" });
      await sortBy("n");
      expect(state().discardPrompt).toBe(1);
      expect(state().sort).toBeNull();
      await store().confirmHeld(ID, state().id);
      expect(state().sort).toEqual({ column: "n", descending: false });
      expect(db.dbTableRows).toHaveBeenCalledTimes(2);
    });

    it("counts every row as a run that Cancel stops", async () => {
      tables({ "public.orders": 1 });
      await store().openTable(ID, orders);
      let finish = (_: number | null) => {};
      db.dbTableCount.mockImplementationOnce(() => new Promise<number | null>((done) => { finish = done; }));
      const counting = store().countRows(ID);
      expect(state().runStartedAt).not.toBeNull();
      expect(db.dbTableCount).toHaveBeenLastCalledWith(ID, null, { ...orders, qualify: true }, NO_FILTER, true);
      await store().cancel(ID);
      expect(db.dbCancel).toHaveBeenCalledWith(ID, null);
      finish(1234);
      await counting;
      expect(state().browse?.exact).toBeNull();

      db.dbTableCount.mockResolvedValueOnce(1234);
      await store().countRows(ID);
      expect(state().browse?.exact).toBe(1234);
      expect(state().runStartedAt).toBeNull();
    });

    it("replaces previews by key, once per column, and exports whole values", async () => {
      withSchema();
      const preview = (text: string): DbValue => ({ t: "text_preview", v: { len: 5000, text } });
      const rowsWith: DbRowsChunk = {
        columns: [{ name: "id", type_name: "int8" }, { name: "name", type_name: "text" }],
        rows: [[{ t: "int", v: 1 }, preview("a")], [{ t: "int", v: 2 }, { t: "text", v: "b" }], [{ t: "int", v: 3 }, preview("c")]],
        more: false,
        after: null,
      };
      db.dbTableRows.mockResolvedValueOnce(rowsWith);
      await store().openTable(ID, orders);
      db.dbTableValues.mockResolvedValueOnce([{ t: "text", v: "a".repeat(5000) }, { t: "text", v: "c".repeat(5000) }]);
      await store().exportResults(ID, "csv");
      expect(db.dbTableValues).toHaveBeenCalledTimes(1);
      expect(db.dbTableValues).toHaveBeenCalledWith(ID, null, { schema: "public", table: "orders", primaryKey: ["id"] }, "name", [{ id: "1" }, { id: "3" }]);
      expect(files.exportTextFile).toHaveBeenCalledWith("orders.csv", `id,name\r\n1,${"a".repeat(5000)}\r\n2,b\r\n3,${"c".repeat(5000)}\r\n`);
      expect(state().result?.rows[0][1]).toEqual({ t: "text", v: "a".repeat(5000) });
    });

    it("keeps previews on a table without a primary key, or for a row that's gone, and says so", async () => {
      const preview: DbValue = { t: "text_preview", v: { len: 5000, text: "a" } };
      db.dbTableRows.mockResolvedValueOnce({ ...chunk([1]), rows: [[preview]] });
      await store().openTable(ID, orders);
      expect(await store().completeRows(ID, state().id, [0])).toEqual({ rows: [[preview]], partial: true, stale: false });
      expect(db.dbTableValues).not.toHaveBeenCalled();

      withSchema();
      db.dbTableRows.mockResolvedValueOnce({ columns: [{ name: "id", type_name: "int8" }, { name: "name", type_name: "text" }], rows: [[{ t: "int", v: 1 }, preview]], more: false, after: null });
      await store().loadTableView(ID, true);
      db.dbTableValues.mockResolvedValueOnce([null]);
      const gone = await store().completeRows(ID, state().id, [0]);
      expect(gone.partial).toBe(true);
      expect(gone.rows[0][1]).toEqual(preview);
    });

    const previewed = (more = false): DbRowsChunk => ({
      columns: [{ name: "id", type_name: "int8" }, { name: "name", type_name: "text" }],
      rows: [[{ t: "int", v: 1 }, { t: "text_preview", v: { len: 5000, text: "a" } }]],
      more,
      after: more ? ["1"] : null,
    });
    const whole: DbValue = { t: "text", v: "a".repeat(5000) };

    it("waits for the schema loading meanwhile, so the walk pages by the primary key", async () => {
      let done = (_: DbSchemaTree) => {};
      db.dbSchema.mockImplementationOnce(() => new Promise<DbSchemaTree>((r) => { done = r; }));
      const loading = store().loadSchema(ID, null);
      tables({ "public.orders": 1 });
      const opening = store().openTable(ID, orders);
      done({ schemas: [keyed] });
      await loading;
      await opening;
      expect(db.dbSchema).toHaveBeenCalledTimes(1);
      expect(rowsRequest(0).primaryKey).toEqual(["id"]);
    });

    it("keeps the headers when a sort fails, so the sort can be changed back", async () => {
      tables({ "public.orders": 1 });
      await store().openTable(ID, orders);
      db.dbTableRows.mockRejectedValueOnce(new Error("could not identify an ordering operator for type json"));
      await store().setTableBrowse(ID, { sort: { column: "n", descending: false } });
      expect(state().runError?.message).toContain("ordering operator");
      expect(state().result).toEqual({ columns: [{ name: "n", type_name: "int4" }], rows: [], summary: null });
    });

    it("drops whole values that arrive after a new walk started", async () => {
      withSchema();
      db.dbTableRows.mockResolvedValueOnce(previewed());
      await store().openTable(ID, orders);
      let answer = (_: (DbValue | null)[]) => {};
      db.dbTableValues.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
      const completing = store().completeRows(ID, state().id, [0]);
      db.dbTableRows.mockResolvedValueOnce(previewed());
      await store().setTableBrowse(ID, { sort: { column: "name", descending: false } });
      answer([whole]);
      const done = await completing;
      expect(done.stale).toBe(true);
      expect(state().result?.rows[0][1].t).toBe("text_preview");
    });

    it("keeps whole values loaded while the next chunk was on its way", async () => {
      withSchema();
      db.dbTableRows.mockResolvedValueOnce(previewed(true));
      await store().openTable(ID, orders);
      const release = pending();
      const more = store().loadMoreRows(ID, state().id);
      db.dbTableValues.mockResolvedValueOnce([whole]);
      expect((await store().completeRows(ID, state().id, [0])).stale).toBe(false);
      release(chunk([2]));
      await more;
      expect(state().result?.rows[0][1]).toEqual(whole);
      expect(state().result?.rows).toHaveLength(2);
    });

    it("runs a query in another tab while a chunk loads", async () => {
      const release = pending();
      const opening = store().openTable(ID, orders);
      store().addTab(ID);
      scripted({ "SELECT 1": selectOne(1) });
      await store().run(ID, "SELECT 1");
      expect(state().result?.rows).toEqual([[{ t: "int", v: 1 }]]);
      release(chunk([5]));
      await opening;
      expect(session().tabs[0].result?.rows).toEqual([[{ t: "int", v: 5 }]]);
    });
  });

  describe("databases", () => {
    const orders = { schema: "public", table: "orders" };
    const draft = (id: string, database: string | null): DbTabDraft =>
      ({ id, name: id, text: "", rowLimit: 1000, savedQueryId: null, table: null, view: "data", database, sort: null, filter: NO_FILTER, tool: null });
    const reopen = (engine: "postgres" | "mysql", tabs: DbTabDraft[] = [], activeTabId = tabs[0]?.id ?? "") => {
      useDatabaseStore.setState({ sessions: {} });
      useDatabaseWorkbenchStore.setState({ drafts: tabs.length ? { c1: { tabs, activeTabId } } : {} });
      store().ensure(ID, engine);
    };

    it("a query runs on its tab's database", async () => {
      scripted({ "SELECT 1": selectOne(1) });
      expect(store().setTabDatabase(ID, state().id, "billing")).toBe(true);
      await store().run(ID, "SELECT 1");
      expect(db.dbExecute).toHaveBeenCalledWith(ID, "billing", "SELECT 1", 1000, expect.any(Function), false, false, false);
      expect(db.dbEditSource).toHaveBeenCalledWith(ID, "billing", "SELECT 1");
    });

    it("a new tab opens on the active tab's database", () => {
      store().setTabDatabase(ID, state().id, "billing");
      store().addTab(ID);
      expect(state().database).toBe("billing");
      store().addTab(ID, { database: undefined });
      expect(state().database).toBe("billing");
      store().addTab(ID, { database: null });
      expect(state().database).toBeNull();
    });

    it("the same table in two databases opens two tabs", async () => {
      tables({ "public.orders": 1 });
      await store().openTable(ID, orders, "data", "a");
      await store().openTable(ID, orders, "data", "b");
      expect(session().tabs.map((t) => [t.name, t.database])).toEqual([["orders", "a"], ["orders", "b"]]);
      await store().openTable(ID, orders, "data", "a");
      expect(state().database).toBe("a");
      expect(db.dbTableRows.mock.calls.map((c) => c[1])).toEqual(["a", "b"]);
    });

    it("a cancel reaches the database the run is on, whichever tab is active", async () => {
      store().setTabDatabase(ID, state().id, "billing");
      const release = hold();
      const running = store().run(ID, "SELECT 1");
      await started();
      store().addTab(ID, { database: null });
      await store().cancel(ID);
      expect(db.dbCancel).toHaveBeenCalledWith(ID, "billing");
      release();
      await running;
    });

    it("the host's own database by name and by null opens one table tab", async () => {
      db.dbDatabases.mockResolvedValue({ default: "app", names: ["app", "billing"], complete: true });
      await store().loadDatabases(ID);
      tables({ "public.orders": 1 });
      await store().openTable(ID, orders);
      await store().openTable(ID, orders, "data", "app");
      expect(session().tabs.map((t) => [t.name, t.database])).toEqual([["orders", null]]);
      expect(store().setTabDatabase(ID, state().id, "billing")).toBe(false);
      store().addTab(ID, { database: "app" });
      expect(state().database).toBeNull();
    });

    it("a tab's database can't change while it runs or holds staged edits", async () => {
      const release = hold();
      const running = store().run(ID, "SELECT 1");
      await started();
      expect(store().setTabDatabase(ID, state().id, "billing")).toBe(false);
      release();
      await running;
      store().stage(ID, { type: "add" });
      expect(store().setTabDatabase(ID, state().id, "billing")).toBe(false);
      expect(state().database).toBeNull();
      store().stage(ID, { type: "discard" });
      expect(store().setTabDatabase(ID, state().id, "billing")).toBe(true);
      expect(state()).toMatchObject({ database: "billing", result: null, resultSql: null });
    });

    it("a stored tab on a database no longer shown opens with its error", async () => {
      reopen("postgres", [draft("own", null), draft("old", "gone")], "old");
      db.dbDatabases.mockResolvedValue({ default: "app", names: ["app"], complete: true });
      db.dbSchema.mockImplementation(async (_id: string, database: string | null) => {
        if (database === "gone") throw new Error("gone is not in Databases in the host's settings");
        return { schemas: [] };
      });
      await store().loadWorkspace(ID);
      expect(session().tabs.map((t) => [t.id, t.database])).toEqual([["own", null], ["old", "gone"]]);
      expect(schemaOf(session(), "gone").error?.message).toMatch(/Databases in the host's settings/);
      expect(schemaOf(session(), null)).toEqual({ tree: { schemas: [] }, loading: false, error: null });
      expect(tabState().status).toBe("connected");
    });

    it("a MySQL host without a database loads the list, not a whole-server schema", async () => {
      reopen("mysql");
      const databases = { default: null, names: ["app", "billing"], complete: true };
      db.dbDatabases.mockResolvedValue(databases);
      await store().loadSchema(ID, null, true);
      await store().loadWorkspace(ID);
      expect(session().databases).toEqual(databases);
      expect(db.dbSchema).not.toHaveBeenCalled();
    });

    it("a refresh reloads the list and every schema loaded so far", async () => {
      db.dbDatabases.mockResolvedValue({ default: "app", names: ["app", "billing", "crm"], complete: true });
      db.dbSchema.mockResolvedValue({ schemas: [] });
      await store().loadWorkspace(ID);
      await store().loadSchema(ID, "billing");
      vi.clearAllMocks();
      await store().reloadSchemas(ID);
      expect(db.dbDatabases).toHaveBeenCalledTimes(1);
      expect(db.dbSchema).toHaveBeenCalledTimes(2);
      expect(db.dbSchema).toHaveBeenCalledWith(ID, null);
      expect(db.dbSchema).toHaveBeenCalledWith(ID, "billing");
    });

    it("loads a table's details once and keeps a failure", async () => {
      const ref = { schema: "public", table: "orders" };
      const details = { columns: [], indexes: [], constraints: [], comment: null, ddl: "" };
      db.dbDescribeTable.mockResolvedValue(details);
      await store().loadTableDetails(ID, null, ref);
      await store().loadTableDetails(ID, null, ref);
      expect(db.dbDescribeTable).toHaveBeenCalledTimes(1);
      expect(session().tableDetails[tableDetailsKey(session(), null, ref)]).toEqual({ details, error: null, loading: false });
      const other = { schema: "public", table: "users" };
      db.dbDescribeTable.mockRejectedValueOnce(new Error("permission denied"));
      await store().loadTableDetails(ID, null, other);
      expect(session().tableDetails[tableDetailsKey(session(), null, other)]).toMatchObject({ details: null, error: new Error("permission denied"), loading: false });
    });

    it("a refresh empties the table details", async () => {
      db.dbDatabases.mockResolvedValue({ default: null, names: [], complete: true });
      db.dbSchema.mockResolvedValue({ schemas: [] });
      db.dbDescribeTable.mockResolvedValue({ columns: [], indexes: [], constraints: [], comment: null, ddl: "" });
      await store().loadTableDetails(ID, null, { schema: "public", table: "orders" });
      await store().reloadSchemas(ID);
      expect(session().tableDetails).toEqual({});
    });

    it("drops table details that finish after a refresh", async () => {
      const ref = { schema: "public", table: "orders" };
      let finish: (d: unknown) => void = () => {};
      db.dbDescribeTable.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      db.dbDatabases.mockResolvedValue({ default: null, names: [], complete: true });
      db.dbSchema.mockResolvedValue({ schemas: [] });
      const load = store().loadTableDetails(ID, null, ref);
      await store().reloadSchemas(ID);
      finish({ columns: [], indexes: [], constraints: [], comment: null, ddl: "" });
      await load;
      expect(session().tableDetails).toEqual({});
    });

    it("opens a definition in a new active tab", async () => {
      db.dbObjectDefinition.mockResolvedValue("CREATE FUNCTION f() ...");
      const object = { schema: "public", name: "f", kind: "function", arguments: "", table: null } as const;
      await store().openDefinition(ID, "crm", object);
      expect(db.dbObjectDefinition).toHaveBeenCalledWith(ID, "crm", object);
      expect(state()).toMatchObject({ name: "f()", text: "CREATE FUNCTION f() ...", database: "crm", runError: null });
      expect(session().tabs).toHaveLength(2);
    });

    it("a table opened while a definition loads keeps its own tab", async () => {
      let finish: (text: string) => void = () => {};
      db.dbObjectDefinition.mockReturnValueOnce(new Promise<string>((resolve) => { finish = resolve; }));
      tables({ "public.orders": 1 });
      const opening = store().openDefinition(ID, null, { schema: "public", name: "f", kind: "function", arguments: "a integer", table: null });
      await store().openTable(ID, { schema: "public", table: "orders" });
      finish("CREATE FUNCTION f(a integer) ...");
      await opening;
      expect(session().tabs.map((t) => [t.name, t.table?.table ?? null, t.text])).toEqual([
        ["orders", "orders", ""],
        ["f(a integer)", null, "CREATE FUNCTION f(a integer) ..."],
      ]);
      expect(state().name).toBe("f(a integer)");
    });

    it("a failed definition leaves its error on the new tab", async () => {
      db.dbObjectDefinition.mockRejectedValue(new Error("no such function"));
      await store().openDefinition(ID, null, { schema: "public", name: "f", kind: "function", arguments: "", table: null });
      expect(state()).toMatchObject({ name: "f()", text: "" });
      expect(state().runError?.message).toBe("no such function");
      expect(session().tabs).toHaveLength(2);
    });

    it("a refresh loads a database opened while the schema could not load", async () => {
      db.dbDatabases.mockResolvedValue({ default: "app", names: ["app", "billing", "crm"], complete: true });
      db.dbSchema.mockResolvedValue({ schemas: [] });
      await store().loadWorkspace(ID);
      tab("connecting");
      await store().loadSchema(ID, "crm");
      expect(db.dbSchema).not.toHaveBeenCalledWith(ID, "crm");
      tab("connected");
      await store().reloadSchemas(ID, [null, "crm"]);
      expect(schemaOf(session(), "crm")).toEqual({ tree: { schemas: [] }, loading: false, error: null });
    });

    it("loads object names one database at a time, each landing as it finishes", async () => {
      db.dbDatabases.mockResolvedValue({ default: "app", names: ["app", "billing", "crm"], complete: true });
      await store().loadDatabases(ID);
      const finish: Record<string, (tree: DbSchemaTree) => void> = {};
      db.dbObjectNames.mockImplementation((_id: string, database: string) => new Promise((resolve) => { finish[database] = resolve; }));
      const names: DbSchemaTree = { schemas: [schemaNode({ tables: [tableNode("orders")] })] };
      const loading = store().loadObjectNames(ID, ["billing", "crm"]);
      expect(db.dbObjectNames.mock.calls.map((c) => c[1])).toEqual(["billing"]);
      expect(session().objectNames.billing).toEqual({ tree: null, loading: true, error: null });
      finish.billing(names);
      await vi.waitFor(() => expect(db.dbObjectNames).toHaveBeenCalledTimes(2));
      expect(session().objectNames.billing).toEqual({ tree: names, loading: false, error: null });
      expect(db.dbObjectNames).toHaveBeenLastCalledWith(ID, "crm");
      finish.crm(names);
      await loading;
      expect(session().objectNames.crm.tree).toEqual(names);
    });

    it("records the databases a name search asked for, adding to one under way and starting over after it", async () => {
      const finish: Record<string, (tree: DbSchemaTree) => void> = {};
      db.dbObjectNames.mockImplementation((_id: string, database: string) => new Promise((resolve) => { finish[database] = resolve; }));
      const first = store().loadObjectNames(ID, ["billing", "crm"]);
      const second = store().loadObjectNames(ID, ["crm", "hr"]);
      expect(session().nameSearch).toEqual(["billing", "crm", "hr"]);
      finish.billing({ schemas: [] });
      await vi.waitFor(() => expect(finish.crm).toBeDefined());
      finish.crm({ schemas: [] });
      await vi.waitFor(() => expect(finish.hr).toBeDefined());
      finish.hr({ schemas: [] });
      await Promise.all([first, second]);
      void store().loadObjectNames(ID, ["sales"]);
      expect(session().nameSearch).toEqual(["sales"]);
    });

    it("skips object names for databases whose schema or names are loaded", async () => {
      db.dbDatabases.mockResolvedValue({ default: "app", names: ["app", "billing", "crm"], complete: true });
      db.dbSchema.mockResolvedValue({ schemas: [] });
      db.dbObjectNames.mockResolvedValue({ schemas: [] });
      await store().loadWorkspace(ID);
      await store().loadObjectNames(ID, ["billing"]);
      await store().loadObjectNames(ID, [null, "app", "billing", "crm"]);
      expect(db.dbObjectNames.mock.calls.map((c) => c[1])).toEqual(["billing", "crm"]);
    });

    it("keeps a failed database's names error and goes on to the next", async () => {
      db.dbObjectNames.mockRejectedValueOnce(new Error("permission denied")).mockResolvedValueOnce({ schemas: [] });
      await store().loadObjectNames(ID, ["billing", "crm"]);
      expect(session().objectNames.billing).toMatchObject({ tree: null, loading: false, error: new Error("permission denied") });
      expect(session().objectNames.crm).toEqual({ tree: { schemas: [] }, loading: false, error: null });
    });

    it("drops object names that finish after a refresh", async () => {
      let finish: (tree: DbSchemaTree) => void = () => {};
      db.dbObjectNames.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      db.dbDatabases.mockResolvedValue({ default: null, names: [], complete: true });
      db.dbSchema.mockResolvedValue({ schemas: [] });
      const load = store().loadObjectNames(ID, ["billing"]);
      await store().reloadSchemas(ID);
      finish({ schemas: [] });
      await load;
      expect(session().objectNames).toEqual({});
    });

    it("opening a table or a definition records it as the host's most recent object", async () => {
      tables({ "public.orders": 1, "public.active": 1 });
      db.dbSchema.mockResolvedValue({ schemas: [] });
      db.dbObjectNames.mockResolvedValue({ schemas: [schemaNode({ tables: [tableNode("active", { kind: "view" })] })] });
      db.dbObjectDefinition.mockResolvedValue("CREATE FUNCTION f(a integer) ...");
      await store().loadObjectNames(ID, ["crm"]);
      await store().openTable(ID, orders, "data", "billing");
      await store().openTable(ID, { schema: "public", table: "active" }, "data", "crm");
      await store().openDefinition(ID, null, { schema: "public", name: "f", kind: "function", arguments: "a integer", table: null });
      const key = { arguments: null, table: null, schema: "public" };
      expect(useDatabaseWorkbenchStore.getState().objects.c1.recent).toEqual([
        { ...key, database: null, kind: "routine", name: "f", arguments: "a integer" },
        { ...key, database: "crm", kind: "view", name: "active" },
        { ...key, database: "billing", kind: "table", name: "orders" },
      ]);
    });

    it("a view opened by its kind in a database whose names aren't loaded is recorded as a view", async () => {
      tables({ "public.active": 1 });
      db.dbSchema.mockResolvedValue({ schemas: [] });
      await store().openTable(ID, { schema: "public", table: "active" }, "data", "crm", "view");
      expect(db.dbObjectNames).not.toHaveBeenCalled();
      expect(useDatabaseWorkbenchStore.getState().objects.c1.recent).toEqual([
        { database: "crm", schema: "public", kind: "view", name: "active", arguments: null, table: null },
      ]);
    });

    it("stored drafts without database read as the host's own", () => {
      const { database: _, ...legacy } = draft("old", "x");
      reopen("postgres", [legacy as DbTabDraft]);
      expect(state()).toMatchObject({ id: "old", database: null });
    });
  });

  describe("transactions", () => {
    const opened = (statements: number, failed = false) => db.dbExecute.mockResolvedValueOnce({ open: true, statements, failed });
    const locks = (readOnly = false, connected = true) => transactionLocks(session(), { readOnly, connected });
    const lost = (...names: string[]) => i18n.t("database.transaction.lost", { database: formatList(names) });

    beforeEach(() => {
      db.dbExecute.mockResolvedValue(NO_TX);
    });

    it("opens, counts and commits a manual transaction", async () => {
      store().setManualCommit(ID, true);
      opened(1);
      await store().run(ID, "INSERT INTO t VALUES (1)");
      expect(db.dbExecute).toHaveBeenCalledWith(ID, null, "INSERT INTO t VALUES (1)", 1000, expect.any(Function), false, true, false);
      expect(activeTransaction(session())?.statements).toBe(1);
      let finish = () => {};
      db.dbEndTransaction.mockImplementationOnce(() => new Promise<DbTxState>((done) => { finish = () => done(NO_TX); }));
      const committing = store().endTransaction(ID, true);
      expect(activityOf(session())).toEqual({ kind: "committing" });
      expect(isBusy(session())).toBe(true);
      expect(locks().end).toBe("database.transaction.lock.busy");
      await store().run(ID, "SELECT 1");
      expect(db.dbExecute).toHaveBeenCalledTimes(1);
      finish();
      await committing;
      expect(db.dbEndTransaction).toHaveBeenCalledWith(ID, null, true);
      expect(session()).toMatchObject({ transactions: {}, ending: null });
      expect(isBusy(session())).toBe(false);
      expect(activeTransaction(session())).toBeNull();
    });

    it("refuses auto-commit while a transaction is open", async () => {
      store().setManualCommit(ID, true);
      opened(2);
      await store().run(ID, "UPDATE t SET a = 1");
      store().setManualCommit(ID, false);
      expect(session().manualCommit).toBe(true);
      expect(locks().mode).toBe("database.transaction.lock.endFirst");
      await store().endTransaction(ID, false);
      expect(db.dbEndTransaction).toHaveBeenCalledWith(ID, null, false);
      expect(locks().mode).toBeNull();
      store().setManualCommit(ID, false);
      expect(session().manualCommit).toBe(false);
    });

    it("forgets a transaction whose connection closed and says so", async () => {
      store().addTab(ID, { database: "billing" });
      store().setManualCommit(ID, true);
      opened(1);
      await store().run(ID, "INSERT INTO t VALUES (1)");
      expect(session().transactions).toEqual({ billing: { statements: 1, failed: false } });
      db.dbExecute.mockRejectedValueOnce(closed());
      await store().run(ID, "SELECT 1");
      expect(tabState().status).toBe("connected");
      expect(session().transactions).toEqual({});
      expect(appToast).toHaveBeenCalledTimes(1);
      expect(appToast).toHaveBeenCalledWith("warning", lost("billing"));
    });

    it("says once that the host's own transaction was lost, naming its database", async () => {
      setSession({ databases: { default: "app", names: ["app"], complete: true } });
      store().setManualCommit(ID, true);
      opened(1);
      await store().run(ID, "INSERT INTO t VALUES (1)");
      db.dbExecute.mockRejectedValueOnce(closed());
      await store().run(ID, "SELECT 1");
      expect(tabState().status).toBe("error");
      expect(session().transactions).toEqual({});
      expect(appToast).toHaveBeenCalledTimes(1);
      expect(appToast).toHaveBeenCalledWith("warning", lost("app"));
    });

    it("forgets every transaction when the session disconnects", async () => {
      store().setManualCommit(ID, true);
      opened(1);
      await store().run(ID, "INSERT INTO t VALUES (1)");
      store().addTab(ID, { database: "billing" });
      opened(3);
      await store().run(ID, "INSERT INTO t VALUES (2)");
      expect(openTransactionCount(session())).toBe(2);
      tab("disconnected");
      expect(session().transactions).toEqual({});
      expect(locks(false, false).end).toBe("database.transaction.lock.offline");
      tab("connected");
      expect(appToast).toHaveBeenCalledTimes(1);
      expect(appToast).toHaveBeenCalledWith("warning", lost(i18n.t("database.transaction.defaultDatabase"), "billing"));
    });

    it("drops a transaction without a toast when the user closes the session", async () => {
      opened(1);
      await store().run(ID, "INSERT INTO t VALUES (1)");
      useSessionStore.setState({ sessions: [] });
      expect(session().transactions).toEqual({});
      expect(appToast).not.toHaveBeenCalled();
    });

    it("follows a BEGIN typed in auto-commit mode, and reads it again when a statement in it fails", async () => {
      opened(0);
      await store().run(ID, "BEGIN");
      expect(db.dbExecute).toHaveBeenCalledWith(ID, null, "BEGIN", 1000, expect.any(Function), false, false, false);
      expect(activeTransaction(session())?.statements).toBe(0);
      db.dbExecute.mockRejectedValueOnce(new Error("deadlock detected"));
      await store().run(ID, "UPDATE t SET a = 1");
      expect(db.dbTransactionState).toHaveBeenCalledWith(ID, null);
      expect(activeTransaction(session())).toBeNull();
    });

    it("reports an export over a run, then the agent's run, then nothing", async () => {
      expect(activityOf(session())).toBeNull();
      const release = hold();
      const running = store().run(ID, "SELECT 1");
      await started();
      expect(activityOf(session())).toEqual({ kind: "running" });
      setSession({ tableExport: { table: "orders", rows: 3 } });
      expect(activityOf(session())).toEqual({ kind: "exporting", table: "orders", rows: 3 });
      setSession({ tableExport: null });
      release();
      await running;
      const releaseAgent = hold();
      const agent = store().runAgent(ID, "postgres", "SELECT 5", 10, null);
      expect(activityOf(session())).toEqual({ kind: "agent" });
      releaseAgent();
      await agent;
      expect(activityOf(session())).toBeNull();
    });

    it("reports an exact count as counting and a loading chunk as loading", async () => {
      tables({ "public.t": 1 });
      await store().openTable(ID, { schema: "public", table: "t" });
      let finish = () => {};
      db.dbTableCount.mockImplementationOnce(() => new Promise<number | null>((done) => { finish = () => done(1); }));
      const counting = store().countRows(ID);
      expect(activityOf(session())).toEqual({ kind: "counting" });
      finish();
      await counting;
      expect(activityOf(session())).toBeNull();
      db.dbTableRows.mockImplementationOnce(() => new Promise(() => {}));
      void store().loadTableView(ID, true);
      expect(activityOf(session())).toEqual({ kind: "loading" });
    });

    it("locks Commit alone once the server failed the transaction", async () => {
      store().setManualCommit(ID, true);
      opened(2, true);
      await store().run(ID, "RELEASE SAVEPOINT nope");
      expect(activeTransaction(session())).toEqual({ statements: 2, failed: true });
      expect(locks()).toEqual({ mode: "database.transaction.lock.endFirst", end: null, commit: "database.transaction.lock.failed" });
      expect(locks(false, false).commit).toBe("database.transaction.lock.offline");
    });

    it("reads the transaction again when a table read fails inside it", async () => {
      tables({ "public.t": 1 });
      await store().openTable(ID, { schema: "public", table: "t" });
      setSession({ transactions: { "": { statements: 2, failed: false } } });
      db.dbTableRows.mockRejectedValueOnce(new Error("Transaction was deadlocked and chosen as the victim"));
      await store().loadTableView(ID, true);
      expect(db.dbTransactionState).toHaveBeenCalledWith(ID, null);
      expect(session().transactions).toEqual({});
    });

    it("moves a transaction recorded under the host database's name to its key once the list names it", async () => {
      store().addTab(ID, { database: "app" });
      store().setManualCommit(ID, true);
      opened(1);
      await store().run(ID, "INSERT INTO t VALUES (1)");
      expect(Object.keys(session().transactions)).toEqual(["app"]);
      db.dbDatabases.mockResolvedValueOnce({ default: "app", names: ["app"], complete: true, cancelCloses: false });
      await store().loadDatabases(ID);
      expect(session().transactions).toEqual({ "": { statements: 1, failed: false } });
      expect(activeTransaction(session())?.statements).toBe(1);
      expect(transactionNames(session()).active).toBe("app");
    });

    describe("a cancel that closes the connection", () => {
      const listed = (cancelCloses: boolean) => setSession({ databases: { default: "app", names: ["app", "billing"], complete: true, cancelCloses } });
      const runSelect = async () => {
        const release = hold();
        const running = store().run(ID, "SELECT 1");
        await started();
        return async () => {
          release();
          await running;
        };
      };

      beforeEach(async () => {
        store().setManualCommit(ID, true);
        opened(1);
        await store().run(ID, "INSERT INTO t VALUES (1)");
      });

      it("asks first when it would roll back a transaction, and cancels once confirmed", async () => {
        listed(true);
        const finish = await runSelect();
        await store().cancel(ID);
        expect(db.dbCancel).not.toHaveBeenCalled();
        const asked = useTransactionCloseStore.getState().cancel;
        expect(asked).toMatchObject({ count: 1, database: "app" });
        asked?.proceed();
        expect(db.dbCancel).toHaveBeenCalledWith(ID, null);
        await finish();
      });

      it("asks before closing a tab whose query it would cancel, keeping the tab until confirmed", async () => {
        listed(true);
        const finish = await runSelect();
        const tabId = state().id;
        await store().closeTab(ID, tabId);
        expect(session().tabs.map((t) => t.id)).toContain(tabId);
        useTransactionCloseStore.getState().cancel?.proceed();
        await vi.waitFor(() => expect(db.dbCancel).toHaveBeenCalledWith(ID, null));
        expect(session().tabs.map((t) => t.id)).not.toContain(tabId);
        await finish();
      });

      it("does nothing when nothing is running", async () => {
        listed(true);
        await store().cancel(ID);
        expect(db.dbCancel).not.toHaveBeenCalled();
        expect(useTransactionCloseStore.getState().cancel).toBeNull();
      });

      it("cancels at once when the engine cancels in band, or no transaction is at stake", async () => {
        listed(false);
        const finish = await runSelect();
        await store().cancel(ID);
        expect(db.dbCancel).toHaveBeenCalledWith(ID, null);
        expect(useTransactionCloseStore.getState().cancel).toBeNull();
        await finish();
      });

      it("refuses the agent's cancel rather than roll back the user's transaction", async () => {
        listed(true);
        const release = hold();
        const agent = store().runAgent(ID, "postgres", "SELECT 5", 10, null);
        await expect(store().cancelAgentRun(ID)).rejects.toThrow("roll back the user's open transaction");
        expect(db.dbCancel).not.toHaveBeenCalled();
        release();
        await agent;
      });
    });

    it("locks the commit mode on a read-only host or while a manual transaction is open, and its end while busy or offline", async () => {
      expect(locks()).toEqual({ mode: null, end: null, commit: null });
      expect(locks(true).mode).toBe("database.transaction.lock.readOnly");
      expect(locks(false, false).end).toBe("database.transaction.lock.offline");
      store().setManualCommit(ID, true);
      opened(1);
      await store().run(ID, "INSERT INTO t VALUES (1)");
      expect(locks().mode).toBe("database.transaction.lock.endFirst");
      const release = hold();
      const running = store().run(ID, "SELECT 1");
      await started();
      expect(locks().end).toBe("database.transaction.lock.busy");
      release();
      await running;
    });
  });
});
