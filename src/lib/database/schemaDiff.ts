// Structure and data comparison between two connections, plus ER layout.
//
// Direction everywhere: the FIRST argument is the current state, the SECOND
// the desired state. "*-added" exists only in the second, "*-removed" only in
// the first, "*-changed" carries before = first and after = second.
// migrationSql turns the current database into the desired one; its `source`
// argument is the desired snapshot (definitions of objects to create).
//
// CONTRACT: shared by the schema-diff, data-diff and ER-diagram tools.
import type {
  Cell,
  ColumnDraft,
  ColumnInfo,
  DatabaseEngine,
  DesignChange,
  ForeignKeyInfo,
  IndexInfo,
  MetadataContext,
  ObjectKind,
  ObjectRef,
  RowDiff,
  SchemaDiffEntry,
  SchemaSnapshot,
  TableDetails,
} from "./types.ts";
import {
  createTableStatement,
  describeTable,
  designStatements,
  listObjects,
  objectDdl,
  supportedKinds,
  tableActionStatements,
} from "./metadata.ts";
import { identifier } from "./gridEdits.ts";
import { typeCategory } from "./browse.ts";
import { escapeRegExp, hex } from "./textCodec.ts";

export { ER_LAYOUT, layoutEr, type ErEdge, type ErNode } from "./erLayout.ts";

/** Catalog access used by snapshots; injectable for tests. */
export interface SnapshotSource {
  supportedKinds: typeof supportedKinds;
  listObjects: typeof listObjects;
  describeTable: typeof describeTable;
  objectDdl: typeof objectDdl;
}

const byName = <T extends { name: string }>(a: T, b: T) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** Reads tables (with full details) and view definitions of one schema. */
export async function snapshotSchema(
  ctx: MetadataContext,
  schema: string,
  onProgress?: (done: number, total: number) => void,
): Promise<SchemaSnapshot> {
  return snapshotSchemaWith({ supportedKinds, listObjects, describeTable, objectDdl }, ctx, schema, onProgress);
}

/** `snapshotSchema` with explicit catalog access. Reads sequentially (one request per connection). */
export async function snapshotSchemaWith(
  source: SnapshotSource,
  ctx: MetadataContext,
  schema: string,
  onProgress?: (done: number, total: number) => void,
): Promise<SchemaSnapshot> {
  const kinds = source.supportedKinds(ctx.engine);
  const tables = [...(await source.listObjects(ctx, schema, "table"))].sort(byName);
  const views: ObjectRef[] = [];
  for (const kind of ["view", "materialized-view"] as ObjectKind[])
    if (kinds.includes(kind)) views.push(...(await source.listObjects(ctx, schema, kind)));
  views.sort(byName);
  const total = tables.length + views.length;
  let done = 0;
  onProgress?.(done, total);
  const snapshot: SchemaSnapshot = { engine: ctx.engine, schema, tables: [], views: [] };
  for (const table of tables) {
    snapshot.tables.push(await source.describeTable(ctx, table));
    onProgress?.(++done, total);
  }
  for (const view of views) {
    snapshot.views.push({ name: view.name, definition: await source.objectDdl(ctx, view) });
    onProgress?.(++done, total);
  }
  return snapshot;
}

// ---------------------------------------------------------------------------
// Schema comparison

/** Pairs items by exact name, then case-insensitively among the rest. */
function pairUp<T>(current: readonly T[], desired: readonly T[], name: (item: T) => string) {
  const pairs: [T, T][] = [];
  const left = [...current];
  const right = [...desired];
  for (const exact of [true, false]) {
    for (let i = 0; i < right.length; ) {
      const key = exact ? name(right[i]) : name(right[i]).toLowerCase();
      const j = left.findIndex((item) => (exact ? name(item) : name(item).toLowerCase()) === key);
      if (j < 0) {
        i++;
        continue;
      }
      pairs.push([left[j], right[i]]);
      left.splice(j, 1);
      right.splice(i, 1);
    }
  }
  return { pairs, onlyCurrent: left, onlyDesired: right };
}

