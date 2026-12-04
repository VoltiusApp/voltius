// A keyed map merged row by row: a list under last-write-wins would lose a row
// created on another device and revive one deleted there.

import { canonical } from "@/services/crdt";

export interface RowClock {
  updatedAt: string;
  deletedAt?: string;
}

export type SyncedRows<R extends RowClock> = Record<string, R>;

export const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export const EPOCH = new Date(0).toISOString();

export function isAliveRow(row: RowClock): boolean {
  return !row.deletedAt || row.updatedAt > row.deletedAt;
}

/** The rows `parseRow` accepts; whatever else `value` holds is dropped. */
export function parseRows<R extends RowClock>(
  value: unknown,
  parseRow: (row: Record<string, unknown>) => R | null,
): SyncedRows<R> {
  if (!value || typeof value !== "object") return {};
  const out: SyncedRows<R> = {};
  for (const [id, raw] of Object.entries(value)) {
    const row = raw && typeof raw === "object" ? parseRow(raw as Record<string, unknown>) : null;
    if (row) out[id] = row;
  }
  return out;
}

// Field-wise, like `crdt.ts`: `deletedAt` takes the later of the two so a device
// that never saw the deletion cannot drop it. Equal timestamps keep local.
function mergeRow<R extends RowClock>(local: R, remote: R): R {
  const { deletedAt: _, ...winner } = remote.updatedAt > local.updatedAt ? remote : local;
  const deletedAt = [local.deletedAt, remote.deletedAt].filter(Boolean).sort().pop();
  return (deletedAt ? { ...winner, deletedAt } : winner) as R;
}

export function mergeRows<R extends RowClock>(
  local: SyncedRows<R>,
  remote: SyncedRows<R>,
): { value: SyncedRows<R>; updated: boolean } {
  const value: SyncedRows<R> = {};
  let updated = false;

  for (const id of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const localRow = local[id];
    const remoteRow = remote[id];
    const merged = localRow && remoteRow ? mergeRow(localRow, remoteRow) : (localRow ?? remoteRow);
    value[id] = merged;
    if (!localRow || canonical(localRow) !== canonical(merged)) updated = true;
  }

  return { value, updated };
}

export function pruneTombstones<R extends RowClock>(rows: SyncedRows<R>, now: number = Date.now()): SyncedRows<R> {
  const out: SyncedRows<R> = {};
  for (const [id, row] of Object.entries(rows)) {
    if (row.deletedAt && !isAliveRow(row) && now - Date.parse(row.deletedAt) > TOMBSTONE_TTL_MS) continue;
    out[id] = row;
  }
  return out;
}

export function newestRowTimestamp(rows: SyncedRows<RowClock>): string {
  let newest = EPOCH;
  for (const row of Object.values(rows)) {
    for (const ts of [row.updatedAt, row.deletedAt]) {
      if (ts && ts > newest) newest = ts;
    }
  }
  return newest;
}
