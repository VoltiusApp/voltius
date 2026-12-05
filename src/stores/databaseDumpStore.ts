import { create } from "zustand";
import { dbDump, type DbDumpProgress, type DbDumpRequest, type DbDumpSummary } from "@/services/database";
import { saveFileVia } from "@/services/saveFile";
import type { DumpChoice } from "@/lib/database/dumpModel";
import { registerToolDisposer } from "@/stores/databaseTools";
import { NO_RUN, onePerTab, runTool, tabStates, toolLocked, type ToolRunState } from "@/stores/databaseToolRun";

export interface DumpState extends ToolRunState<DbDumpProgress, DbDumpSummary> {
  /** Null until changed: the tab's preset. */
  choice: DumpChoice | null;
  structure: boolean;
  data: boolean;
  dropExisting: boolean;
}

export type DumpOptions = Pick<DumpState, "structure" | "data" | "dropExisting">;

export const NO_DUMP: DumpState = Object.freeze({
  choice: null, structure: true, data: true, dropExisting: false,
  ...NO_RUN,
}) as DumpState;

interface DatabaseDumpStore {
  dumps: Record<string, DumpState>;
  choose: (tabId: string, choice: DumpChoice) => void;
  setOptions: (tabId: string, patch: Partial<DumpOptions>) => void;
  save: (sessionId: string, tabId: string, database: string | null, request: DbDumpRequest, fileName: string) => Promise<void>;
  cancel: (tabId: string) => Promise<void>;
  dispose: (tabId: string) => Promise<void>;
}

export const useDatabaseDumpStore = create<DatabaseDumpStore>()((set, get) => {
  const tabs = tabStates<DumpState>(() => get().dumps, (dumps) => set({ dumps }), NO_DUMP);
  const { state, put, edit } = tabs;
  const saving = onePerTab();

  return {
    dumps: {},

    choose: (tabId, choice) => {
      edit(tabId, () => ({ choice }));
    },

    setOptions: (tabId, patch) => {
      edit(tabId, () => patch);
    },

    save: async (sessionId, tabId, database, request, fileName) => {
      if (toolLocked(state(tabId))) return;
      await saving.run(tabId, async () => {
        put(tabId, {});
        await saveFileVia(fileName, async (path) => {
          if (!state(tabId)) return false;
          const outcome = await runTool<DbDumpProgress, DbDumpSummary>(sessionId, tabId, database, tabs, (runId, onProgress) =>
            dbDump({ sessionId, database, request, path, runId, onProgress }));
          return outcome === "done";
        });
      });
    },

    cancel: tabs.cancel,

    dispose: async (tabId) => {
      await tabs.dispose(tabId);
    },
  };
});

export const useDumpState = (tabId: string): DumpState => useDatabaseDumpStore((s) => s.dumps[tabId] ?? NO_DUMP);

registerToolDisposer("dump", (tabId) => useDatabaseDumpStore.getState().dispose(tabId));