function normalizeType(type: string): string {
  return type.trim().toLowerCase().replace(/\s+/g, " ").replace(/\s*([(),])\s*/g, "$1");
}

function stripParens(text: string): string {
  let value = text.trim();
  while (/^\(.*\)$/s.test(value)) {
    let depth = 0;
    let wraps = true;
    for (let i = 0; i < value.length - 1 && wraps; i++) {
      if (value[i] === "(") depth++;
      else if (value[i] === ")" && --depth === 0) wraps = false;
    }
    if (!wraps) break;
    value = value.slice(1, -1).trim();
  }
  return value;
}

/** Default expression without cosmetic differences (outer parens, PostgreSQL casts, keyword case). */
export function normalizeDefault(value: string | null): string {
  if (value === null) return "";
  const text = stripParens(value).replace(/::[a-z_ ]+(?:\([^)]*\))?(?:\[\])?$/i, "").trim();
  return /['"`[]/.test(text) ? text : text.toLowerCase();
}

const ACTION_DEFAULTS = new Set(["", "NO ACTION", "RESTRICT"]);
const action = (value: string | undefined) => {
  const upper = (value ?? "").toUpperCase();
  return ACTION_DEFAULTS.has(upper) ? "" : upper;
};

function columnDiffers(before: ColumnInfo, after: ColumnInfo, sameEngine: boolean): boolean {
  if (before.nullable !== after.nullable || before.autoIncrement !== after.autoIncrement) return true;
  if (!sameEngine) return typeCategory(before.type) !== typeCategory(after.type);
  return (
    normalizeType(before.type) !== normalizeType(after.type) ||
    normalizeDefault(before.defaultValue) !== normalizeDefault(after.defaultValue) ||
    (before.comment ?? "") !== (after.comment ?? "")
  );
}

function indexKey(index: IndexInfo, fold: boolean): string {
  const columns = index.columns.map((c) => (fold ? c.toLowerCase() : c)).join(",");
  return (index.primary ? "P" : index.unique ? "U" : "I") + ":" + columns;
}

function foreignKeyKey(fk: ForeignKeyInfo, schema: string, fold: boolean): string {
  const f = (s: string) => (fold ? s.toLowerCase() : s);
  const refSchema = fk.refSchema === schema || !fk.refSchema ? "" : f(fk.refSchema);
  return [fk.columns.map(f).join(","), refSchema, f(fk.refTable), fk.refColumns.map(f).join(","), action(fk.onDelete), action(fk.onUpdate)].join("|");
}

/** Items present on one side only, compared by key (each side may key differently). */
function keyedDiff<T>(current: readonly T[], desired: readonly T[], currentKey: (item: T) => string, desiredKey = currentKey) {
  const currentKeys = new Set(current.map(currentKey));
  const desiredKeys = new Set(desired.map(desiredKey));
  return {
    added: desired.filter((item) => !currentKeys.has(desiredKey(item))),
    removed: current.filter((item) => !desiredKeys.has(currentKey(item))),
  };
}

function compareTables(current: SchemaSnapshot, desired: SchemaSnapshot, before: TableDetails, after: TableDetails): SchemaDiffEntry[] {
  const table = after.ref.name;
  const same = current.engine === desired.engine;
  const entries: SchemaDiffEntry[] = [];
  const columns = pairUp(before.columns, after.columns, (c) => c.name);
  for (const column of columns.onlyCurrent) entries.push({ kind: "column-removed", table, column });
  for (const column of columns.onlyDesired) entries.push({ kind: "column-added", table, column });
  for (const [b, a] of columns.pairs)
    if (columnDiffers(b, a, same)) entries.push({ kind: "column-changed", table, column: a.name, before: b, after: a });
  const indexes = keyedDiff(before.indexes, after.indexes, (i) => indexKey(i, !same));
  for (const index of indexes.removed) entries.push({ kind: "index-removed", table, index });
  for (const index of indexes.added) entries.push({ kind: "index-added", table, index });
  const fks = keyedDiff(
    before.foreignKeys,
    after.foreignKeys,
    (fk) => foreignKeyKey(fk, current.schema, !same),
    (fk) => foreignKeyKey(fk, desired.schema, !same),
  );
  for (const foreignKey of fks.removed) entries.push({ kind: "foreign-key-removed", table, foreignKey });
  for (const foreignKey of fks.added) entries.push({ kind: "foreign-key-added", table, foreignKey });
  return entries;
}

