import { create } from "zustand";
import { persist } from "zustand/middleware";
import { appendHistory, capStoredText, MAX_STORED_TEXT, type DbHistoryEntry, type DbHistoryInput } from "@/lib/database/history";
import { sameObject, type DbObjectKey } from "@/lib/database/schemaObjects";
import type { TableRef } from "@/lib/database/sql";
import type { DbToolTab } from "@/lib/database/tools";
import type { DbRowFilter, DbSort } from "@/services/database";
import { historyEnabled, keptOnDisk, teamMark, type TypedOnHost } from "./localHistoryPolicy";

export type DbTableView = "data" | "structure" | "ddl" | "relations";

export interface DbTabDraft {
  id: string;
  name: string;
  text: string;
  rowLimit: number;
  savedQueryId: string | null;
  /** Set on a table's own tab, which shows that table instead of an editor. */
  table: TableRef | null;
  view: DbTableView;
  /** Null: the host's own database. */
  database: string | null;
  /** A table tab's server-side order. */
  sort: DbSort | null;
  filter: DbRowFilter;
  /** Set on a tool's own tab, which shows that tool instead of an editor. */
  tool: DbToolTab | null;
}

const DRAFT_FIELDS = Object.keys(
  { id: 0, name: 0, text: 0, rowLimit: 0, savedQueryId: 0, table: 0, view: 0, database: 0, sort: 0, filter: 0, tool: 0 } satisfies Record<keyof DbTabDraft, 0>,
) as (keyof DbTabDraft)[];

export const pickDraft = (tab: DbTabDraft): DbTabDraft =>
  Object.fromEntries(DRAFT_FIELDS.map((k) => [k, tab[k]])) as unknown as DbTabDraft;

const sameDraft = (a: DbTabDraft, b: DbTabDraft) => DRAFT_FIELDS.every((k) => a[k] === b[k]);

export interface DbHostDrafts extends TypedOnHost {
  tabs: DbTabDraft[];
  activeTabId: string;
}

const sameDrafts = (a: DbHostDrafts | undefined, b: DbHostDrafts) =>
  !!a && a.activeTabId === b.activeTabId && a.team === b.team && a.tabs.length === b.tabs.length
  && a.tabs.every((t, i) => sameDraft(t, b.tabs[i]));

/**
 * One session's tabs folded into the host's stored ones: `owned` are the ids that session ever held,
 * so it replaces or drops only its own tabs and every other session's stay as they were.
 */
export function mergeDrafts(stored: DbHostDrafts | undefined, mine: DbHostDrafts, owned: ReadonlySet<string>): DbHostDrafts {
  const pending = new Map(mine.tabs.map((t) => [t.id, t]));
  const tabs = (stored?.tabs ?? []).flatMap((t) => {
    if (!owned.has(t.id)) return [t];
    const next = pending.get(t.id);
    pending.delete(t.id);
    return next ? [next] : [];
  });
  return { ...mine, tabs: [...tabs, ...pending.values()] };
}

const diskDrafts = (drafts: Record<string, DbHostDrafts>): Record<string, DbHostDrafts> => {
  if (!historyEnabled()) return {};
  return Object.fromEntries(Object.entries(drafts)
    .filter(([, d]) => keptOnDisk(d))
    .map(([hostId, d]) => [hostId, { ...d, tabs: d.tabs.filter((t) => t.text.length <= MAX_STORED_TEXT) }]));
};

export const MAX_RECENT_OBJECTS = 8;
export const MAX_PINNED_OBJECTS = 50;

/** `recent` newest first; `pinned` in the order they were pinned. */
export interface DbHostObjects extends TypedOnHost {
  pinned: DbObjectKey[];
  recent: DbObjectKey[];
}

const NO_OBJECTS: DbHostObjects = { pinned: [], recent: [] };

export const hostObjects = (objects: Record<string, DbHostObjects>, hostId: string | null): DbHostObjects =>
  (hostId && objects[hostId]) || NO_OBJECTS;

const changeObjects = (
  objects: Record<string, DbHostObjects>, hostId: string, change: (current: DbHostObjects) => Partial<DbHostObjects>,
): Record<string, DbHostObjects> => {
  const current = hostObjects(objects, hostId);
  return { ...objects, [hostId]: { ...current, ...change(current), ...teamMark(hostId) } };
};

const without = (keys: DbObjectKey[], key: DbObjectKey) => keys.filter((k) => !sameObject(k, key));

interface DatabaseWorkbenchStore {
  /** Each database host's query tabs on this device, by connection id. */
  drafts: Record<string, DbHostDrafts>;
  history: DbHistoryEntry[];
  /** Each database host's pinned and recently opened objects on this device, by connection id. */
  objects: Record<string, DbHostObjects>;
  saveDrafts: (hostId: string, mine: Omit<DbHostDrafts, "team">, owned: ReadonlySet<string>) => void;
  record: (entry: DbHistoryInput) => void;
  /** Drops the host's history, its saved tab drafts and its recent objects; pins stay. */
  clearHistory: (hostId: string) => void;
  /** Unpins a pinned object; pins another unless the host already has `MAX_PINNED_OBJECTS`. */
  togglePin: (hostId: string, key: DbObjectKey) => void;
  recordRecent: (hostId: string, key: DbObjectKey) => void;
}

export const useDatabaseWorkbenchStore = create<DatabaseWorkbenchStore>()(
  persist(
    (set, get) => ({
      drafts: {},
      history: [],
      objects: {},

      saveDrafts: (hostId, mine, owned) => {
        const stored = get().drafts[hostId];
        const next = mergeDrafts(stored, { ...mine, ...teamMark(hostId) }, owned);
        if (!sameDrafts(stored, next)) set((s) => ({ drafts: { ...s.drafts, [hostId]: next } }));
      },

      // Follows the terminal's command-history switch: SQL can carry secrets as literals.
      record: (input) => {
        if (!historyEnabled() || !input.sql.trim()) return;
        const entry: DbHistoryEntry = { ...input, sql: capStoredText(input.sql), id: crypto.randomUUID(), at: Date.now(), ...teamMark(input.hostId) };
        set((s) => ({ history: appendHistory(s.history, entry) }));
      },

      clearHistory: (hostId) => set((s) => {
        const { [hostId]: _, ...drafts } = s.drafts;
        const objects = changeObjects(s.objects, hostId, () => ({ recent: [] }));
        return { history: s.history.filter((e) => e.hostId !== hostId), drafts, objects };
      }),

      togglePin: (hostId, key) => set((s) => ({
        objects: changeObjects(s.objects, hostId, ({ pinned }) => {
          const rest = without(pinned, key);
          if (rest.length < pinned.length) return { pinned: rest };
          return pinned.length < MAX_PINNED_OBJECTS ? { pinned: [...pinned, key] } : {};
        }),
      })),

      // Pins are chosen on purpose; recents follow the command-history switch like the SQL history.
      recordRecent: (hostId, key) => {
        if (!historyEnabled()) return;
        set((s) => ({ objects: changeObjects(s.objects, hostId, ({ recent }) => ({ recent: [key, ...without(recent, key)].slice(0, MAX_RECENT_OBJECTS) })) }));
      },
    }),
    {
      name: "voltius-database-workbench",
      partialize: (s) => ({
        drafts: diskDrafts(s.drafts),
        history: s.history.filter(keptOnDisk),
        objects: Object.fromEntries(Object.entries(s.objects).filter(([, o]) => keptOnDisk(o))),
      }),
    },
  ),
);
