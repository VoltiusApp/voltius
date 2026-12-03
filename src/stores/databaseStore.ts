import { useEffect } from "react";
import { create } from "zustand";
import {
  dbCancel, dbClose, dbExecute, dbSchema, dbSplit,
  type DbColumn, type DbEvent, type DbExecSummary, type DbSchemaTree, type DbValue,
} from "@/services/database";
import { statementAt, tableSelectSql, type TableRef } from "@/lib/database/sql";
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
  rowLimit: number;
  resultsFilter: string;
}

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
  rowLimit: DEFAULT_ROW_LIMIT,
  resultsFilter: "",
});

const runs = new Map<string, symbol>();

export const useDatabaseStore = create<DatabaseStore>()((set, get) => {
  const patch = (sessionId: string, change: Partial<DbSessionState>) =>
    set((s) => {
      const current = s.sessions[sessionId];
      return current ? { sessions: { ...s.sessions, [sessionId]: { ...current, ...change } } } : s;
    });

  const session = (sessionId: string): DbSessionState | undefined => get().sessions[sessionId];

  const runnable = (sessionId: string) => {
    const s = session(sessionId);
    return s && !isRunning(s) && isConnected(sessionId) ? s : undefined;
  };

  const execute = (sessionId: string, sql: string, rowLimit: number) => {
    let current: DbResult = { columns: null, rows: [], summary: null };
    const show = (next: DbResult) => {
      current = next;
      patch(sessionId, { result: next });
    };
    return dbExecute(sessionId, sql, rowLimit, (event: DbEvent) => {
      if (event.kind === "begin_result") show({ columns: event.columns, rows: [], summary: null });
      else if (event.kind === "rows") show({ ...current, rows: current.rows.concat(event.rows) });
      else if (current.columns || !session(sessionId)?.result?.columns) show({ ...current, summary: event.summary });
    });
  };

  const runStatements = async (sessionId: string, statements: string[]) => {
    const start = runnable(sessionId);
    if (!start || statements.length === 0) return;
    const token = Symbol(sessionId);
    runs.set(sessionId, token);
    patch(sessionId, { runError: null, runStartedAt: Date.now(), result: null, resultsFilter: "" });
    try {
      for (const sql of statements) {
        if (runs.get(sessionId) !== token) break;
        await execute(sessionId, sql, start.rowLimit);
      }
    } catch (e) {
      patch(sessionId, { runError: failed(sessionId, e, runs.get(sessionId) !== token) });
    } finally {
      if (runs.get(sessionId) === token) runs.delete(sessionId);
      patch(sessionId, { runStartedAt: null });
    }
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
      if (!s) return;
      const sql = tableSelectSql(s.engine, ref, s.schema?.schemas.length ?? 1, s.rowLimit);
      patch(sessionId, { text: sql });
      await get().run(sessionId, sql);
    },

    cancel: async (sessionId) => {
      runs.delete(sessionId);
      await dbCancel(sessionId).catch(() => {});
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
