import { create } from "zustand";
import { dbSchemaSnapshot, type DbSchemaSnapshot, type DbSnapshotProgress } from "@/services/database";
import { defaultSelection, erId, relatedIds, tableIds } from "@/lib/database/erLayout";
import type { TableRef } from "@/lib/database/sql";
import { useDatabaseStore } from "@/stores/databaseStore";
import { registerToolDisposer } from "@/stores/databaseTools";
import { NO_RUN, runTool, tabStates, toolLocked, type ToolRunState } from "@/stores/databaseToolRun";

export interface ErState extends ToolRunState<DbSnapshotProgress, DbSchemaSnapshot> {
  schema: string | null;
  /** Null until the first snapshot lands. */
  selected: string[] | null;
  hidden: number;
  keysOnly: boolean;
  narrowed: string[] | null;
}

export const NO_ER: ErState = Object.freeze({ ...NO_RUN, schema: null, selected: null, hidden: 0, keysOnly: false, narrowed: null }) as ErState;

interface DatabaseErStore {
  diagrams: Record<string, ErState>;
  load: (sessionId: string, tabId: string, database: string | null, schema: string | null) => Promise<void>;
  setSchema: (sessionId: string, tabId: string, database: string | null, schema: string | null) => Promise<void>;
  select: (tabId: string, ids: readonly string[], on: boolean) => void;
  selectAll: (tabId: string) => void;
  selectNone: (tabId: string) => void;
  selectRelated: (tabId: string) => void;
  narrow: (tabId: string, ids: readonly string[]) => void;
  widen: (tabId: string) => void;
  setKeysOnly: (tabId: string, keysOnly: boolean) => void;
  cancel: (tabId: string) => Promise<void>;
  dispose: (tabId: string) => Promise<void>;
}

function selection(snapshot: DbSchemaSnapshot, picked: Iterable<string>) {
  const wanted = new Set(picked);
  const ids = tableIds(snapshot);
  const selected = ids.filter((id) => wanted.has(id));
  return { selected, hidden: ids.length - selected.length };
}

function firstSelection(snapshot: DbSchemaSnapshot, kept: readonly string[] | null, focus: TableRef | null) {
  if (kept) return selection(snapshot, kept);
  const shown = focus && tableIds(snapshot).includes(erId(focus.schema, focus.table)) ? focus : undefined;
  return selection(snapshot, defaultSelection(snapshot, shown).selected);
}

const focusOf = (sessionId: string, tabId: string): TableRef | null =>
  useDatabaseStore.getState().sessions[sessionId]?.tabs.find((tab) => tab.id === tabId)?.tool?.table ?? null;

export const useDatabaseErStore = create<DatabaseErStore>()((set, get) => {
  const tabs = tabStates<ErState>(() => get().diagrams, (diagrams) => set({ diagrams }), NO_ER);
  const { state, put } = tabs;

  const reselect = (
    tabId: string,
    pick: (snapshot: DbSchemaSnapshot, selected: readonly string[]) => Iterable<string>,
    narrowed: (current: ErState) => string[] | null = () => null,
  ) => {
    const current = state(tabId);
    if (!current?.summary || toolLocked(current)) return;
    put(tabId, { ...selection(current.summary, pick(current.summary, current.selected ?? [])), narrowed: narrowed(current) });
  };

  return {
    diagrams: {},

    load: async (sessionId, tabId, database, schema) => {
      const before = state(tabId);
      if (toolLocked(before)) return;
      const kept = before && before.schema === schema ? before.selected : null;
      put(tabId, kept ? { schema, narrowed: null } : { schema, selected: null, hidden: 0, narrowed: null });
      await runTool<DbSnapshotProgress, DbSchemaSnapshot>(sessionId, tabId, database, tabs, async (runId, onProgress) => {
        const snapshot = await dbSchemaSnapshot({ sessionId, database, schema, runId, onProgress });
        if (state(tabId)?.runId === runId) put(tabId, firstSelection(snapshot, kept, focusOf(sessionId, tabId)));
        return snapshot;
      });
    },

    setSchema: (sessionId, tabId, database, schema) => get().load(sessionId, tabId, database, schema),

    select: (tabId, ids, on) => reselect(tabId, (_, selected) => {
      const change = new Set(ids);
      return on ? [...selected, ...ids] : selected.filter((id) => !change.has(id));
    }),
    selectAll: (tabId) => reselect(tabId, (snapshot) => tableIds(snapshot)),
    selectNone: (tabId) => reselect(tabId, () => []),
    selectRelated: (tabId) => reselect(tabId, (snapshot) => relatedIds(snapshot)),
    narrow: (tabId, ids) => reselect(tabId, () => ids, (current) => current.narrowed ?? current.selected),
    widen: (tabId) => {
      const earlier = state(tabId)?.narrowed;
      if (earlier) reselect(tabId, () => earlier);
    },

    setKeysOnly: (tabId, keysOnly) => put(tabId, { keysOnly }),

    cancel: tabs.cancel,

    dispose: async (tabId) => {
      await tabs.dispose(tabId);
    },
  };
});

export const useErState = (tabId: string): ErState => useDatabaseErStore((s) => s.diagrams[tabId] ?? NO_ER);

registerToolDisposer("er-diagram", (tabId) => useDatabaseErStore.getState().dispose(tabId));
