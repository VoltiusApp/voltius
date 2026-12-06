import { create } from "zustand";
import { useShallow } from "zustand/shallow";
import { dbDesignApply, dbDesignPlan, type DbDesignOutcome, type DbDesignPlan, type DbTableDetails } from "@/services/database";
import { draftFromDetails, newTableDraft, sameDraft, toDesign, type TableDraft } from "@/lib/database/designModel";
import type { DatabaseEngine } from "@/types";
import { failed, useDatabaseStore } from "@/stores/databaseStore";
import { registerCloseGuard, registerTabDisposer } from "@/stores/databaseTools";
import { runTool, stopToolRun, type ToolRunState } from "@/stores/databaseToolRun";

export interface DesignState {
  draft: TableDraft;
  start: TableDraft;
  /** What the draft was made from; null for a new table. */
  details: DbTableDetails | null;
  plan: DbDesignPlan | null;
  planning: boolean;
  planError: Error | null;
  applying: boolean;
  runId: string | null;
  /** How the last run ended; kept after a run without a transaction stopped part way. */
  outcome: DbDesignOutcome | null;
  ran: string[];
  applyError: Error | null;
}

interface DatabaseDesignStore {
  /** By tab id. */
  designs: Record<string, DesignState>;
  /** Starts editing the table the tab shows, from its details. */
  edit: (sessionId: string, tabId: string) => void;
  create: (tabId: string, engine: DatabaseEngine, schema: string) => void;
  change: (tabId: string, edit: (draft: TableDraft) => TableDraft) => void;
  discard: (tabId: string) => void;
  review: (sessionId: string, tabId: string) => Promise<void>;
  closeReview: (tabId: string) => void;
  /** Runs the reviewed plan; the tab then shows the table as it now is. */
  apply: (sessionId: string, tabId: string) => Promise<void>;
  cancel: (tabId: string) => Promise<void>;
  dispose: (tabId: string) => Promise<void>;
}

const fresh = (draft: TableDraft, details: DbTableDetails | null): DesignState => ({
  draft, start: draft, details, plan: null, planning: false, planError: null, applying: false, runId: null, outcome: null, ran: [],
  applyError: null,
});

const NO_REVIEW = { plan: null, planning: false, planError: null } satisfies Partial<DesignState>;

const dbSession = (sessionId: string) => useDatabaseStore.getState().sessions[sessionId];
const dbTab = (sessionId: string, tabId: string) => dbSession(sessionId)?.tabs.find((t) => t.id === tabId);

