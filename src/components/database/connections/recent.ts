// Device-local "Recent" list of opened saved profiles. A per-viewer
// convenience: storage may be missing or blocked, so every access is guarded
// and the library renders without it.
import { useSyncExternalStore } from "react";

const STORAGE_KEY = "voltius.database.recent.v1";
const LIMIT = 12;

export interface RecentEntry {
  key: string;
  at: number;
}

const listeners = new Set<() => void>();
let cache: RecentEntry[] | null = null;

function parse(raw: string | null): RecentEntry[] {
  if (!raw) return [];
  const data: unknown = JSON.parse(raw);
  if (!Array.isArray(data)) return [];
  return data
    .filter(
      (e): e is RecentEntry =>
        !!e && typeof e.key === "string" && typeof e.at === "number" && Number.isFinite(e.at),
    )
    .slice(0, LIMIT);
}

export function readRecent(): RecentEntry[] {
  if (cache) return cache;
  try {
    cache = parse(localStorage.getItem(STORAGE_KEY));
  } catch {
    // Blocked or corrupt storage: start an empty list for this session.
    cache = [];
  }
  return cache;
}

function write(next: RecentEntry[]) {
  cache = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable: the in-memory list still serves this session.
  }
  for (const listener of listeners) listener();
}

export function rememberRecent(key: string, now = Date.now()) {
  write([{ key, at: now }, ...readRecent().filter((e) => e.key !== key)].slice(0, LIMIT));
}

export function forgetRecent(key: string) {
  const current = readRecent();
  if (current.some((e) => e.key === key)) write(current.filter((e) => e.key !== key));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRecent(): RecentEntry[] {
  return useSyncExternalStore(subscribe, readRecent, readRecent);
}

/** Test hook: drops the in-memory copy so the next read goes to storage. */
export function resetRecentCache() {
  cache = null;
}