/** View text without schema qualifiers, identifier quotes, whitespace and case differences. */
function viewText(definition: string, schema: string): string {
  const quotedName = /"([\p{L}_][\p{L}\p{N}_$]*)"|`([\p{L}_][\p{L}\p{N}_$]*)`|\[([\p{L}_][\p{L}\p{N}_$]*)\]/gu;
  return definition
    .replace(schemaQualifier(schema, "gi"), "")
    .replace(quotedName, (_, a?: string, b?: string, c?: string) => a ?? b ?? c ?? "")
    .replace(/\s+/g, " ")
    .replace(/;\s*$/, "")
    .trim()
    .toLowerCase();
}

/** A schema qualifier in any quoting style; the dot (with spaces) is group 1. */
function schemaQualifier(schema: string, flags: string): RegExp {
  const s = escapeRegExp(schema);
  return new RegExp('(?:"' + s + '"|`' + s + "`|\\[" + s + "\\]|\\b" + s + "\\b)(\\s*\\.)", flags);
}

/**
 * Differences that turn `source` into `target`: `source` is the current
 * state, `target` the desired one (see the file header for entry meanings).
 */
export function diffSchemas(
  source: SchemaSnapshot,
  target: SchemaSnapshot,
): SchemaDiffEntry[] {
  const tables = pairUp(source.tables, target.tables, (t) => t.ref.name);
  const entries: SchemaDiffEntry[] = [
    ...tables.onlyCurrent.map((t) => ({ kind: "table-removed" as const, table: t.ref.name })).sort((a, b) => (a.table < b.table ? -1 : 1)),
    ...tables.onlyDesired.map((t) => ({ kind: "table-added" as const, table: t.ref.name })).sort((a, b) => (a.table < b.table ? -1 : 1)),
  ];
  for (const [before, after] of [...tables.pairs].sort((a, b) => (a[1].ref.name < b[1].ref.name ? -1 : 1)))
    entries.push(...compareTables(source, target, before, after));
  const views = pairUp(source.views, target.views, (v) => v.name);
  for (const view of views.onlyCurrent) entries.push({ kind: "view-removed", view: view.name });
  for (const view of views.onlyDesired) entries.push({ kind: "view-added", view: view.name });
  for (const [before, after] of views.pairs)
    if (viewText(before.definition, source.schema) !== viewText(after.definition, target.schema))
      entries.push({ kind: "view-changed", view: after.name });
  return entries;
}

// ---------------------------------------------------------------------------
// Migration

/** DDL builders used by migrations; injectable for tests. */
export interface MigrationBuilder {
  createTableStatement: typeof createTableStatement;
  designStatements: typeof designStatements;
  tableActionStatements: typeof tableActionStatements;
}

function draft(column: ColumnInfo): ColumnDraft {
  return {
    name: column.name,
    type: column.type,
    nullable: column.nullable,
    defaultValue: column.defaultValue,
    primaryKey: column.primaryKeyOrdinal > 0,
    autoIncrement: column.autoIncrement,
    comment: column.comment,
  };
}

function alterColumn(before: ColumnInfo, after: ColumnInfo): DesignChange {
  return {
    kind: "alter-column",
    column: after.name,
    ...(normalizeType(before.type) !== normalizeType(after.type) ? { type: after.type } : {}),
    ...(before.nullable !== after.nullable ? { nullable: after.nullable } : {}),
    ...(normalizeDefault(before.defaultValue) !== normalizeDefault(after.defaultValue) ? { defaultValue: after.defaultValue } : {}),
    ...((before.comment ?? "") !== (after.comment ?? "") ? { comment: after.comment } : {}),
  };
}

