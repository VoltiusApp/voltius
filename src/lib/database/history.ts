import { searchMatcher } from "@/utils/search";
import type { DbExecSummary } from "@/services/database";
import { bestEffort } from "@/utils/bestEffort";
import type { TypedOnHost } from "@/stores/localHistoryPolicy";

export const HISTORY_PER_HOST = 500;

export const MAX_STORED_TEXT = 64 * 1024;
export const TRUNCATED_MARK = "\n-- [truncated]";

export const capStoredText = (text: string) =>
  text.length > MAX_STORED_TEXT ? text.slice(0, MAX_STORED_TEXT) + TRUNCATED_MARK : text;

export interface DbHistoryEntry extends TypedOnHost {
  id: string;
  hostId: string;
  sql: string;
  at: number;
  durationMs: number | null;
  /** Rows returned, or affected by a write; null when the engine did not say. */
  rows: number | null;
  error?: string;
  agent?: true;
}

export type DbHistoryInput = Omit<DbHistoryEntry, "id" | "at" | "team">;

/** Runs one statement and records it, failed or not; recording never changes the run's outcome. */
export async function withHistory<T>(
  record: (input: DbHistoryInput) => void,
  entry: Pick<DbHistoryInput, "hostId" | "sql" | "agent">,
  run: () => Promise<T>,
  measure: (out: T) => { rows: number | null; elapsedMs: number | null },
): Promise<T> {
  const started = Date.now();
  let out: T;
  try {
    out = await run();
  } catch (e) {
    bestEffort(() => record({ ...entry, rows: null, durationMs: Date.now() - started, error: e instanceof Error ? e.message : String(e) }));
    throw e;
  }
  bestEffort(() => {
    const { rows, elapsedMs } = measure(out);
    record({ ...entry, rows, durationMs: elapsedMs ?? Date.now() - started });
  });
  return out;
}

/** Rows returned, else rows affected, and the engine's time. */
export const resultOutcome = ({ columns, rows, summary }: { columns: readonly unknown[] | null; rows: readonly unknown[]; summary: DbExecSummary | null }) => ({
  rows: columns ? rows.length : summary?.rows_affected ?? null,
  elapsedMs: summary?.elapsed_ms ?? null,
});

/** Appends `entry`, dropping that host's oldest entries past `cap`. */
export function appendHistory(entries: readonly DbHistoryEntry[], entry: DbHistoryEntry, cap = HISTORY_PER_HOST): DbHistoryEntry[] {
  const next = [...entries, entry];
  let excess = next.filter((e) => e.hostId === entry.hostId).length - cap;
  if (excess <= 0) return next;
  return next.filter((e) => e.hostId !== entry.hostId || excess-- <= 0);
}

/** One host's entries, newest first, matching `query` in their SQL or error. */
export function searchHistory(entries: readonly DbHistoryEntry[], hostId: string, query: string): DbHistoryEntry[] {
  const match = searchMatcher(query);
  return entries.filter((e) => e.hostId === hostId && match(e.sql, e.error)).reverse();
}
