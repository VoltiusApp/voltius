// Executed-statement history, kept per vault scope (encrypted store "history").
// Connections without a vault scope keep it in memory only.
import { createScopedList } from "./scopedList";

export interface HistoryEntry {
  id: string;
  sql: string;
  at: number;
  /** Saved connection the statement ran on. */
  profileId?: string;
  database: string;
  elapsedMs: number;
  /** Rows returned or affected; null when unknown. */
  rows: number | null;
  error?: string;
}

export const HISTORY_LIMIT = 500;
/** Statements longer than this stay out of the stored history (scripts, dumps). */
export const MAX_STORED_SQL = 64 * 1024;
/** The encrypted store accepts at most 1 MiB per value. */
export const MAX_STORED_CHARS = 1_000_000;
const MAX_ERROR = 2000;

let counter = 0;
export function newHistoryId(): string {
  counter += 1;
  return "h-" + Date.now().toString(36) + "-" + counter;
}

/**
 * Adds entries (oldest first) to a newest-first list. A repeat of the most
 * recent statement replaces it instead of stacking duplicates.
 */
export function addHistory(
  list: readonly HistoryEntry[],
  entries: readonly HistoryEntry[],
  limit = HISTORY_LIMIT,
): HistoryEntry[] {
  let next = [...list];
  for (const entry of entries) {
    const top = next[0];
    const repeat = top && top.sql === entry.sql && top.database === entry.database;
    next = [entry, ...(repeat ? next.slice(1) : next)];
  }
  return next.slice(0, limit);
}

function toEntry(value: unknown): HistoryEntry | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== "string" || typeof raw.sql !== "string" || typeof raw.at !== "number")
    return null;
  return {
    id: raw.id,
    sql: raw.sql,
    at: raw.at,
    profileId: typeof raw.profileId === "string" ? raw.profileId : undefined,
    database: typeof raw.database === "string" ? raw.database : "",
    elapsedMs: typeof raw.elapsedMs === "number" ? raw.elapsedMs : 0,
    rows: typeof raw.rows === "number" ? raw.rows : null,
    error: typeof raw.error === "string" ? raw.error : undefined,
  };
}

/** Parses stored history (newest first). Throws on corrupt data. */
export function parseHistory(json: string | null): HistoryEntry[] {
  if (!json) return [];
  const data: unknown = JSON.parse(json);
  if (!Array.isArray(data)) throw Error("Query history is not a list");
  return data
    .map(toEntry)
    .filter((e): e is HistoryEntry => e !== null)
    .slice(0, HISTORY_LIMIT);
}

/**
 * JSON for the store: drops oversized statements, truncates long error texts
 * and drops the oldest entries until the value fits the store limit.
 */
export function serializeHistory(list: readonly HistoryEntry[]): string {
  let kept = list
    .filter((e) => e.sql.length <= MAX_STORED_SQL)
    .slice(0, HISTORY_LIMIT)
    .map((e) => (e.error && e.error.length > MAX_ERROR ? { ...e, error: e.error.slice(0, MAX_ERROR) } : e));
  let json = JSON.stringify(kept);
  while (json.length > MAX_STORED_CHARS && kept.length) {
    kept = kept.slice(0, Math.max(0, Math.floor(kept.length * 0.9)));
    json = JSON.stringify(kept);
  }
  return json;
}

/** Case-insensitive search over statement, database and error text. */
export function searchHistory(list: readonly HistoryEntry[], term: string): HistoryEntry[] {
  const needle = term.trim().toLowerCase();
  if (!needle) return [...list];
  return list.filter((e) =>
    [e.sql, e.database, e.error ?? ""].some((text) => text.toLowerCase().includes(needle)),
  );
}

export const historyList = createScopedList<HistoryEntry>(
  "history",
  { parse: parseHistory, serialize: serializeHistory },
  800,
);
