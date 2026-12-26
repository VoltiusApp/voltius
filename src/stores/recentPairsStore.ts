import { create } from "zustand";
import { persist } from "zustand/middleware";
import { hostsKey, namesTeamHost, parseEnds, type PairEnds } from "@/services/sftpPairs";
import { isTeamConnection } from "@/services/teamConnectionIds";

/** `team`: names a team host, so it stays in memory and is never written to disk. */
export interface RecentPair extends PairEnds {
  team?: true;
}

export const MAX_KEPT = 20;

interface RecentPairsStore {
  /** Last used first, one per couple of hosts. On this device only: nothing here is synced. */
  rows: RecentPair[];
  note: (ends: PairEnds) => void;
  remove: (ends: PairEnds) => void;
}

const without = (rows: RecentPair[], key: string) => rows.filter((row) => hostsKey(row) !== key);

function parseRecents(value: unknown): RecentPair[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => (row && typeof row === "object" ? parseEnds(row as Record<string, unknown>) ?? [] : []));
}

export const useRecentPairsStore = create<RecentPairsStore>()(
  persist(
    (set) => ({
      rows: [],
      note: ({ left, right }) => set(({ rows }) => {
        const key = hostsKey({ left, right });
        // Sticky: once access is revoked the host no longer looks like a team one, and would reach the disk.
        const team = rows.some((row) => row.team && hostsKey(row) === key) || namesTeamHost({ left, right }, isTeamConnection);
        const row: RecentPair = team ? { left, right, team } : { left, right };
        return { rows: [row, ...without(rows, key)].slice(0, MAX_KEPT) };
      }),
      remove: (ends) => set(({ rows }) => ({ rows: without(rows, hostsKey(ends)) })),
    }),
    {
      name: "voltius-sftp-recent-pairs",
      partialize: ({ rows }) => ({ rows: rows.filter((row) => !row.team) }),
      merge: (persisted, current) => ({ ...current, rows: parseRecents((persisted as { rows?: unknown } | undefined)?.rows) }),
    },
  ),
);
