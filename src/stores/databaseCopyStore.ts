import { create } from "zustand";
import {
  dbCopyPlan, dbCopyTable, type DbCopyMode, type DbCopyPlan, type DbCopyProgress, type DbCopyRequest, type DbCopySummary,
  type DbWriteEffects,
} from "@/services/database";
import { NO_WRITE_EFFECTS } from "@/lib/database/writeEffects";
import { NO_SIDES, type DiffSides } from "@/lib/database/diffModel";
import type { TableRef } from "@/lib/database/sql";
import { toError, useDatabaseStore } from "@/stores/databaseStore";
import { registerToolDisposer } from "@/stores/databaseTools";
import { NO_RUN, runTool, tabStates, toolLocked, type ToolRunState } from "@/stores/databaseToolRun";
import { diffActions, diffFailed, onTarget, sideActions, type DiffEnds, type DiffSideActions } from "./databaseDiffShared";

export interface CopyRun extends DiffEnds { request: DbCopyRequest }

/** `key` is the run the plan was asked for; plan and error stay null while it is being made, `waiting` while a side is busy. */
export interface CopyPreview { key: string; plan: DbCopyPlan | null; error: Error | null; waiting: DbCopyProgress | null }

/** `read` is what the source phase spooled, so the write can show how far it is. */
export type CopyProgress = DbCopyProgress & { read?: { rows: number; bytes: number } };

export interface CopyState extends ToolRunState<CopyProgress, DbCopySummary>, DiffSides {
  /** Null follows the source table's name. */
  targetName: string | null;
  /** Null lets the plan pick: Create when the target table is missing, else Append. */
  mode: DbCopyMode | null;
  preview: CopyPreview | null;
  actionError: Error | null;
  /** The last run's target, as its plan named it: whether a stop left what was written. */
  effects: DbWriteEffects;
}

export const NO_COPY: CopyState = Object.freeze({
  ...NO_SIDES, ...NO_RUN, targetName: null, mode: null, preview: null, actionError: null, effects: NO_WRITE_EFFECTS,
}) as CopyState;

export const copyKey = (run: CopyRun) => JSON.stringify(run);

interface DatabaseCopyStore extends DiffSideActions {
  copies: Record<string, CopyState>;
  pickTable: (sessionId: string, tabId: string, table: TableRef | null) => void;
  setTargetName: (tabId: string, name: string) => void;
  setMode: (tabId: string, mode: DbCopyMode) => void;
  preview: (tabId: string, run: CopyRun) => Promise<void>;
  /** Drops the plan, so the view asks for it again. */
  planAgain: (tabId: string) => void;
  /** `run.request.mode` is the previewed plan's, so a target that changed since refuses. */
  copy: (sessionId: string, tabId: string, database: string | null, run: CopyRun, effects?: DbWriteEffects) => Promise<void>;
  openTarget: (sessionId: string, tabId: string) => Promise<void>;
  cancel: (tabId: string) => Promise<void>;
  dispose: (tabId: string) => Promise<void>;
}

export const useDatabaseCopyStore = create<DatabaseCopyStore>()((set, get) => {
  const tabs = tabStates<CopyState>(() => get().copies, (copies) => set({ copies }), NO_COPY);
  const { state, put, edit } = tabs;
  const actions = diffActions(tabs);
  const copied = new Map<string, CopyRun>();

  return {
    copies: {},

    ...sideActions(tabs, () => ({ mode: null })),

    pickTable: (sessionId, tabId, table) => {
      if (edit(tabId, () => ({ mode: null, actionError: null }))) useDatabaseStore.getState().setToolTable(sessionId, tabId, table);
    },

    setTargetName: (tabId, targetName) => {
      edit(tabId, () => ({ targetName, mode: null, actionError: null }));
    },

    setMode: (tabId, mode) => {
      edit(tabId, () => ({ mode, actionError: null }));
    },

    preview: async (tabId, run) => {
      const key = copyKey(run);
      put(tabId, { preview: { key, plan: null, error: null, waiting: null } });
      const onProgress = (progress: DbCopyProgress) => {
        const asked = state(tabId)?.preview;
        if (asked?.key === key && !asked.plan && !asked.error) put(tabId, { preview: { ...asked, waiting: progress.waiting ? progress : null } });
      };
      let outcome: Pick<CopyPreview, "plan" | "error">;
      try {
        outcome = { plan: await dbCopyPlan(run.source, run.target, run.request, onProgress), error: null };
      } catch (e) {
        outcome = { plan: null, error: toError(e) };
      }
      if (state(tabId)?.preview?.key === key) put(tabId, { preview: { key, ...outcome, waiting: null } });
    },

    planAgain: (tabId) => {
      if (!toolLocked(state(tabId))) put(tabId, { preview: null });
    },

    copy: async (sessionId, tabId, database, run, effects = NO_WRITE_EFFECTS) => {
      if (!actions.canCompare(sessionId, tabId, run)) return;
      copied.delete(tabId);
      put(tabId, { actionError: null, effects });
      const outcome = await runTool<CopyProgress, DbCopySummary>(sessionId, tabId, database, tabs, (runId, onProgress) => {
        let read: CopyProgress["read"];
        return dbCopyTable({
          ...run,
          runId,
          onProgress: (progress) => {
            if (progress.phase === "read") read = { rows: progress.rows ?? 0, bytes: progress.bytes ?? 0 };
            onProgress({ ...progress, read });
          },
        });
      }, (e) => diffFailed(sessionId, run, e));
      if (!outcome || !state(tabId)) return;
      put(tabId, { preview: null, ...(outcome === "done" ? { mode: null } : {}) });
      if (outcome !== "done") return;
      copied.set(tabId, run);
      if (state(tabId)?.summary?.mode === "create") void useDatabaseStore.getState().loadSchema(run.target.sessionId, run.target.database, true);
    },

    openTarget: (sessionId, tabId) => actions.script(tabId, async () => {
      const run = copied.get(tabId);
      if (!run) return;
      const { schema, table } = run.request.target;
      onTarget(sessionId, run.target, () => {
        void useDatabaseStore.getState().openTable(run.target.sessionId, { schema, table }, "data", run.target.database);
      });
    }),

    cancel: tabs.cancel,

    dispose: async (tabId) => {
      copied.delete(tabId);
      await tabs.dispose(tabId);
    },
  };
});

export const useCopyState = (tabId: string): CopyState => useDatabaseCopyStore((s) => s.copies[tabId] ?? NO_COPY);

registerToolDisposer("copy-table", (tabId) => useDatabaseCopyStore.getState().dispose(tabId));
