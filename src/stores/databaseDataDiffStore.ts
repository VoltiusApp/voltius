import { create } from "zustand";
import {
  dbDataDiff, dbDiffScriptClear, dbDiffScriptPath, type DbDataDiffProgress, type DbDataDiffRequest, type DbDataDiffSummary,
} from "@/services/database";
import { saveFileVia } from "@/services/saveFile";
import { fsCopy, fsReadFile } from "@/services/sftp";
import { NO_SIDES, OPEN_LIMIT_BYTES, type DiffSides } from "@/lib/database/diffModel";
import type { TableRef } from "@/lib/database/sql";
import { useDatabaseStore } from "@/stores/databaseStore";
import { registerToolDisposer } from "@/stores/databaseTools";
import { NO_RUN, runTool, tabStates, type ToolRunState } from "@/stores/databaseToolRun";
import { diffActions, diffFailed, openScript, sideActions, type DiffEnds, type DiffToolActions } from "./databaseDiffShared";

export interface DataDiffState extends ToolRunState<DbDataDiffProgress, DbDataDiffSummary>, DiffSides {
  /** The SQL leaves rows only in the target alone. */
  skipDeletes: boolean;
  actionError: Error | null;
}

export const NO_DATA_DIFF: DataDiffState = Object.freeze({
  ...NO_SIDES, ...NO_RUN, skipDeletes: false, actionError: null,
}) as DataDiffState;

/** The alignment SQL is asked for every time and kept until the comparison is replaced or its tab closes. */
export interface DataDiffRun extends DiffEnds { request: DbDataDiffRequest }

interface DatabaseDataDiffStore extends DiffToolActions<DataDiffRun> {
  diffs: Record<string, DataDiffState>;
  pickTable: (sessionId: string, tabId: string, table: TableRef | null) => void;
  setSkipDeletes: (tabId: string, skipDeletes: boolean) => void;
}

const readError = (e: unknown) => (e && typeof e === "object" && "message" in e ? new Error(String(e.message)) : e);

export const useDatabaseDataDiffStore = create<DatabaseDataDiffStore>()((set, get) => {
  const tabs = tabStates<DataDiffState>(() => get().diffs, (diffs) => set({ diffs }), NO_DATA_DIFF);
  const { state, put, edit } = tabs;
  const actions = diffActions(tabs);
  const scripts = new Map<string, { runId: string; path: string }>();

  const clear = (runId: string) => dbDiffScriptClear(runId).catch(() => {});
  const kept = (tabId: string) => {
    const path = scripts.get(tabId)?.path;
    const bytes = state(tabId)?.summary?.scriptBytes ?? null;
    return path && bytes !== null ? { path, bytes } : null;
  };
  const dropScript = (tabId: string) => {
    const script = scripts.get(tabId);
    scripts.delete(tabId);
    if (script) void actions.settled(tabId).then(() => clear(script.runId));
  };

  return {
    diffs: {},

    ...sideActions(tabs, (tabId) => {
      dropScript(tabId);
      return {};
    }),

    pickTable: (sessionId, tabId, table) => {
      if (edit(tabId, () => ({ actionError: null }))) {
        dropScript(tabId);
        useDatabaseStore.getState().setToolTable(sessionId, tabId, table);
      }
    },

    setSkipDeletes: (tabId, skipDeletes) => {
      if (edit(tabId, () => ({ skipDeletes, actionError: null }))) dropScript(tabId);
    },

    compare: async (sessionId, tabId, database, run) => {
      if (!actions.canCompare(sessionId, tabId, run)) return;
      dropScript(tabId);
      put(tabId, { actionError: null });
      const written: { script: { runId: string; path: string } | null } = { script: null };
      const { source, target, request } = run;
      const outcome = await runTool<DbDataDiffProgress, DbDataDiffSummary>(sessionId, tabId, database, tabs, async (runId, onProgress) => {
        const path = await dbDiffScriptPath(runId);
        written.script = { runId, path };
        return dbDataDiff({ source, target, request, path, runId, onProgress });
      }, (e) => diffFailed(sessionId, run, e));
      const { script } = written;
      if (!script) return;
      if (outcome === "done" && state(tabId)?.runId === script.runId) scripts.set(tabId, script);
      else void clear(script.runId);
    },

    saveSql: (tabId, fileName) => actions.script(tabId, async () => {
      const script = kept(tabId);
      if (script) await saveFileVia(fileName, (to) => fsCopy(script.path, to, crypto.randomUUID()));
    }),

    openSql: (sessionId, tabId, target, tabName) => actions.script(tabId, async () => {
      const script = kept(tabId);
      if (!script || script.bytes > OPEN_LIMIT_BYTES) return;
      const file = await fsReadFile(script.path, OPEN_LIMIT_BYTES).catch((e: unknown) => Promise.reject(readError(e)));
      if (state(tabId)) openScript(sessionId, target, file.content, tabName);
    }),

    cancel: tabs.cancel,

    dispose: async (tabId) => {
      dropScript(tabId);
      await tabs.dispose(tabId);
    },
  };
});

export const useDataDiffState = (tabId: string): DataDiffState => useDatabaseDataDiffStore((s) => s.diffs[tabId] ?? NO_DATA_DIFF);

registerToolDisposer("data-diff", (tabId) => useDatabaseDataDiffStore.getState().dispose(tabId));
