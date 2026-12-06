import type { DatabaseEngine } from "@/types";
import type {
  DbDataDiffSummary, DbDiffEntry, DbDiffKind, DbEndpoint, DbSchemaDiff, DbSchemaTree, DbTableNode,
} from "@/services/database";
import { DATABASE_ENGINE } from "./engines";
import { firstReason } from "./tools";

export interface DiffSides { other: DbEndpoint | null; swapped: boolean; tabSchema: string | null; otherSchema: string | null }

export const NO_SIDES: DiffSides = Object.freeze({ other: null, swapped: false, tabSchema: null, otherSchema: null });

export const orient = <T>(swapped: boolean, tab: T, other: T) => (swapped ? { source: other, target: tab } : { source: tab, target: other });

export const pickableSchemas = (engine: DatabaseEngine) => engine === "postgres" || engine === "mssql";

export const endpointKey = (e: DbEndpoint) => JSON.stringify([e.sessionId, e.database]);

export interface DiffHost {
  sessionId: string;
  host: string;
  engine: DatabaseEngine;
  entries: { database: string | null; name: string }[] | null;
  defaultName: string | null;
  /** The host's default database can be compared: it isn't a bare MySQL server. */
  ownSchema: boolean;
}

export interface EndpointOption { endpoint: DbEndpoint; name: string; host: string; engine: DatabaseEngine }

/** The tab's own database is listed too where it has schemas, or `withSelf`: two of them can be compared. */
export function endpointOptions(self: DbEndpoint, hosts: readonly DiffHost[], withSelf = false): EndpointOption[] {
  return hosts.flatMap((host) => {
    const listed: { database: string | null; name: string }[] = host.entries
      ?? (host.ownSchema ? [{ database: null, name: host.defaultName ?? host.host }] : []);
    return listed
      .map(({ database, name }) => ({ endpoint: { sessionId: host.sessionId, database }, name, host: host.host, engine: host.engine }))
      .filter((option) => withSelf || pickableSchemas(host.engine) || endpointKey(option.endpoint) !== endpointKey(self));
  });
}

/** The schema a side reads: the picked one, else the engine's default, else the tree's first; null when it has none. */
export function sideSchema(tree: DbSchemaTree | null, engine: DatabaseEngine, picked: string | null): string | null {
  const fallback = DATABASE_ENGINE[engine].defaultSchema ?? null;
  if (picked) return picked;
  if (!tree || !pickableSchemas(engine) || tree.schemas.some((s) => s.name === fallback)) return fallback;
  return tree.schemas[0]?.name ?? null;
}

export function scopeTables(tree: DbSchemaTree | null, engine: DatabaseEngine, schema: string | null) {
  if (!tree) return null;
  const wanted = sideSchema(tree, engine, schema);
  const node = tree.schemas.find((s) => s.name === wanted) ?? (pickableSchemas(engine) ? undefined : tree.schemas[0]);
  return node ? { schema: node.name, tables: node.tables.filter((x) => x.kind === "table") } : { schema: wanted ?? "", tables: [] };
}

const family = (engine: DatabaseEngine) => (engine === "mariadb" ? "mysql" : engine);
const caseSensitive = (engine: DatabaseEngine) => engine === "postgres" || engine === "mysql" || engine === "mariadb";

/** Mirrors the comparison's own rule: names match case-insensitively unless both sides keep case. */
export const foldsNames = (source: DatabaseEngine, target: DatabaseEngine) =>
  family(source) !== family(target) || !(caseSensitive(source) && caseSensitive(target));

export type PairReason = "missing" | "noKey" | "keyDiffers";

export interface TablePair {
  name: string;
  source: DbTableNode | null;
  target: DbTableNode | null;
  reason: PairReason | null;
}

