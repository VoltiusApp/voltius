import { create } from "zustand";
import { persist } from "zustand/middleware";
import { pushSettingsChange, settingsStamp } from "./remoteApplyGuard";
import { parsePairsSection, type PairBody, type PairsSection, type SyncedPair } from "@/services/sftpPairs";
import { isAliveRow, pruneTombstones } from "@/services/syncedRows";

interface SftpPairsStore {
  /** Saved pairs and the tombstones of deleted ones, by id. */
  rows: PairsSection;
  /** The new pair's id. */
  save: (pair: PairBody) => string;
  /** Renames a pair or points it at other folders; a deleted or unknown one is left alone. */
  change: (id: string, patch: Partial<PairBody>) => void;
  remove: (id: string) => void;
  applySynced: (rows: PairsSection) => void;
}

export const useSftpPairsStore = create<SftpPairsStore>()(
  persist(
    (set, get) => {
      const live = (id: string): (SyncedPair & PairBody) | null => {
        const row = get().rows[id];
        return row?.name && row.left && row.right && isAliveRow(row) ? (row as SyncedPair & PairBody) : null;
      };
      const write = (id: string, row: SyncedPair) => {
        set((s) => ({ rows: { ...s.rows, [id]: row } }));
        pushSettingsChange();
      };

      return {
        rows: {},

        save: ({ name, left, right }) => {
          const id = crypto.randomUUID();
          write(id, { name, left, right, updatedAt: settingsStamp() });
          return id;
        },

        change: (id, patch) => {
          const row = live(id);
          if (row) write(id, { ...row, ...patch, updatedAt: settingsStamp() });
        },

        // The tombstone is never dated before the row itself: a pair saved by a
        // device whose clock runs ahead would otherwise survive its own deletion.
        remove: (id) => {
          const row = live(id);
          if (!row) return;
          const now = settingsStamp();
          write(id, { updatedAt: row.updatedAt, deletedAt: now > row.updatedAt ? now : row.updatedAt });
        },

        // Rows carry their own clocks, so nothing is stamped here.
        applySynced: (rows) => {
          set({ rows: pruneTombstones(rows) });
          pushSettingsChange();
        },
      };
    },
    {
      name: "voltius-sftp-pairs",
      partialize: (s) => ({ rows: s.rows }),
      // What is on disk is read like a section from another device: only pairs come back.
      merge: (persisted, current) => ({ ...current, rows: parsePairsSection((persisted as { rows?: unknown } | undefined)?.rows) }),
    },
  ),
);