export const useDatabaseDesignStore = create<DatabaseDesignStore>()((set, get) => {
  const state = (tabId: string): DesignState | undefined => get().designs[tabId];
  const put = (tabId: string, change: Partial<DesignState>) => {
    const current = state(tabId);
    if (current) set({ designs: { ...get().designs, [tabId]: { ...current, ...change } } });
  };
  const start = (tabId: string, draft: TableDraft, details: DbTableDetails | null) => {
    if (!state(tabId)) set({ designs: { ...get().designs, [tabId]: fresh(draft, details) } });
  };
  const drop = (tabId: string) => {
    const { [tabId]: _, ...rest } = get().designs;
    set({ designs: rest });
  };
  const stop = (design: DesignState | undefined) => stopToolRun(design && { phase: design.applying ? "running" : "idle", runId: design.runId });

  const runs = {
    state,
    put: (tabId: string, { phase, runId, summary, error }: Partial<ToolRunState<never, DbDesignOutcome>>) => put(tabId, {
      ...(phase === undefined ? {} : { applying: phase === "running" }),
      ...(runId === undefined ? {} : { runId }),
      ...(summary === undefined ? {} : { outcome: summary }),
      ...(error === undefined ? {} : { applyError: error }),
    }),
  };

  /** A created or renamed table is so from the first statement on, so once one ran the tab follows it. */
  const settle = async (sessionId: string, tabId: string, draft: TableDraft, outcome: DbDesignOutcome) => {
    const tab = dbTab(sessionId, tabId);
    const engine = dbSession(sessionId)?.engine;
    if (!tab || !engine) return;
    if (outcome.error !== null && outcome.done === 0) {
      put(tabId, NO_REVIEW);
      return;
    }
    const table = { schema: draft.schema, table: draft.name };
    const named = draft.originalName === null || tab.name === draft.originalName;
    const store = useDatabaseStore.getState();
    store.updateTab(sessionId, tabId, { tool: null, table, view: "structure", ...(named ? { name: draft.name } : {}) });
    if (outcome.error === null) drop(tabId);
    await store.reloadTable(sessionId, table, tab.database);
    if (outcome.error === null) return;
    const details = dbTab(sessionId, tabId)?.details;
    const reloaded = details && draftFromDetails(table, details, engine);
    put(tabId, { ...NO_REVIEW, ...(reloaded ? { draft: reloaded, start: reloaded, details } : {}) });
  };

  return {
    designs: {},

    edit: (sessionId, tabId) => {
      const engine = dbSession(sessionId)?.engine;
      const tab = dbTab(sessionId, tabId);
      if (engine && tab?.table && tab.details) start(tabId, draftFromDetails(tab.table, tab.details, engine), tab.details);
    },

    create: (tabId, engine, schema) => start(tabId, newTableDraft(engine, schema), null),

    change: (tabId, edit) => {
      const design = state(tabId);
      if (design && !design.applying) put(tabId, { ...NO_REVIEW, draft: edit(design.draft) });
    },

    discard: (tabId) => {
      const design = state(tabId);
      if (design && !design.applying) drop(tabId);
    },

    review: async (sessionId, tabId) => {
      const design = state(tabId);
      const tab = dbTab(sessionId, tabId);
      if (!design || design.applying || !tab) return;
      const { draft } = design;
      put(tabId, { ...NO_REVIEW, planning: true, outcome: null, applyError: null });
      const live = () => !!state(tabId)?.planning && state(tabId)?.draft === draft;
      try {
        const plan = await dbDesignPlan(sessionId, tab.database, toDesign(draft));
        if (live()) put(tabId, { plan, planning: false });
      } catch (e) {
        const planError = failed(sessionId, tab.database, e);
        if (live()) put(tabId, { planError, planning: false });
      }
    },

    closeReview: (tabId) => {
      if (!state(tabId)?.applying) put(tabId, { ...NO_REVIEW, applyError: null, outcome: null, ran: [] });
    },

    apply: async (sessionId, tabId) => {
      const design = state(tabId);
      const tab = dbTab(sessionId, tabId);
      if (!design?.plan || design.plan.blocked || design.applying || !tab) return;
      const { draft, plan } = design;
      const run = await runTool<never, DbDesignOutcome>(sessionId, tabId, tab.database, runs, (runId) =>
        dbDesignApply(sessionId, tab.database, toDesign(draft), plan.statements, runId));
      const outcome = state(tabId)?.outcome;
      if (run !== "done" || !outcome) return;
      put(tabId, { ran: plan.statements.slice(0, outcome.done) });
      await settle(sessionId, tabId, draft, outcome);
    },

    cancel: async (tabId) => {
      await stop(state(tabId));
    },

    dispose: async (tabId) => {
      const design = state(tabId);
      if (design) drop(tabId);
      await stop(design);
    },
  };
});

export const useDesign = (tabId: string): DesignState | undefined => useDatabaseDesignStore((s) => s.designs[tabId]);

const isDesignDirty = (design: DesignState | undefined) => !!design && !sameDraft(design.draft, design.start);

export const useDirtyDesigns = (): string[] =>
  useDatabaseDesignStore(useShallow((s) => Object.keys(s.designs).filter((id) => isDesignDirty(s.designs[id]))));

/** The tab holds table changes that were never applied. */
export const designDirty = (tabId: string): boolean => isDesignDirty(useDatabaseDesignStore.getState().designs[tabId]);

registerCloseGuard(designDirty);
registerTabDisposer((tabId) => useDatabaseDesignStore.getState().dispose(tabId));
