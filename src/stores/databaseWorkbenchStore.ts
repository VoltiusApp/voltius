// Open database sessions and their tabs. One store for the whole workbench so
// the session strip, explorer, tabs, status bar and MCP tools agree on state.
// Results and grid data stay in the tab components; this store holds only
// what survives switching tabs.
import { create } from "zustand";
import type { DatabaseSession } from "@/lib/database/client";
import type {
  Environment,
  FilterCondition,
  ObjectRef,
  SortKey,
} from "@/lib/database/types";

export type TableView = "data" | "structure" | "ddl" | "relations" | "design";

export type ToolKind =
  | "server-monitor"
  | "users"
  | "er-diagram"
  | "schema-diff"
  | "data-diff"
  | "import"
  | "dump"
  | "restore"
  | "copy-table";

export interface QueryTab {
  id: string;
  kind: "query";
  title: string;
  sql: string;
  /** Saved query this tab edits, if any. */
  savedQueryId?: string;
  /** Unsaved changes relative to the saved query or file. */
  dirty: boolean;
}

export interface TableTab {
  id: string;
  kind: "table";
  title: string;
  object: ObjectRef;
  view: TableView;
  /** Filters/sort to apply when the tab opens (FK navigation, "filter by value"). */
  initial?: { filters?: FilterCondition[]; sort?: SortKey[] };
}

export interface ToolTab {
  id: string;
  kind: "tool";
  tool: ToolKind;
  title: string;
  /** Tool specific input, e.g. the table to import into. */
  params?: Record<string, unknown>;
}

export type WorkbenchTab = QueryTab | TableTab | ToolTab;

export interface TransactionState {
  /** auto: every statement commits. manual: a transaction opens before the first write. */
  mode: "auto" | "manual";
  open: boolean;
  /** Statements executed inside the open transaction. */
  statements: number;
  /**
   * The open transaction was started by a BEGIN the user ran as SQL, not
   * through the driver (which stays in auto-commit), so it also ends as SQL.
   */
  viaSql?: boolean;
}

export interface LastActivity {
  label: string;
  rows: number | null;
  elapsedMs: number;
  at: number;
  error?: string;
}

export interface WorkbenchSession extends DatabaseSession {
  environment: Environment;
  /** Optional accent from the saved profile (CSS color). */
  color?: string;
  status: "connected" | "busy" | "error";
  transaction: TransactionState;
  tabs: WorkbenchTab[];
  activeTabId: string;
  explorer: { width: number; collapsed: boolean; schema: string | null };
  /** Pinned objects, as objectKey() strings. */
  pinned: string[];
  /** Recently opened objects, most recent first, as objectKey() strings. */
  recent: string[];
  last?: LastActivity;
}

