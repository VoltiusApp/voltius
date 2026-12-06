import type { DbSchemaTree } from "@/services/database";
import { isoDate } from "@/utils/isoDate";
import type { TableRef } from "./sql";
import { firstReason } from "./tools";

export interface DumpEntry { key: string; schema: string; name: string; view: boolean }

/** `all` follows the schema as it reloads; a list keeps only the objects it names. */
export type DumpChoice = "all" | readonly string[];

export const dumpKey = (schema: string, name: string) => JSON.stringify([schema, name]);

export const dumpEntries = (tree: DbSchemaTree | null): DumpEntry[] =>
  tree?.schemas.flatMap((s) => s.tables.map((t) => ({ key: dumpKey(s.name, t.name), schema: s.name, name: t.name, view: t.kind === "view" }))) ?? [];

export const presetChoice = (table: TableRef | null): DumpChoice => (table ? [dumpKey(table.schema, table.table)] : "all");

export const chosenKeys = (choice: DumpChoice, entries: readonly DumpEntry[]): ReadonlySet<string> => {
  const known = new Set(entries.map((e) => e.key));
  return choice === "all" ? known : new Set(choice.filter((key) => known.has(key)));
};

export function withKeys(choice: DumpChoice, entries: readonly DumpEntry[], keys: readonly string[], on: boolean): DumpChoice {
  const chosen = new Set(chosenKeys(choice, entries));
  for (const key of keys) {
    if (on) chosen.add(key);
    else chosen.delete(key);
  }
  return chosen.size === entries.length ? "all" : entries.filter((e) => chosen.has(e.key)).map((e) => e.key);
}

export interface DumpReadiness {
  connected: boolean;
  noDatabase: boolean;
  busy: boolean;
  loading: boolean;
  objects: number;
  structure: boolean;
  data: boolean;
}

export const dumpBlocker = (state: DumpReadiness) => firstReason("database.dump.blocked", {
  disconnected: !state.connected,
  noDatabase: state.noDatabase,
  busy: state.busy,
  loading: state.loading,
  noObjects: state.objects === 0,
  nothing: !state.structure && !state.data,
});

const UNSAFE = /[\\/:*?"<>|]/g;

export const dumpFileName = (database: string, at: Date, extension = "sql") => `${database.replace(UNSAFE, "_")}-${isoDate(at)}.${extension}`;