function foreignKeyChange(fk: ForeignKeyInfo, desiredSchema: string, schema: string): DesignChange {
  return {
    kind: "add-foreign-key",
    name: fk.name,
    columns: fk.columns,
    refSchema: !fk.refSchema || fk.refSchema === desiredSchema ? schema : fk.refSchema,
    refTable: fk.refTable,
    refColumns: fk.refColumns,
    ...(fk.onDelete ? { onDelete: fk.onDelete } : {}),
    ...(fk.onUpdate ? { onUpdate: fk.onUpdate } : {}),
  };
}

/** The current table rebuilt from the desired details and the diff entries for it. */
function currentTable(desired: TableDetails, entries: SchemaDiffEntry[], schema: string, withForeignKeys: boolean): TableDetails {
  const added = (kind: string) => entries.filter((e) => e.kind === kind);
  const columnsAdded = new Set(added("column-added").map((e) => (e.kind === "column-added" ? e.column.name : "")));
  const changed = new Map(entries.flatMap((e) => (e.kind === "column-changed" ? [[e.column, e.before] as const] : [])));
  const columns = [
    ...desired.columns.filter((c) => !columnsAdded.has(c.name)).map((c) => changed.get(c.name) ?? c),
    ...entries.flatMap((e) => (e.kind === "column-removed" ? [e.column] : [])),
  ];
  const indexesAdded = new Set(entries.flatMap((e) => (e.kind === "index-added" ? [e.index] : [])));
  const fksAdded = new Set(entries.flatMap((e) => (e.kind === "foreign-key-added" ? [e.foreignKey] : [])));
  const indexes = [...desired.indexes.filter((i) => !indexesAdded.has(i)), ...entries.flatMap((e) => (e.kind === "index-removed" ? [e.index] : []))];
  const primary = indexes.find((i) => i.primary);
  return {
    ...desired,
    ref: { schema, name: desired.ref.name, kind: "table" },
    columns,
    indexes,
    primaryKey: primary ? primary.columns : [],
    foreignKeys: withForeignKeys
      ? [...desired.foreignKeys.filter((fk) => !fksAdded.has(fk)), ...entries.flatMap((e) => (e.kind === "foreign-key-removed" ? [e.foreignKey] : []))]
      : desired.foreignKeys.filter((fk) => !fksAdded.has(fk)),
  };
}

function finishStatement(statement: string): string {
  return statement.trim().replace(/;\s*$/, "") + ";";
}

/** DDL that applies `diff` to the target engine/schema (best effort, reviewed by the user). */
export function migrationSql(
  engine: DatabaseEngine,
  schema: string,
  diff: SchemaDiffEntry[],
  source: SchemaSnapshot,
): string {
  return migrationSqlWith({ createTableStatement, designStatements, tableActionStatements }, engine, schema, diff, source);
}

