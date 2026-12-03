import { useEffect } from "react";
import { create } from "zustand";
import {
  dbApplyChanges, dbCancel, dbClose, dbEditSource, dbExecute, dbExportTable, dbPreviewChanges, dbSchema, dbSplit,
  type DbColumn, type DbEditSource, type DbEvent, type DbExecSummary, type DbSchemaTree, type DbTableExportFormat, type DbValue,
} from "@/services/database";
import { qualifiesTable, statementAt, tableSelectSql, type TableRef } from "@/lib/database/sql";
import { exportFileName, formatResults, insertTarget, RESULTS_TABLE, type ResultExportFormat } from "@/lib/database/export";
import { applyDraft, draftChange, type DraftMode } from "@/lib/database/draft";
import { editInEditor } from "@/lib/database/sqlEditors";
import { exportTextFile, saveFileVia } from "@/services/saveFile";
import {
  NO_EDITS, blockedKey, changeCount, editPlan, isPlan, reduceEdits, requestedEdits, toChanges,
  type EditAction, type EditPlan, type RequestedChange, type StagedEdits, type StagedSummary,
} from "@/lib/database/editing";
import { backendErrorCode, describeError } from "@/services/backendErrors";
import { useSessionStore } from "@/stores/sessionStore";
import i18n from "@/i18n";
import type { DatabaseEngine, TerminalSession } from "@/types";

export type DbConnectionStatus = TerminalSession["status"];

export const ROW_LIMITS = [100, 1000, 10000] as const;
export const DEFAULT_ROW_LIMIT = 1000;

/** One result set, or a statement's outcome when it returned none (`columns` null). */
export interface DbResult {
  columns: DbColumn[] | null;
  rows: DbValue[][];
  summary: DbExecSummary | null;
}

export interface DbSessionState {
  engine: DatabaseEngine;
  schema: DbSchemaTree | null;
  schemaLoading: boolean;
  schemaError: Error | null;
  text: string;
  result: DbResult | null;
  runError: Error | null;
  runStartedAt: number | null;
  runOwner: RunOwner | null;
  rowLimit: number;
  resultsFilter: string;
  /** The table a result came from, when it was opened from the schema. */
  resultTable: TableRef | null;
  tableExport: DbTableExport | null;
  /** Drafted text waiting for the editor to mount; it lands there as one undo step. */
  pendingDraft: string | null;
  /** The statement that produced `result`, re-run after its edits are applied. */
  resultSql: string | null;
  editSource: DbEditSource | null;
  edits: StagedEdits;
  applying: boolean;
  /** Staged changes a run waits to discard, until the user confirms or cancels. */
  discardPrompt: number | null;
}

export type RunOwner = "user" | "agent";

export interface DbTableExport { table: string; rows: number }

interface DatabaseStore {
  sessions: Record<string, DbSessionState>;
  ensure: (sessionId: string, engine: DatabaseEngine) => void;
  close: (sessionId: string) => Promise<void>;
  setText: (sessionId: string, text: string) => void;
  setRowLimit: (sessionId: string, rowLimit: number) => void;
  setResultsFilter: (sessionId: string, filter: string) => void;
  dismissRunError: (sessionId: string) => void;
  loadSchema: (sessionId: string, force?: boolean) => Promise<void>;
  run: (sessionId: string, statementSql: string) => Promise<void>;
  runAll: (sessionId: string, sql?: string) => Promise<void>;
  runAtCursor: (sessionId: string, from: number, to?: number) => Promise<void>;
  openTable: (sessionId: string, ref: TableRef) => Promise<void>;
  cancel: (sessionId: string) => Promise<void>;
  /** One read-only statement for the agent, tracked like a user run; rejects while the tab is busy. */
  runAgent: (sessionId: string, engine: DatabaseEngine, sql: string, rowLimit: number) => Promise<DbResult>;
  /** False when nothing runs; rejects when the running work is the user's. */
  cancelAgentRun: (sessionId: string) => Promise<boolean>;
  /** True when the text went into a mounted editor, false when it waits for the editor to mount. */
  draft: (sessionId: string, engine: DatabaseEngine, sql: string, mode: DraftMode) => boolean;
  placePendingDraft: (sessionId: string) => void;
  exportResults: (sessionId: string, format: ResultExportFormat) => Promise<void>;
  exportTable: (sessionId: string, ref: TableRef, format: DbTableExportFormat) => Promise<void>;
  cancelExport: (sessionId: string) => Promise<void>;
  stage: (sessionId: string, action: EditAction) => void;
  /** Stages an agent's changes through the grid's own actions; throws why they can't be. */
  stageRequested: (sessionId: string, changes: readonly RequestedChange[], readOnly: boolean) => Promise<StagedSummary>;
  previewChanges: (sessionId: string, plan: EditPlan) => Promise<string[]>;
  /** Resolves true once applied and the result re-run; a failure lands in `runError`, edits kept. */
  applyChanges: (sessionId: string, plan: EditPlan) => Promise<boolean>;
  confirmDiscard: (sessionId: string) => Promise<void>;
  cancelDiscard: (sessionId: string) => void;
}

