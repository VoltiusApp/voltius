import { create } from "zustand";
import { persist } from "zustand/middleware";
import { isTeamConnection } from "@/services/teamConnectionIds";
import { appendHistory, type DbHistoryEntry, type DbHistoryInput } from "@/lib/database/history";
import { getToggle } from "./toggleSettingsStore";

export interface DbTabDraft {
  id: string;
  name: string;
  text: string;
  rowLimit: number;
  savedQueryId: string | null;
}

export interface DbHostDrafts {
  tabs: DbTabDraft[];
  activeTabId: string;
}

interface DatabaseWorkbenchStore {
  /** Each database host's query tabs on this device, by connection id. */
  drafts: Record<string, DbHostDrafts>;
  history: DbHistoryEntry[];
  saveDrafts: (hostId: string, drafts: DbHostDrafts) => void;
  record: (entry: DbHistoryInput) => void;
  clearHistory: (hostId: string) => void;
}

const sameDrafts = (a: DbHostDrafts | undefined, b: DbHostDrafts) =>
  !!a && a.activeTabId === b.activeTabId && a.tabs.length === b.tabs.length
  && a.tabs.every((t, i) => {
    const o = b.tabs[i];
    return t.id === o.id && t.name === o.name && t.text === o.text && t.rowLimit === o.rowLimit && t.savedQueryId === o.savedQueryId;
  });

export const useDatabaseWorkbenchStore = create<DatabaseWorkbenchStore>()(
  persist(
    (set, get) => ({
      drafts: {},
      history: [],

      saveDrafts: (hostId, drafts) => {
        if (!sameDrafts(get().drafts[hostId], drafts)) set((s) => ({ drafts: { ...s.drafts, [hostId]: drafts } }));
      },

      // Follows the terminal's command-history switch: SQL can carry secrets as literals.
      record: (input) => {
        if (!getToggle("command-history") || !input.sql.trim()) return;
        const entry: DbHistoryEntry = {
          ...input,
          id: crypto.randomUUID(),
          at: Date.now(),
          ...(isTeamConnection(input.hostId) ? { team: true as const } : {}),
        };
        set((s) => ({ history: appendHistory(s.history, entry) }));
      },

      clearHistory: (hostId) => set((s) => ({ history: s.history.filter((e) => e.hostId !== hostId) })),
    }),
    {
      name: "voltius-database-workbench",
      partialize: (s) => ({ drafts: s.drafts, history: s.history.filter((e) => !e.team) }),
    },
  ),
);