/** `migrationSql` with explicit DDL builders. */
export function migrationSqlWith(
  build: MigrationBuilder,
  engine: DatabaseEngine,
  schema: string,
  diff: SchemaDiffEntry[],
  source: SchemaSnapshot,
): string {
  const desiredTable = (name: string) => source.tables.find((t) => t.ref.name === name);
  const ref = (name: string, kind: ObjectKind = "table"): ObjectRef => ({ schema, name, kind });
  const tableEntries = new Map<string, SchemaDiffEntry[]>();
  for (const entry of diff) if ("table" in entry) tableEntries.set(entry.table, [...(tableEntries.get(entry.table) ?? []), entry]);
  const out: string[] = ["-- Migration for " + schema + " generated by Voltius. Review before running.", ""];
  const notes: string[] = [];
  const emit = (statements: string[]) => out.push(...statements.map(finishStatement));
  const changedTables = [...tableEntries.entries()].filter(([, entries]) => !entries.some((e) => e.kind === "table-added" || e.kind === "table-removed"));

  // 1. Foreign keys that go away, before the columns and tables they use.
  for (const [name, entries] of changedTables) {
    const drops = entries.flatMap((e) => (e.kind === "foreign-key-removed" ? [{ kind: "drop-foreign-key" as const, name: e.foreignKey.name }] : []));
    const desired = desiredTable(name);
    if (drops.length && desired) emit(build.designStatements(engine, ref(name), drops, currentTable(desired, entries, schema, true)));
  }
  // 2. Views that are removed or replaced.
  for (const entry of diff)
    if (entry.kind === "view-removed" || entry.kind === "view-changed") emit(build.tableActionStatements(engine, ref(entry.view, "view"), { kind: "drop" }));
  // 3. Tables that go away.
  for (const entry of diff) if (entry.kind === "table-removed") emit(build.tableActionStatements(engine, ref(entry.table), { kind: "drop" }));
  // 4. New tables without foreign keys (added in step 6, once every table exists).
  for (const entry of diff) {
    if (entry.kind !== "table-added") continue;
    const desired = desiredTable(entry.table);
    if (!desired) {
      notes.push("-- " + entry.table + ": not in the source snapshot, create it manually");
      continue;
    }
    const changes: DesignChange[] = [
      ...desired.columns.map((column) => ({ kind: "add-column" as const, column: draft(column) })),
      ...desired.indexes.filter((i) => !i.primary).map((i) => ({ kind: "add-index" as const, name: i.name, columns: i.columns, unique: i.unique })),
      ...(desired.comment ? [{ kind: "table-comment" as const, comment: desired.comment }] : []),
    ];
    emit(build.createTableStatement(engine, schema, entry.table, changes));
  }
  // 5. Column and index changes per table.
  for (const [name, entries] of changedTables) {
    const desired = desiredTable(name);
    if (!desired) continue;
    const changes: DesignChange[] = [];
    for (const e of entries) if (e.kind === "index-removed" && !e.index.primary) changes.push({ kind: "drop-index", name: e.index.name });
    for (const e of entries) if (e.kind === "column-removed") changes.push({ kind: "drop-column", column: e.column.name });
    for (const e of entries) if (e.kind === "column-added") changes.push({ kind: "add-column", column: draft(e.column) });
    for (const e of entries) {
      if (e.kind !== "column-changed") continue;
      const change = alterColumn(e.before, e.after);
      if (Object.keys(change).length > 2) changes.push(change);
      if (e.before.autoIncrement !== e.after.autoIncrement) notes.push("-- " + name + "." + e.column + ": auto increment differs, adjust it manually");
    }
    for (const e of entries) {
      if (e.kind !== "index-added") continue;
      changes.push(
        e.index.primary
          ? { kind: "set-primary-key", columns: e.index.columns, constraintName: e.index.name || undefined }
          : { kind: "add-index", name: e.index.name, columns: e.index.columns, unique: e.index.unique },
      );
    }
    if (entries.some((e) => e.kind === "index-removed" && e.index.primary) && !entries.some((e) => e.kind === "index-added" && e.index.primary))
      notes.push("-- " + name + ": the primary key was removed in the source, drop it manually");
    if (changes.length) emit(build.designStatements(engine, ref(name), changes, currentTable(desired, entries, schema, false)));
  }
  // 6. Foreign keys, now that every table and column exists.
  for (const desired of source.tables) {
    const entries = tableEntries.get(desired.ref.name) ?? [];
    const isNew = entries.some((e) => e.kind === "table-added");
    const fks = isNew ? desired.foreignKeys : entries.flatMap((e) => (e.kind === "foreign-key-added" ? [e.foreignKey] : []));
    if (!fks.length) continue;
    const current = isNew ? { ...desired, ref: ref(desired.ref.name), foreignKeys: [] } : { ...desired, ref: ref(desired.ref.name), foreignKeys: desired.foreignKeys.filter((fk) => !fks.includes(fk)) };
    emit(build.designStatements(engine, ref(desired.ref.name), fks.map((fk) => foreignKeyChange(fk, source.schema, schema)), current));
  }
  // 7. New and replaced views from the desired definitions.
  for (const entry of diff) {
    if (entry.kind !== "view-added" && entry.kind !== "view-changed") continue;
    const view = source.views.find((v) => v.name === entry.view);
    if (!view) continue;
    const text = finishStatement(retarget(engine, view.definition, source.schema, schema));
    out.push(engine === "sqlserver" ? "GO\n" + text.replace(/;$/, "") + "\nGO" : text);
  }
  const body = out.length > 2 || notes.length ? [...out, ...(notes.length ? ["", ...notes] : [])] : [...out, "-- No differences."];
  return body.join("\n") + "\n";
}

