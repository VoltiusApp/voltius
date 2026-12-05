import { create } from "zustand";
import {
  dbRestore, dbRestoreInspect, type DbRestorePreview, type DbRestoreProgress, type DbRestoreSummary,
} from "@/services/database";
import { pickLocalFile } from "@/services/importFile";
import { restoreOptions } from "@/lib/database/restoreModel";
import { SERVER_LEVEL, useDatabaseStore } from "@/stores/databaseStore";
import { registerToolDisposer } from "@/stores/databaseTools";
import {
  RUN_SETTLED, pickedFiles, readPicked, runTool, tabStates, toolLocked, type ToolFile, type ToolRunState,
} from "@/stores/databaseToolRun";

export interface RestoreState extends ToolRunState<DbRestoreProgress, DbRestoreSummary> {
  file: ToolFile | null;
  preview: DbRestorePreview | null;
  transaction: boolean;
  stopOnError: boolean;
}

export type RestoreSettings = Pick<RestoreState, "transaction" | "stopOnError">;

export const NO_RESTORE: RestoreState = Object.freeze({
  file: null, preview: null, transaction: true, stopOnError: true,
  phase: "idle", progress: null, summary: null, error: null, runId: null,
}) as RestoreState;

const SQL_FILES = { extensions: ["sql"] };

interface DatabaseRestoreStore {
  restores: Record<string, RestoreState>;
  pick: (sessionId: string, tabId: string) => Promise<void>;
  setSettings: (tabId: string, patch: Partial<RestoreSettings>) => void;
  run: (sessionId: string, tabId: string, database: string | null) => Promise<void>;
  cancel: (tabId: string) => Promise<void>;
  dispose: (tabId: string) => Promise<void>;
}

const files = pickedFiles();

export const useDatabaseRestoreStore = create<DatabaseRestoreStore>()((set, get) => {
  const tabs = tabStates<RestoreState>(() => get().restores, (restores) => set({ restores }), NO_RESTORE);
  const { state, put, edit } = tabs;

  const inspect = (sessionId: string, tabId: string, error: Error | null = null) =>
    readPicked(tabs, tabId, error, () => null, (path) => dbRestoreInspect(sessionId, path), (preview) => {
      put(tabId, preview instanceof Error ? { preview: null, phase: "idle", error: preview } : { preview, phase: "idle" });
    });

  return {
    restores: {},

    pick: (sessionId, tabId) => files.pick(tabs, tabId, {
      choose: (onStaging) => pickLocalFile(SQL_FILES, onStaging),
      fresh: (file) => put(tabId, { ...RUN_SETTLED, file, preview: null }),
      inspect: (error) => inspect(sessionId, tabId, error),
    }),

    setSettings: (tabId, patch) => {
      edit(tabId, () => patch);
    },

    run: async (sessionId, tabId, database) => {
      const current = state(tabId);
      const engine = useDatabaseStore.getState().sessions[sessionId]?.engine;
      if (!engine || !current?.file || !current.preview?.statements || toolLocked(current) || current.phase === "inspecting") return;
      const { file } = current;
      const options = restoreOptions(current);
      const outcome = await runTool<DbRestoreProgress, DbRestoreSummary>(sessionId, tabId, database, tabs, (runId, onProgress) =>
        dbRestore({ sessionId, database, path: file.path, options, runId, onProgress }));
      if (outcome) await files.ran(tabs, tabId);
      const rolledBack = options.transaction && !SERVER_LEVEL.has(engine);
      if (outcome === "done" || (outcome === "failed" && !rolledBack)) await useDatabaseStore.getState().loadSchema(sessionId, database, true);
    },

    cancel: tabs.cancel,

    dispose: (tabId) => files.dispose(tabs, tabId),
  };
});

export const useRestoreState = (tabId: string): RestoreState => useDatabaseRestoreStore((s) => s.restores[tabId] ?? NO_RESTORE);

registerToolDisposer("restore", (tabId) => useDatabaseRestoreStore.getState().dispose(tabId));
