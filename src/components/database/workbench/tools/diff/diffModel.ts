// Pure helpers for schema and data comparison.
//
// Orientation used by both diff tools: the SOURCE is this tab's connection
// (the desired state), the TARGET is the connection that would change. The
// library calls are therefore made as "turn target into source":
//   diffSchemas(target, source) / diffRows(keys, targetRows, sourceRows)
// so "added" means "exists only in the source, must be created on the target".
import { diffRows, diffSchemas, migrationSql } from "@/lib/database/schemaDiff";
import { identifier } from "@/lib/database/gridEdits";
import { sqlLiteral } from "@/lib/database/sqlExport";
import type {
  Cell,
  ColumnInfo,
  DatabaseEngine,
  RowDiff,
  SchemaDiffEntry,
  SchemaSnapshot,
} from "@/lib/database/types";

export function compareSchemas(source: SchemaSnapshot, target: SchemaSnapshot): SchemaDiffEntry[] {
  return diffSchemas(target, source);
}

/** DDL for the target connection that makes it match the source. */
export function schemaMigration(
  entries: SchemaDiffEntry[],
  source: SchemaSnapshot,
  target: Pick<SchemaSnapshot, "engine" | "schema">,
): string {
  return migrationSql(target.engine, target.schema, entries, source);
}

export function compareRows(keyColumns: number[], sourceRows: Cell[][], targetRows: Cell[][]): RowDiff[] {
  return diffRows(keyColumns, targetRows, sourceRows);
}

export type ChangeKind = "create" | "drop" | "alter";

export interface DiffGroup {
  /** Table or view name. */
  name: string;
  objectType: "table" | "view";
  change: ChangeKind;
  entries: SchemaDiffEntry[];
}

function objectOf(entry: SchemaDiffEntry): { name: string; objectType: "table" | "view" } {
  return "view" in entry
    ? { name: entry.view, objectType: "view" }
    : { name: entry.table, objectType: "table" };
}

function changeOf(entry: SchemaDiffEntry): ChangeKind {
  if (entry.kind === "table-added" || entry.kind === "view-added") return "create";
  if (entry.kind === "table-removed" || entry.kind === "view-removed") return "drop";
  return "alter";
}

const CHANGE_ORDER: Record<ChangeKind, number> = { create: 0, alter: 1, drop: 2 };

/** One group per table/view, creates first, then alters, then drops; names sorted. */
export function groupSchemaDiff(entries: readonly SchemaDiffEntry[]): DiffGroup[] {
  const groups = new Map<string, DiffGroup>();
  for (const entry of entries) {
    const { name, objectType } = objectOf(entry);
    const key = objectType + "\u0000" + name;
    const existing = groups.get(key);
    const change = changeOf(entry);
    if (!existing) {
      groups.set(key, { name, objectType, change, entries: [entry] });
      continue;
    }
    // A table created or dropped as a whole is not "altered" by its parts.
    const merged = existing.change === "alter" ? change : existing.change;
    groups.set(key, { ...existing, change: merged, entries: [...existing.entries, entry] });
  }
  return [...groups.values()].sort(
    (a, b) =>
      CHANGE_ORDER[a.change] - CHANGE_ORDER[b.change] ||
      a.objectType.localeCompare(b.objectType) ||
      a.name.localeCompare(b.name),
  );
}

export function schemaDiffSummary(groups: readonly DiffGroup[]): Record<ChangeKind, number> {
  return groups.reduce(
    (acc, g) => ({ ...acc, [g.change]: acc[g.change] + 1 }),
    { create: 0, drop: 0, alter: 0 } as Record<ChangeKind, number>,
  );
}

/** Short type/nullability/default description of a column for change details. */
export function columnSignature(column: ColumnInfo): string {
  const parts = [column.type, column.nullable ? "NULL" : "NOT NULL"];
  if (column.defaultValue !== null) parts.push(`DEFAULT ${column.defaultValue}`);
  return parts.join(" ");
}

export interface RowDiffSummary {
  added: number;
  removed: number;
  changed: number;
}

export function rowDiffSummary(diffs: readonly RowDiff[]): RowDiffSummary {
  return diffs.reduce(
    (acc, d) => ({ ...acc, [d.kind]: acc[d.kind] + 1 }),
    { added: 0, removed: 0, changed: 0 } as RowDiffSummary,
  );
}

/**
 * Statements that make the target table match the source rows: INSERT rows
 * only in the source, DELETE rows only in the target, UPDATE changed columns.
 * Rows are identified by `keyColumns`; values are SQL literals.
 */
export function syncStatements(
  engine: DatabaseEngine,
  table: { schema: string; name: string },
  columns: readonly string[],
  keyColumns: readonly number[],
  diffs: readonly RowDiff[],
): string[] {
  if (!keyColumns.length) throw new Error("Key columns are required to synchronize rows");
  const q = (name: string) => identifier(engine, name);
  const target = (table.schema ? q(table.schema) + "." : "") + q(table.name);
  const where = (row: readonly Cell[]) =>
    keyColumns
      .map((i) => (row[i] === null ? `${q(columns[i])} IS NULL` : `${q(columns[i])} = ${sqlLiteral(engine, row[i])}`))
      .join(" AND ");
  return diffs.map((diff) => {
    if (diff.kind !== "changed")
      return diff.kind === "added"
        ? `INSERT INTO ${target} (${columns.map(q).join(", ")}) VALUES (${diff.row.map((v) => sqlLiteral(engine, v)).join(", ")})`
        : `DELETE FROM ${target} WHERE ${where(diff.row)}`;
    const sets = diff.columns.map((i) => `${q(columns[i])} = ${sqlLiteral(engine, diff.after[i])}`);
    return `UPDATE ${target} SET ${sets.join(", ")} WHERE ${where(diff.before)}`;
  });
}

/** Indexes of the columns present (by name) in both tables, in source order. */
export function commonColumns(source: readonly string[], target: readonly string[]): number[] {
  const names = new Set(target);
  return source.flatMap((name, i) => (names.has(name) ? [i] : []));
}