/** Replaces qualifiers of the desired schema with the target schema. */
function retarget(engine: DatabaseEngine, definition: string, from: string, to: string): string {
  if (from === to) return definition;
  const quoted = identifier(engine, to);
  return definition.replace(schemaQualifier(from, "g"), (_, dot: string) => quoted + dot);
}

// ---------------------------------------------------------------------------
// Data comparison

/** Canonical numeric text, or null when the value is not a number. */
function numericText(value: Cell): string | null {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return Number.isInteger(value) ? BigInt(value).toString() : String(value);
  }
  if (typeof value === "string" && /^[+-]?\d+(?:\.\d+)?$/.test(value.trim())) {
    const [whole, fraction = ""] = value.trim().replace(/^\+/, "").split(".");
    const negative = whole.startsWith("-");
    const digits = whole.replace("-", "").replace(/^0+(?=\d)/, "");
    const decimals = fraction.replace(/0+$/, "");
    const text = digits + (decimals ? "." + decimals : "");
    return negative && text !== "0" ? "-" + text : text;
  }
  return null;
}

function sameValue(a: Cell | undefined, b: Cell | undefined): boolean {
  const x = a ?? null;
  const y = b ?? null;
  if (x === null || y === null) return x === y;
  if (x instanceof Uint8Array || y instanceof Uint8Array)
    return x instanceof Uint8Array && y instanceof Uint8Array && x.length === y.length && x.every((v, i) => v === y[i]);
  if (typeof x === "string" && typeof y === "string") return x === y;
  const nx = numericText(x);
  const ny = numericText(y);
  if (nx !== null && ny !== null) return nx === ny;
  return Object.is(x, y);
}

/** Key text that tells NULL, numbers, text and bytes apart (1 = 1.0 = true). */
function keyText(value: Cell | undefined): string {
  const v = value ?? null;
  if (v === null) return "null";
  if (v instanceof Uint8Array) return '{"hex":"' + hex(v) + '"}';
  if (typeof v === "string") return JSON.stringify(v);
  return numericText(v) ?? '{"number":"' + String(v) + '"}';
}

/**
 * Row differences keyed by the given key column indexes. `source` holds the
 * current rows, `target` the desired ones: "added" rows exist only in
 * `target`, "removed" only in `source`; "changed" has before = source and
 * after = target. Without key columns the whole row is the key.
 */
export function diffRows(
  keyColumns: number[],
  source: Cell[][],
  target: Cell[][],
): RowDiff[] {
  const width = [...source, ...target].reduce((max, row) => Math.max(max, row.length), 0);
  const keys = keyColumns.length ? keyColumns : Array.from({ length: width }, (_, i) => i);
  const keyOf = (row: Cell[]) => "[" + keys.map((i) => keyText(row[i])).join(",") + "]";
  const current = new Map<string, Cell[][]>();
  for (const row of source) {
    const key = keyOf(row);
    current.set(key, [...(current.get(key) ?? []), row]);
  }
  const diffs: RowDiff[] = [];
  for (const row of target) {
    const key = keyOf(row);
    const match = current.get(key)?.shift();
    if (!match) {
      diffs.push({ kind: "added", key, row });
      continue;
    }
    const columns = Array.from({ length: Math.max(row.length, match.length) }, (_, i) => i).filter((i) => !sameValue(match[i], row[i]));
    if (columns.length) diffs.push({ kind: "changed", key, before: match, after: row, columns });
  }
  for (const row of source) {
    const key = keyOf(row);
    const left = current.get(key);
    if (left && left[0] === row) {
      left.shift();
      diffs.push({ kind: "removed", key, row });
    }
  }
  return diffs;
}
