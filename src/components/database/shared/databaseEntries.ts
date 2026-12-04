import type { DbDatabases } from "@/services/database";
import type { DatabaseEngine } from "@/types";

export interface DbEntry { database: string | null; name: string; isDefault: boolean }

/** A query tab's database picker entry; a null `name` is the server's default database. */
export interface DbChoice { database: string | null; name: string | null; available: boolean }

export function databaseEntries(engine: DatabaseEngine, list: DbDatabases | null): DbEntry[] | null {
  if (engine === "sqlite" || !list?.complete) return null;
  const host = list.default;
  const own: DbEntry[] = host === null ? [] : [{ database: null, name: host, isDefault: true }];
  const others = list.names
    .filter((name) => name !== host)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ database: name, name, isDefault: false }));
  const entries = [...own, ...others];
  // Without a database of its own the host has no other tree to show, so even one database is a level.
  return entries.length < (host === null ? 1 : 2) ? null : entries;
}

/** Null when the host shows one database and the tab is on it; the tab's own database stays a choice when gone. */
export function databaseChoices(engine: DatabaseEngine, list: DbDatabases | null, current: string | null): DbChoice[] | null {
  const entries = databaseEntries(engine, list);
  if (!entries && current === null) return null;
  const named = (entries ?? []).filter((e) => e.database !== null).map((e) => ({ database: e.database, name: e.name, available: true }));
  const choices: DbChoice[] = [{ database: null, name: list?.default ?? null, available: true }, ...named];
  if (current === null || named.some((c) => c.database === current)) return choices;
  return [...choices, { database: current, name: current, available: !list?.complete }];
}
