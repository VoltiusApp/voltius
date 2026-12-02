// Saved queries, stored encrypted per vault scope (storeGet/storeSet "queries").
// Shared with the command palette, which lists and opens them.
import { createScopedList } from "./scopedList";

export interface SavedQuery {
  id: string;
  name: string;
  sql: string;
  /** Saved connection the query was written for; absent = any connection. */
  profileId?: string;
  folder?: string;
  updatedAt: number;
}

const MAX_NAME = 200;

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function toSavedQuery(value: unknown): SavedQuery | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== "string" || typeof raw.name !== "string" || typeof raw.sql !== "string")
    return null;
  return {
    id: raw.id,
    name: raw.name.slice(0, MAX_NAME),
    sql: raw.sql,
    profileId: optionalString(raw.profileId),
    folder: optionalString(raw.folder),
    updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : 0,
  };
}

/** Parses the stored JSON. Throws on corrupt data; skips malformed entries. */
export function parseSavedQueries(json: string | null): SavedQuery[] {
  if (!json) return [];
  const data: unknown = JSON.parse(json);
  if (!Array.isArray(data)) throw Error("Saved queries are not a list");
  return data.map(toSavedQuery).filter((q): q is SavedQuery => q !== null);
}

export function serializeSavedQueries(list: readonly SavedQuery[]): string {
  return JSON.stringify(list);
}

export const savedQueryList = createScopedList<SavedQuery>("queries", {
  parse: parseSavedQueries,
  serialize: serializeSavedQueries,
});

/** Saved queries of a vault scope (cached after the first read). */
export function loadSavedQueries(scope: string): Promise<SavedQuery[]> {
  return savedQueryList.load(scope);
}

/** Replaces the saved queries of a vault scope. */
export async function saveSavedQueries(scope: string, list: SavedQuery[]): Promise<void> {
  await savedQueryList.update(scope, () => list);
}

export function newSavedQueryId(): string {
  return "q-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}

/** Inserts or replaces by id; the changed entry moves to the front. */
export function upsertSavedQuery(list: readonly SavedQuery[], entry: SavedQuery): SavedQuery[] {
  return [entry, ...list.filter((q) => q.id !== entry.id)];
}

export function removeSavedQuery(list: readonly SavedQuery[], id: string): SavedQuery[] {
  return list.filter((q) => q.id !== id);
}

export function renameSavedQuery(
  list: readonly SavedQuery[],
  id: string,
  name: string,
  now = Date.now(),
): SavedQuery[] {
  const trimmed = name.trim().slice(0, MAX_NAME);
  if (!trimmed) return [...list];
  return list.map((q) => (q.id === id ? { ...q, name: trimmed, updatedAt: now } : q));
}

/** Queries visible for a connection: its own plus the ones not bound to any connection. */
export function queriesFor(
  list: readonly SavedQuery[],
  profileId: string | undefined,
  onlyThisConnection: boolean,
): SavedQuery[] {
  if (!onlyThisConnection) return [...list];
  return list.filter((q) => !q.profileId || q.profileId === profileId);
}
