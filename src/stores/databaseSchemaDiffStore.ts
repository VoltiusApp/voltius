import { create } from "zustand";
import {
  dbSchemaDiff, dbSchemaDiffScript, type DbSchemaDiff, type DbSchemaDiffProgress,
} from "@/services/database";
import { exportTextFile } from "@/services/saveFile";
import { NO_SIDES, defaultPicks, withPicks, type DiffSides } from "@/lib/database/diffModel";
import { registerToolDisposer } from "@/stores/databaseTools";
import { NO_RUN, runTool, tabStates, toolLocked, type ToolRunState } from "@/stores/databaseToolRun";
import { diffActions, diffFailed, openScript, sideActions, type DiffEnds, type DiffToolActions } from "./databaseDiffShared";

export interface SchemaDiffState extends ToolRunState<DbSchemaDiffProgress, DbSchemaDiff>, DiffSides {
  /** Null until changed: every difference with SQL but the drops. */
  picked: readonly number[] | null;
  actionError: Error | null;
}

export const NO_SCHEMA_DIFF: SchemaDiffState = Object.freeze({
  ...NO_SIDES, ...NO_RUN, picked: null, actionError: null,
}) as SchemaDiffState;

export interface SchemaDiffRun extends DiffEnds { sourceSchema: string | null; targetSchema: string | null }

export const pickedOf = (state: SchemaDiffState): readonly number[] => state.picked ?? (state.summary ? defaultPicks(state.summary) : []);

interface DatabaseSchemaDiffStore extends DiffToolActions<SchemaDiffRun> {
  diffs: Record<string, SchemaDiffState>;
  pick: (tabId: string, indexes: readonly number[], on: boolean) => void;
}

export const useDatabaseSchemaDiffStore = create<DatabaseSchemaDiffStore>()((set, get) => {
  const tabs = tabStates<SchemaDiffState>(() => get().diffs, (diffs) => set({ diffs }), NO_SCHEMA_DIFF);
  const { state, put } = tabs;
  const actions = diffActions(tabs);

  const scriptOf = async (tabId: string) => {
    const current = state(tabId);
    const picked = current ? pickedOf(current) : [];
    if (!current?.summary?.sqlAvailable || picked.length === 0) return null;
    return dbSchemaDiffScript(current.summary, [...picked]);
  };

  return {
    diffs: {},

    ...sideActions(tabs, () => ({ picked: null })),

    compare: async (sessionId, tabId, database, run) => {
      if (!actions.canCompare(sessionId, tabId, run)) return;
      put(tabId, { picked: null, actionError: null });
      await runTool<DbSchemaDiffProgress, DbSchemaDiff>(sessionId, tabId, database, tabs, (runId, onProgress) =>
        dbSchemaDiff({ ...run, runId, onProgress }), (e) => diffFailed(sessionId, run, e));
    },

    pick: (tabId, indexes, on) => {
      const current = state(tabId);
      if (!current?.summary || toolLocked(current)) return;
      put(tabId, { picked: withPicks(current.summary, pickedOf(current), indexes, on), actionError: null });
    },

    saveSql: (tabId, fileName) => actions.script(tabId, async () => {
      const sql = await scriptOf(tabId);
      if (sql !== null) await exportTextFile(fileName, sql);
    }),

    openSql: (sessionId, tabId, target, tabName) => actions.script(tabId, async () => {
      const sql = await scriptOf(tabId);
      if (sql !== null && state(tabId)) openScript(sessionId, target, sql, tabName);
    }),

    cancel: tabs.cancel,

    dispose: async (tabId) => {
      await tabs.dispose(tabId);
    },
  };
});

export const useSchemaDiffState = (tabId: string): SchemaDiffState => useDatabaseSchemaDiffStore((s) => s.diffs[tabId] ?? NO_SCHEMA_DIFF);

registerToolDisposer("schema-diff", (tabId) => useDatabaseSchemaDiffStore.getState().dispose(tabId));