const toError = (e: unknown) => (e instanceof Error ? e : new Error(String(e)));

/** A closed backend session moves the tab to its reconnect overlay; the workspace state stays. */
const failed = (sessionId: string, e: unknown, cancelled = false): Error => {
  if (backendErrorCode(e) !== "db-closed") return toError(e);
  const error = cancelled ? new Error(i18n.t("database.workspace.cancelledClosed")) : toError(e);
  useSessionStore.getState().markError(sessionId, describeError(error, i18n.t), "db-closed");
  return error;
};

export const isRunning = (s: DbSessionState) => s.runStartedAt !== null;

/** A query, a table export or an apply holds the connection. */
export const isBusy = (s: DbSessionState) => isRunning(s) || s.tableExport !== null || s.applying;

/** The i18n key of why staged edits can't change now: an apply or a run, the agent's included, holds the result. */
export const editLock = (s: DbSessionState): string | null =>
  s.applying ? "database.workspace.edit.applying" : isRunning(s) ? "database.export.busy" : null;


const connectionStatus = (sessions: TerminalSession[], sessionId: string): DbConnectionStatus =>
  sessions.find((x) => x.id === sessionId)?.status ?? "disconnected";

const isConnected = (sessionId: string) => connectionStatus(useSessionStore.getState().sessions, sessionId) === "connected";

const freshSession = (engine: DatabaseEngine): DbSessionState => ({
  engine,
  schema: null,
  schemaLoading: false,
  schemaError: null,
  text: "",
  result: null,
  runError: null,
  runStartedAt: null,
  runOwner: null,
  rowLimit: DEFAULT_ROW_LIMIT,
  resultsFilter: "",
  resultTable: null,
  tableExport: null,
  pendingDraft: null,
  resultSql: null,
  editSource: null,
  edits: NO_EDITS,
  applying: false,
  discardPrompt: null,
});

const runs = new Map<string, symbol>();
const awaitingDiscard = new Map<string, () => Promise<void>>();
const tableExports = new Map<string, symbol>();

const stopping = (tokens: Map<string, symbol>) => async (sessionId: string) => {
  tokens.delete(sessionId);
  await dbCancel(sessionId).catch(() => {});
};

