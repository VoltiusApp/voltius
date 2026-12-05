import { create } from "zustand";
import {
  dbImportCancel, dbImportInspect, dbImportTable, type DbColumnNode, type DbCsvFormat, type DbCsvPreview, type DbImportColumn,
  type DbImportProgress, type DbImportSummary,
} from "@/services/database";
import { pickImportFile, type PickedImportFile } from "@/services/importFile";
import { autoMap, setTarget } from "@/lib/database/importModel";
import type { TableRef } from "@/lib/database/sql";
import { failed, isBusy, tableTarget, toError, useDatabaseStore } from "@/stores/databaseStore";
import { registerToolDisposer } from "@/stores/databaseTools";

/** `staging`: a file picked on mobile is being copied where the import can read it. */
export type ImportPhase = "idle" | "staging" | "inspecting" | "running" | "done" | "failed";

export const readingFile = (phase: ImportPhase) => phase === "staging" || phase === "inspecting";

export interface ImportState {
  file: { path: string; name: string } | null;
  preview: DbCsvPreview | null;
  format: DbCsvFormat;
  mapping: DbImportColumn[];
  /** The target table's key the mapping was made for. */
  mappedFor: string | null;
  replace: boolean;
  phase: ImportPhase;
  progress: DbImportProgress | null;
  summary: DbImportSummary | null;
  error: Error | null;
  importId: string | null;
}

export const DEFAULT_CSV_FORMAT: DbCsvFormat = Object.freeze({ delimiter: "auto", header: true, null: "empty" });