export function tablePairs(source: readonly DbTableNode[], target: readonly DbTableNode[], fold: boolean): TablePair[] {
  const named = (name: string) => (fold ? name.toLowerCase() : name);
  const keyOf = (table: DbTableNode) => table.columns.filter((c) => c.primary_key).map((c) => named(c.name)).sort().join("\u0000");
  const findTable = (tables: readonly DbTableNode[], name: string) =>
    tables.find((x) => x.name === name) ?? tables.find((x) => named(x.name) === named(name)) ?? null;
  const pairs = source.map((table): TablePair => {
    const other = findTable(target, table.name);
    const reason = !other ? "missing" : !keyOf(table) || !keyOf(other) ? "noKey" : keyOf(table) !== keyOf(other) ? "keyDiffers" : null;
    return { name: table.name, source: table, target: other, reason };
  });
  const paired = new Set(pairs.map((p) => p.target));
  const targetOnly = target.filter((x) => !paired.has(x)).map((x): TablePair => ({ name: x.name, source: null, target: x, reason: "missing" }));
  return [...pairs, ...targetOnly];
}

export const DIFF_KINDS: readonly DbDiffKind[] = ["create", "alter", "drop"];

export const scriptable = (entry: DbDiffEntry) => entry.statements.length > 0;

export function diffGroups(diff: DbSchemaDiff) {
  return DIFF_KINDS.map((kind) => ({
    kind,
    entries: diff.entries.flatMap((entry, index) => (entry.kind === kind ? [{ entry, index }] : [])),
  })).filter((group) => group.entries.length > 0);
}

const dropsColumns = (entry: DbDiffEntry) => entry.notes.filter((n) => n.kind === "dropsColumnData").length;

/** Drops, and changes that drop a column, start unticked: the SQL never removes data the user didn't ask to. */
export const defaultPicks = (diff: DbSchemaDiff): number[] =>
  diff.sqlAvailable ? diff.entries.flatMap((entry, i) => (entry.kind !== "drop" && !dropsColumns(entry) && scriptable(entry) ? [i] : [])) : [];

/** The tables and columns the picked entries' SQL drops, with the data in them. */
export function droppedData(diff: DbSchemaDiff, picked: readonly number[]) {
  const entries = picked.map((i) => diff.entries[i]).filter((entry) => entry && scriptable(entry));
  return {
    tables: entries.filter((entry) => entry.kind === "drop" && !entry.view).length,
    columns: entries.reduce((sum, entry) => sum + dropsColumns(entry), 0),
  };
}

export function withPicks(diff: DbSchemaDiff, picked: readonly number[], indexes: readonly number[], on: boolean): number[] {
  if (!diff.sqlAvailable) return [];
  const chosen = new Set(picked);
  for (const i of indexes) {
    if (!on) chosen.delete(i);
    else if (diff.entries[i] && scriptable(diff.entries[i])) chosen.add(i);
  }
  return [...chosen].sort((a, b) => a - b);
}

export interface CompareReadiness {
  connected: boolean;
  noDatabase: boolean;
  noOther: boolean;
  /** A side's schemas are loaded and there is none to read. */
  noSchema: boolean;
  /** Both sides are one database and the same schema of it. */
  sameSchema: boolean;
  busy: boolean;
  otherBusy: boolean;
  loading?: boolean;
  noTable?: boolean;
}

export const compareBlocker = (state: CompareReadiness, prefix = "database.diff.blocked") => firstReason(prefix, {
  disconnected: !state.connected,
  noDatabase: state.noDatabase,
  noOther: state.noOther,
  noSchema: state.noSchema,
  sameSchema: state.sameSchema,
  busy: state.busy,
  otherBusy: state.otherBusy,
  loading: !!state.loading,
  noTable: !!state.noTable,
});

export const OPEN_LIMIT_BYTES = 1024 * 1024;

export const differences = (summary: DbDataDiffSummary) => summary.inserts + summary.updates + summary.deletes;

const scripted = (summary: DbDataDiffSummary) => summary.inserts + summary.updates + (summary.deletesSkipped ? 0 : summary.deletes);

export const dataScriptBlocker = (summary: DbDataDiffSummary, opening: boolean) => firstReason("database.diff.blocked", {
  nothing: scripted(summary) === 0,
  scriptTooLarge: summary.scriptTooLarge,
  noScript: summary.sqlAvailable && summary.scriptBytes === null,
  tooLarge: opening && (summary.scriptBytes ?? 0) > OPEN_LIMIT_BYTES,
});