interface State {
  sessions: WorkbenchSession[];
  /** Selected session id, or "" for the connection library. */
  activeSessionId: string;
  paletteOpen: boolean;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

export type NewTab = DistributiveOmit<WorkbenchTab, "id">;

interface Actions {
  addSession: (
    session: DatabaseSession,
    meta: { environment?: Environment; color?: string },
  ) => void;
  removeSession: (sessionId: string) => void;
  setActiveSession: (sessionId: string) => void;
  patchSession: (
    sessionId: string,
    patch: Partial<Pick<WorkbenchSession, "status" | "last" | "explorer">>,
  ) => void;
  setTransaction: (sessionId: string, patch: Partial<TransactionState>) => void;
  /** Opens a tab and focuses it. A table tab for an object that is already open is focused instead. */
  openTab: (
    sessionId: string,
    tab: NewTab,
    options?: { background?: boolean },
  ) => string;
  closeTab: (sessionId: string, tabId: string) => void;
  closeOtherTabs: (sessionId: string, tabId: string) => void;
  setActiveTab: (sessionId: string, tabId: string) => void;
  updateTab: (
    sessionId: string,
    tabId: string,
    patch: Partial<DistributiveOmit<WorkbenchTab, "id" | "kind">>,
  ) => void;
  moveTab: (sessionId: string, from: number, to: number) => void;
  togglePin: (sessionId: string, key: string) => void;
  setPaletteOpen: (open: boolean) => void;
}

const RECENT_LIMIT = 15;
export const EXPLORER_DEFAULT_WIDTH = 280;

export function objectKey(ref: Pick<ObjectRef, "schema" | "name" | "kind">): string {
  return JSON.stringify([ref.schema, ref.name, ref.kind]);
}

let tabCounter = 0;
function newTabId(): string {
  tabCounter += 1;
  return "tab-" + Date.now().toString(36) + "-" + tabCounter;
}

function blankQuery(index: number): QueryTab {
  return {
    id: newTabId(),
    kind: "query",
    title: "Query " + index,
    sql: "",
    dirty: false,
  };
}

function mapSession(
  sessions: WorkbenchSession[],
  sessionId: string,
  update: (session: WorkbenchSession) => WorkbenchSession,
): WorkbenchSession[] {
  return sessions.map((s) => (s.id === sessionId ? update(s) : s));
}

function sameTable(tab: WorkbenchTab, ref: ObjectRef): boolean {
  return (
    tab.kind === "table" &&
    tab.object.schema === ref.schema &&
    tab.object.name === ref.name &&
    tab.object.kind === ref.kind
  );
}

function pushRecent(recent: string[], key: string): string[] {
  return [key, ...recent.filter((k) => k !== key)].slice(0, RECENT_LIMIT);
}

export const useDatabaseWorkbench = create<State & Actions>()((set, get) => ({
  sessions: [],
  activeSessionId: "",
  paletteOpen: false,

  addSession(session, meta) {
    const first = blankQuery(1);
    const next: WorkbenchSession = {
      ...session,
      environment: meta.environment ?? "",
      color: meta.color,
      status: "connected",
      transaction: { mode: "auto", open: false, statements: 0 },
      tabs: [first],
      activeTabId: first.id,
      explorer: { width: EXPLORER_DEFAULT_WIDTH, collapsed: false, schema: null },
      pinned: [],
      recent: [],
    };
    set((state) => ({
      sessions: [...state.sessions.filter((s) => s.id !== session.id), next],
      activeSessionId: session.id,
    }));
  },

  removeSession(sessionId) {
    set((state) => {
      const index = state.sessions.findIndex((s) => s.id === sessionId);
      const sessions = state.sessions.filter((s) => s.id !== sessionId);
      const activeSessionId =
        state.activeSessionId !== sessionId
          ? state.activeSessionId
          : (sessions[Math.max(0, index - 1)]?.id ?? "");
      return { sessions, activeSessionId };
    });
  },

  setActiveSession(sessionId) {
    set({ activeSessionId: sessionId });
  },

  patchSession(sessionId, patch) {
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) => ({ ...s, ...patch })),
    }));
  },

  setTransaction(sessionId, patch) {
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) => ({
        ...s,
        transaction: { ...s.transaction, ...patch },
      })),
    }));
  },

  openTab(sessionId, tab, options = {}) {
    const session = get().sessions.find((s) => s.id === sessionId);
    if (!session) return "";
    if (tab.kind === "table") {
      const existing = session.tabs.find((t) => sameTable(t, tab.object));
      if (existing) {
        set((state) => ({
          sessions: mapSession(state.sessions, sessionId, (s) => ({
            ...s,
            tabs: s.tabs.map((t) =>
              t.id === existing.id && t.kind === "table"
                ? { ...t, view: tab.view, initial: tab.initial ?? t.initial }
                : t,
            ),
            activeTabId: options.background ? s.activeTabId : existing.id,
            recent: pushRecent(s.recent, objectKey(tab.object)),
          })),
        }));
        return existing.id;
      }
    }
    const created = { ...tab, id: newTabId() } as WorkbenchTab;
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) => ({
        ...s,
        tabs: [...s.tabs, created],
        activeTabId: options.background ? s.activeTabId : created.id,
        recent:
          created.kind === "table"
            ? pushRecent(s.recent, objectKey(created.object))
            : s.recent,
      })),
    }));
    return created.id;
  },

  closeTab(sessionId, tabId) {
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) => {
        const index = s.tabs.findIndex((t) => t.id === tabId);
        if (index < 0) return s;
        const remaining = s.tabs.filter((t) => t.id !== tabId);
        const tabs = remaining.length ? remaining : [blankQuery(1)];
        const activeTabId =
          s.activeTabId !== tabId
            ? s.activeTabId
            : tabs[Math.min(index, tabs.length - 1)].id;
        return { ...s, tabs, activeTabId };
      }),
    }));
  },

  closeOtherTabs(sessionId, tabId) {
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) => {
        const keep = s.tabs.filter((t) => t.id === tabId);
        return keep.length ? { ...s, tabs: keep, activeTabId: tabId } : s;
      }),
    }));
  },

  setActiveTab(sessionId, tabId) {
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) =>
        s.tabs.some((t) => t.id === tabId) ? { ...s, activeTabId: tabId } : s,
      ),
    }));
  },

  updateTab(sessionId, tabId, patch) {
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) => ({
        ...s,
        tabs: s.tabs.map((t) =>
          t.id === tabId ? ({ ...t, ...patch } as WorkbenchTab) : t,
        ),
      })),
    }));
  },

  moveTab(sessionId, from, to) {
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) => {
        if (from === to || from < 0 || to < 0 || from >= s.tabs.length || to >= s.tabs.length)
          return s;
        const tabs = [...s.tabs];
        const [moved] = tabs.splice(from, 1);
        tabs.splice(to, 0, moved);
        return { ...s, tabs };
      }),
    }));
  },

  togglePin(sessionId, key) {
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) => ({
        ...s,
        pinned: s.pinned.includes(key)
          ? s.pinned.filter((k) => k !== key)
          : [...s.pinned, key],
      })),
    }));
  },

  setPaletteOpen(open) {
    set({ paletteOpen: open });
  },
}));

/** Next free "Query N" title for a session. */
export function nextQueryTitle(session: Pick<WorkbenchSession, "tabs">): string {
  const used = new Set(session.tabs.map((t) => t.title));
  for (let i = 1; ; i += 1) if (!used.has("Query " + i)) return "Query " + i;
}

/** The selected session's id, or null while the connection library is shown. */
export function selectActiveSessionId(state: Pick<State, "sessions" | "activeSessionId">): string | null {
  return state.sessions.some((s) => s.id === state.activeSessionId) ? state.activeSessionId : null;
}

export function findSession(sessionId: string): WorkbenchSession | undefined {
  return useDatabaseWorkbench.getState().sessions.find((s) => s.id === sessionId);
}
