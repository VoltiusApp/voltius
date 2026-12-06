import { create } from "zustand";
import {
  dbImportInspect, dbImportTable, dbWriteEffects, type DbColumnNode, type DbCsvFormat, type DbCsvPreview, type DbImportColumn,
  type DbImportProgress, type DbImportSummary, type DbWriteEffects,
} from "@/services/database";
import { pickImportFile } from "@/services/importFile";
import { autoMap, setTarget } from "@/lib/database/importModel";
import { NO_WRITE_EFFECTS } from "@/lib/database/writeEffects";
import type { TableRef } from "@/lib/database/sql";
import { tableTarget, useDatabaseStore } from "@/stores/databaseStore";
import { registerToolDisposer } from "@/stores/databaseTools";
import {
  NO_RUN, RUN_SETTLED, pickedFiles, readPicked, runTool, tabStates, toolLocked, type ToolFile, type ToolRunState,
} from "@/stores/databaseToolRun";

export interface ImportState extends ToolRunState<DbImportProgress, DbImportSummary> {
  file: ToolFile | null;
  preview: DbCsvPreview | null;
  format: DbCsvFormat;
  mapping: DbImportColumn[];
  /** The target table's key the mapping was made for. */
  mappedFor: string | null;
  replace: boolean;
  /** What writing to the table `key` names reaches beyond its rows. */
  effects: { key: string; effects: DbWriteEffects } | null;
}

export const DEFAULT_CSV_FORMAT: DbCsvFormat = Object.freeze({ delimiter: "auto", header: true, null: "empty" });

export const NO_IMPORT: ImportState = Object.freeze({
  file: null, preview: null, format: DEFAULT_CSV_FORMAT, mapping: [], mappedFor: null, replace: false, effects: null,
  ...NO_RUN,
}) as ImportState;

interface DatabaseImportStore {
  /** By tab id. */
  imports: Record<string, ImportState>;
  pick: (tabId: string) => Promise<void>;
  setFormat: (tabId: string, patch: Partial<DbCsvFormat>) => Promise<void>;
  setTarget: (tabId: string, source: number, target: string | null) => void;
  setReplace: (tabId: string, on: boolean) => void;
  /** The target table's columns as last known; a different `key` maps the file afresh. */
  setTargets: (tabId: string, key: string | null, columns: DbColumnNode[]) => void;
  /** Looks up once per table what writing to it reaches, for the confirmation and the outcome. */
  loadEffects: (sessionId: string, tabId: string, database: string | null, ref: TableRef) => Promise<void>;
  run: (sessionId: string, tabId: string, ref: TableRef, database: string | null) => Promise<void>;
  cancel: (tabId: string) => Promise<void>;
  dispose: (tabId: string) => Promise<void>;
}

const files = pickedFiles();

interface Targets { key: string | null; columns: DbColumnNode[] }
const NO_TARGETS: Targets = { key: null, columns: [] };
const targetsOf = new Map<string, Targets>();

const sameColumns = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((c, i) => c === b[i]);

const mapFor = (tabId: string, preview: DbCsvPreview | null, format: DbCsvFormat): Pick<ImportState, "mapping" | "mappedFor"> => {
  const { key, columns } = targetsOf.get(tabId) ?? NO_TARGETS;
  return { mapping: preview ? autoMap(preview.columns, columns, format.header) : [], mappedFor: key };
};

export const effectsKey = (database: string | null, ref: TableRef) => JSON.stringify([database, ref.schema, ref.table]);

export const useDatabaseImportStore = create<DatabaseImportStore>()((set, get) => {
  const tabs = tabStates<ImportState>(() => get().imports, (imports) => set({ imports }), NO_IMPORT);
  const { state, put, edit } = tabs;

  const inspect = (tabId: string, error: Error | null = null) => {
    const before = state(tabId)?.preview;
    return readPicked(tabs, tabId, error, (s) => s.format, (path, { format }) => dbImportInspect(path, format), (preview) => {
      if (preview instanceof Error) {
        put(tabId, { preview: null, mapping: [], phase: "idle", error: preview });
        return;
      }
      const keep = !!before && sameColumns(before.columns, preview.columns) && state(tabId)?.mappedFor === (targetsOf.get(tabId) ?? NO_TARGETS).key;
      put(tabId, { preview, phase: "idle", ...(keep ? {} : mapFor(tabId, preview, state(tabId)?.format ?? DEFAULT_CSV_FORMAT)) });
    });
  };

  return {
    imports: {},

    pick: (tabId) => files.pick(tabs, tabId, {
      choose: pickImportFile,
      fresh: (file) => put(tabId, { ...RUN_SETTLED, file, preview: null, mapping: [] }),
      inspect: (error) => inspect(tabId, error),
    }),

    setFormat: async (tabId, patch) => {
      if (edit(tabId, (current) => ({ format: { ...current.format, ...patch } }))) await inspect(tabId);
    },

    setTarget: (tabId, source, target) => {
      edit(tabId, (current) => ({ mapping: setTarget(current.mapping, source, target) }));
    },

    setReplace: (tabId, replace) => {
      edit(tabId, () => ({ replace }));
    },

    setTargets: (tabId, key, columns) => {
      targetsOf.set(tabId, { key, columns });
      const current = state(tabId);
      if (current && current.mappedFor !== key) edit(tabId, ({ preview, format }) => mapFor(tabId, preview, format));
    },

    loadEffects: async (sessionId, tabId, database, ref) => {
      const session = useDatabaseStore.getState().sessions[sessionId];
      const key = effectsKey(database, ref);
      if (!session || state(tabId)?.effects?.key === key) return;
      const effects = await dbWriteEffects(sessionId, database, tableTarget(session.engine, ref)).catch(() => NO_WRITE_EFFECTS);
      put(tabId, { effects: { key, effects } });
    },

    run: async (sessionId, tabId, ref, database) => {
      const current = state(tabId);
      const session = useDatabaseStore.getState().sessions[sessionId];
      if (!session || !current?.file || !current.mapping.length || toolLocked(current) || current.phase === "inspecting") return;
      const { file, mapping, replace, format } = current;
      const outcome = await runTool<DbImportProgress, DbImportSummary>(sessionId, tabId, database, tabs, (runId, onProgress) => dbImportTable({
        sessionId,
        database,
        request: { table: tableTarget(session.engine, ref), columns: mapping, replace },
        path: file.path,
        format,
        runId,
        onProgress,
      }));
      if (outcome) await files.ran(tabs, tabId);
      if (outcome === "done") await useDatabaseStore.getState().reloadTable(sessionId, ref, database);
    },

    cancel: tabs.cancel,

    dispose: async (tabId) => {
      targetsOf.delete(tabId);
      await files.dispose(tabs, tabId);
    },
  };
});

export const useImportState = (tabId: string): ImportState => useDatabaseImportStore((s) => s.imports[tabId] ?? NO_IMPORT);

registerToolDisposer("import", (tabId) => useDatabaseImportStore.getState().dispose(tabId));