export const NO_IMPORT: ImportState = Object.freeze({
  file: null, preview: null, format: DEFAULT_CSV_FORMAT, mapping: [], mappedFor: null, replace: false,
  phase: "idle", progress: null, summary: null, error: null, importId: null,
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
  run: (sessionId: string, tabId: string, ref: TableRef, database: string | null) => Promise<void>;
  cancel: (tabId: string) => Promise<void>;
  dispose: (tabId: string) => Promise<void>;
}

const picked = new Map<string, PickedImportFile>();

interface Targets { key: string | null; columns: DbColumnNode[] }
const NO_TARGETS: Targets = { key: null, columns: [] };
const targetsOf = new Map<string, Targets>();

const sameColumns = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((c, i) => c === b[i]);

const mapFor = (tabId: string, preview: DbCsvPreview | null, format: DbCsvFormat): Pick<ImportState, "mapping" | "mappedFor"> => {
  const { key, columns } = targetsOf.get(tabId) ?? NO_TARGETS;
  return { mapping: preview ? autoMap(preview.columns, columns, format.header) : [], mappedFor: key };
};

const release = async (tabId: string) => {
  const file = picked.get(tabId);
  picked.delete(tabId);
  await file?.release().catch(() => {});
};

const SETTLED = { phase: "idle", summary: null, error: null, progress: null } satisfies Partial<ImportState>;

/** Nothing else may change the import while it runs or while its file is being staged. */
const importLocked = (state: ImportState | undefined) => state?.phase === "running" || state?.phase === "staging";

const stopRunning = async (state: ImportState | undefined) => {
  if (state?.phase !== "running" || !state.importId) return false;
  await dbImportCancel(state.importId).catch(() => {});
  return true;
};

export const useDatabaseImportStore = create<DatabaseImportStore>()((set, get) => {
  const state = (tabId: string): ImportState | undefined => get().imports[tabId];

  const put = (tabId: string, change: Partial<ImportState>) =>
    set((s) => ({ imports: { ...s.imports, [tabId]: { ...(s.imports[tabId] ?? NO_IMPORT), ...change } } }));

  /** Changes made while the import runs would not be the ones it uses. */
  const edit = (tabId: string, change: (current: ImportState) => Partial<ImportState>) => {
    const current = state(tabId) ?? NO_IMPORT;
    if (importLocked(current)) return false;
    put(tabId, { ...(current.phase === "inspecting" ? {} : SETTLED), ...change(current) });
    return true;
  };

  const inspect = async (tabId: string, error: Error | null = null) => {
    const current = state(tabId);
    if (!current?.file) return;
    const { file, format, preview: before } = current;
    put(tabId, { phase: "inspecting", error });
    const live = () => {
      const now = state(tabId);
      return now?.phase === "inspecting" && now.file === file && now.format === format;
    };
    try {
      const preview = await dbImportInspect(file.path, format);
      if (!live()) return;
      const keep = !!before && sameColumns(before.columns, preview.columns) && state(tabId)?.mappedFor === (targetsOf.get(tabId) ?? NO_TARGETS).key;
      put(tabId, { preview, phase: "idle", ...(keep ? {} : mapFor(tabId, preview, format)) });
    } catch (e) {
      if (live()) put(tabId, { preview: null, mapping: [], phase: "idle", error: toError(e) });
    }
  };

  return {
    imports: {},

    pick: async (tabId) => {
      if (importLocked(state(tabId))) return;
      put(tabId, {});
      let staging = false;
      const staged = () => {
        if (!state(tabId) || importLocked(state(tabId))) return;
        staging = true;
        put(tabId, { phase: "staging", error: null });
      };
      /** A staging dropped any read in flight, so the file kept is read again with the current format. */
      const unstaged = async (error: Error | null) => {
        const current = state(tabId);
        if (!current) return;
        if (!staging) {
          if (error) put(tabId, { error });
        } else if (current.file) {
          await inspect(tabId, error);
        } else {
          put(tabId, { phase: "idle", error });
        }
      };
      let file: PickedImportFile | null;
      try {
        file = await pickImportFile(staged);
      } catch (e) {
        await unstaged(toError(e));
        return;
      }
      if (!file) {
        await unstaged(null);
        return;
      }
      if (!state(tabId) || state(tabId)?.phase === "running") {
        await file.release().catch(() => {});
        return;
      }
      await release(tabId);
      picked.set(tabId, file);
      put(tabId, { ...SETTLED, file: { path: file.path, name: file.name }, preview: null, mapping: [] });
      await inspect(tabId);
    },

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

    run: async (sessionId, tabId, ref, database) => {
      const current = state(tabId);
      const session = useDatabaseStore.getState().sessions[sessionId];
      if (!current?.file || !current.mapping.length || importLocked(current) || current.phase === "inspecting") return;
      if (!session || isBusy(session)) return;
      const importId = crypto.randomUUID();
      const live = () => state(tabId)?.importId === importId;
      put(tabId, { ...SETTLED, phase: "running", importId });
      useDatabaseStore.getState().setToolRunning(sessionId, tabId, true);
      let done = false;
      try {
        const summary = await dbImportTable({
          sessionId,
          database,
          request: { table: tableTarget(session.engine, ref), columns: current.mapping, replace: current.replace },
          path: current.file.path,
          format: current.format,
          importId,
          onProgress: (progress) => { if (live()) put(tabId, { progress }); },
        });
        done = true;
        if (live()) put(tabId, { phase: "done", summary });
      } catch (e) {
        const error = failed(sessionId, database, e);
        if (live()) put(tabId, { phase: "failed", error });
      } finally {
        useDatabaseStore.getState().setToolRunning(sessionId, tabId, false);
        if (!state(tabId)) await release(tabId);
      }
      if (done) await useDatabaseStore.getState().reloadTable(sessionId, ref, database);
    },

    cancel: async (tabId) => {
      await stopRunning(state(tabId));
    },

    dispose: async (tabId) => {
      const current = state(tabId);
      targetsOf.delete(tabId);
      set((s) => {
        const { [tabId]: _, ...imports } = s.imports;
        return { imports };
      });
      if (!(await stopRunning(current))) await release(tabId);
    },
  };
});

export const useImportState = (tabId: string): ImportState => useDatabaseImportStore((s) => s.imports[tabId] ?? NO_IMPORT);

registerToolDisposer("import", (tabId) => useDatabaseImportStore.getState().dispose(tabId));