export const useDatabaseStore = create<DatabaseStore>()((set, get) => {
  const patch = (sessionId: string, change: Partial<DbSessionState>) =>
    set((s) => {
      const current = s.sessions[sessionId];
      return current ? { sessions: { ...s.sessions, [sessionId]: { ...current, ...change } } } : s;
    });

  const session = (sessionId: string): DbSessionState | undefined => get().sessions[sessionId];

  const runnable = (sessionId: string) => {
    const s = session(sessionId);
    return s && !isBusy(s) && isConnected(sessionId) ? s : undefined;
  };

  const execute = async (sessionId: string, sql: string, rowLimit: number, readOnly: boolean, show: (next: DbResult) => void) => {
    let current: DbResult = { columns: null, rows: [], summary: null };
    const update = (next: DbResult) => {
      current = next;
      show(next);
    };
    await dbExecute(sessionId, sql, rowLimit, (event: DbEvent) => {
      if (event.kind === "begin_result") update({ columns: event.columns, rows: [], summary: null });
      else if (event.kind === "rows") update({ ...current, rows: current.rows.concat(event.rows) });
      else update({ ...current, summary: event.summary });
    }, readOnly);
    return current;
  };

  const showResult = (sessionId: string, sql: string) => (next: DbResult) => {
    if (next.columns || !session(sessionId)?.result?.columns) patch(sessionId, { result: next, resultSql: next.columns ? sql : null });
  };

  const tracked = async <T>(sessionId: string, owner: RunOwner, change: Partial<DbSessionState>, body: (live: () => boolean) => Promise<T>) => {
    const token = Symbol(sessionId);
    const live = () => runs.get(sessionId) === token;
    runs.set(sessionId, token);
    patch(sessionId, { ...change, runStartedAt: Date.now(), runOwner: owner });
    try {
      return await body(live);
    } catch (e) {
      throw failed(sessionId, e, !live());
    } finally {
      if (live()) runs.delete(sessionId);
      patch(sessionId, { runStartedAt: null, runOwner: null });
    }
  };

  /** Holds `retry` behind the discard prompt when changes are staged; true when it did. */
  const asksFirst = (sessionId: string, retry: () => Promise<void>) => {
    const count = changeCount(session(sessionId)?.edits.current ?? NO_EDITS.current);
    if (count === 0) return false;
    awaitingDiscard.set(sessionId, retry);
    patch(sessionId, { discardPrompt: count });
    return true;
  };

  const settleDiscard = (sessionId: string, change: Partial<DbSessionState>) => {
    const retry = awaitingDiscard.get(sessionId);
    awaitingDiscard.delete(sessionId);
    patch(sessionId, { ...change, discardPrompt: null });
    return retry;
  };

  const runStatements = async (sessionId: string, statements: string[]) => {
    const start = runnable(sessionId);
    if (!start || statements.length === 0 || asksFirst(sessionId, () => runStatements(sessionId, statements))) return;
    const fresh = {
      runError: null, result: null, resultsFilter: "", resultTable: null,
      resultSql: null, editSource: null, edits: NO_EDITS,
    };
    await tracked(sessionId, "user", fresh, async (live) => {
      for (const sql of statements) {
        if (!live()) break;
        await execute(sessionId, sql, start.rowLimit, false, showResult(sessionId, sql));
      }
      const done = session(sessionId);
      if (done?.result?.columns && done.resultSql && live()) {
        const editSource = done.resultTable ?? await dbEditSource(sessionId, done.resultSql).catch(() => null);
        if (live()) patch(sessionId, { editSource });
      }
    }).catch((runError: Error) => patch(sessionId, { runError }));
  };

  const split = async (sessionId: string, sql: string) => {
    const s = session(sessionId);
    if (!s || !sql.trim()) return [];
    try {
      return await dbSplit(s.engine, sql);
    } catch (e) {
      patch(sessionId, { runError: toError(e) });
      return [];
    }
  };

  return {
    sessions: {},

    ensure: (sessionId, engine) => {
      if (!session(sessionId)) set((s) => ({ sessions: { ...s.sessions, [sessionId]: freshSession(engine) } }));
    },

    close: async (sessionId) => {
      runs.delete(sessionId);
      awaitingDiscard.delete(sessionId);
      tableExports.delete(sessionId);
      set((s) => {
        const { [sessionId]: _, ...rest } = s.sessions;
        return { sessions: rest };
      });
      await dbClose(sessionId).catch(() => {});
    },

    setText: (sessionId, text) => patch(sessionId, { text }),
    setRowLimit: (sessionId, rowLimit) => patch(sessionId, { rowLimit }),
    setResultsFilter: (sessionId, resultsFilter) => patch(sessionId, { resultsFilter }),
    dismissRunError: (sessionId) => patch(sessionId, { runError: null }),

    loadSchema: async (sessionId, force = false) => {
      const s = session(sessionId);
      if (!s || s.schemaLoading || (s.schema && !force) || !isConnected(sessionId)) return;
      patch(sessionId, { schemaLoading: true, schemaError: null });
      try {
        patch(sessionId, { schema: await dbSchema(sessionId), schemaLoading: false });
      } catch (e) {
        patch(sessionId, { schemaError: failed(sessionId, e), schemaLoading: false });
      }
    },

    run: (sessionId, statementSql) => runStatements(sessionId, statementSql.trim() ? [statementSql] : []),

    runAll: async (sessionId, sql) => {
      const text = sql ?? session(sessionId)?.text ?? "";
      const ranges = await split(sessionId, text);
      await runStatements(sessionId, ranges.map(([a, b]) => text.slice(a, b)));
    },

    runAtCursor: async (sessionId, from, to = from) => {
      const text = session(sessionId)?.text ?? "";
      if (from !== to) return get().runAll(sessionId, text.slice(Math.min(from, to), Math.max(from, to)));
      const range = statementAt(await split(sessionId, text), from);
      if (range) await get().run(sessionId, text.slice(range[0], range[1]));
    },

    openTable: async (sessionId, ref) => {
      const s = runnable(sessionId);
      if (!s || asksFirst(sessionId, () => get().openTable(sessionId, ref))) return;
      const sql = tableSelectSql(s.engine, ref, s.rowLimit);
      patch(sessionId, { text: sql });
      const running = get().run(sessionId, sql);
      patch(sessionId, { resultTable: ref });
      await running;
    },

    cancel: stopping(runs),

    runAgent: (sessionId, engine, sql, rowLimit) => {
      get().ensure(sessionId, engine);
      if (!runnable(sessionId)) return Promise.reject(new Error("the database tab is busy with another query or export; try again once it finishes"));
      return tracked(sessionId, "agent", {}, () => execute(sessionId, sql, rowLimit, true, () => {}));
    },

    cancelAgentRun: async (sessionId) => {
      const s = session(sessionId);
      if (!s || !isBusy(s)) return false;
      if (s.runOwner !== "agent") throw new Error("That query was started by the user; only the user can cancel it");
      await get().cancel(sessionId);
      return true;
    },

    draft: (sessionId, engine, sql, mode) => {
      get().ensure(sessionId, engine);
      if (editInEditor(sessionId, (doc, cursor) => draftChange(doc, cursor, sql, mode))) return true;
      const s = session(sessionId);
      const base = s?.pendingDraft ?? s?.text ?? "";
      patch(sessionId, { pendingDraft: applyDraft(base, draftChange(base, { from: base.length, to: base.length }, sql, mode)) });
      return false;
    },

    placePendingDraft: (sessionId) => {
      const pending = session(sessionId)?.pendingDraft;
      if (pending == null) return;
      if (editInEditor(sessionId, (doc) => ({ from: 0, to: doc.length, insert: pending }))) patch(sessionId, { pendingDraft: null });
    },

    exportResults: async (sessionId, format) => {
      const s = session(sessionId);
      const columns = s?.result?.columns;
      if (!s?.result || !columns) return;
      const { engine, resultTable } = s;
      const table = insertTarget(engine, resultTable);
      const content = formatResults(format, { engine, table, columns, rows: s.result.rows });
      await exportTextFile(exportFileName(resultTable?.table ?? RESULTS_TABLE, format), content);
    },

    exportTable: async (sessionId, ref, format) => {
      const s = runnable(sessionId);
      if (!s) return;
      const target = { ...ref, qualify: qualifiesTable(s.engine) };
      await saveFileVia(exportFileName(ref.table, format), async (path) => {
        if (!runnable(sessionId)) return false;
        const token = Symbol(sessionId);
        tableExports.set(sessionId, token);
        const progress = (rows: number) => {
          if (tableExports.get(sessionId) === token) patch(sessionId, { tableExport: { table: ref.table, rows } });
        };
        progress(0);
        try {
          await dbExportTable(sessionId, target, format, path, progress);
          return true;
        } catch (e) {
          const cancelled = tableExports.get(sessionId) !== token;
          const error = failed(sessionId, e, cancelled);
          if (cancelled) return false;
          throw error;
        } finally {
          if (tableExports.get(sessionId) === token) tableExports.delete(sessionId);
          patch(sessionId, { tableExport: null });
        }
      });
    },

    cancelExport: stopping(tableExports),

    stage: (sessionId, action) => {
      const s = session(sessionId);
      if (s && !editLock(s)) patch(sessionId, { edits: reduceEdits(s.edits, action) });
    },

    stageRequested: async (sessionId, changes, readOnly) => {
      const s = session(sessionId);
      const columns = s?.result?.columns ?? null;
      const planned = s ? editPlan(s.engine, s.schema, s.editSource, columns, readOnly) : "noTable";
      const blocked = blockedKey(s ? editLock(s) : null, planned);
      if (blocked || !s?.result || !columns || !isPlan(planned)) {
        throw new Error(i18n.t(blocked ?? "database.workspace.edit.blocked.noTable", { lng: "en" }));
      }
      const requested = requestedEdits(planned, columns, s.result.rows, s.edits.current, changes);
      if ("errors" in requested) throw new Error(requested.errors.join("; "));
      for (const action of requested.actions) get().stage(sessionId, action);
      const staged = { insert: 0, update: 0, delete: 0 };
      for (const change of changes) staged[change.kind] += 1;
      return {
        table: { schema: planned.target.schema, name: planned.target.table },
        staged,
        pending: changeCount(session(sessionId)?.edits.current ?? NO_EDITS.current),
        ...(await get().previewChanges(sessionId, planned).then(
          (statements) => ({ statements }),
          (e: unknown) => ({ statements: [], previewError: toError(e).message }),
        )),
      };
    },

    previewChanges: async (sessionId, plan) => {
      const s = session(sessionId);
      if (!s?.result) return [];
      return dbPreviewChanges(sessionId, plan.target, toChanges(plan, s.result.rows, s.edits.current));
    },

    applyChanges: async (sessionId, plan) => {
      const s = runnable(sessionId);
      const changes = s?.result ? toChanges(plan, s.result.rows, s.edits.current) : [];
      if (!s || s.applying || changes.length === 0) return false;
      patch(sessionId, { applying: true, runError: null });
      try {
        await dbApplyChanges(sessionId, plan.target, changes);
      } catch (e) {
        patch(sessionId, { applying: false, runError: failed(sessionId, e) });
        return false;
      }
      patch(sessionId, { applying: false, edits: NO_EDITS });
      if (s.resultSql) await get().run(sessionId, s.resultSql);
      return true;
    },

    confirmDiscard: async (sessionId) => {
      if (!runnable(sessionId)) return;
      await settleDiscard(sessionId, { edits: NO_EDITS })?.();
    },

    cancelDiscard: (sessionId) => {
      settleDiscard(sessionId, {});
    },
  };
});

export function useDbSession(sessionId: string): DbSessionState | undefined {
  return useDatabaseStore((s) => s.sessions[sessionId]);
}

export function useWorkspaceSession(sessionId: string, engine: DatabaseEngine) {
  const ensure = useDatabaseStore((s) => s.ensure);
  const loadSchema = useDatabaseStore((s) => s.loadSchema);
  const session = useDbSession(sessionId);
  const status = useSessionStore((s) => connectionStatus(s.sessions, sessionId));
  const connected = status === "connected";
  const exists = !!session;
  useEffect(() => ensure(sessionId, engine), [ensure, sessionId, engine]);
  useEffect(() => {
    if (connected && exists) void loadSchema(sessionId);
  }, [connected, exists, loadSchema, sessionId]);
  return { session, status, connected };
}
