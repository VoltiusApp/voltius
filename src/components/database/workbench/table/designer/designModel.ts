// Pure model of the visual table designer. The draft is edited immutably by the
// designer UI; `diffDesign` turns original TableDetails + draft into the
// ordered DesignChange[] that metadata.designStatements renders as DDL, and
// `createChanges` does the same for a brand-new table.
//
// Indexes and foreign keys reference draft columns by their stable `key`, so
// renaming a column in the draft does not orphan them.
import type {
  ColumnDraft,
  DesignChange,
  ForeignKeyInfo,
  IndexInfo,
  TableDetails,
} from "@/lib/database/types";

interface DraftItem {
  key: string;
  /** Name of the object in the database; null for objects added in the draft. */
  original: string | null;
  /** Existing objects are struck through instead of removed, so they can be restored. */
  dropped: boolean;
}

export interface DraftColumn extends ColumnDraft, DraftItem {}

export interface DraftIndex extends DraftItem {
  name: string;
  /** Column keys in index order. */
  columns: string[];
  unique: boolean;
}

export interface DraftForeignKey extends DraftItem {
  name: string;
  /** Column keys of the owning table. */
  columns: string[];
  refSchema: string;
  refTable: string;
  refColumns: string[];
  onDelete: string;
  onUpdate: string;
}

export interface DesignDraft {
  name: string;
  comment: string;
  columns: DraftColumn[];
  indexes: DraftIndex[];
  foreignKeys: DraftForeignKey[];
}

let keySeq = 0;
export function newKey(prefix: string): string {
  keySeq += 1;
  return prefix + "-new-" + keySeq;
}

const columnKey = (name: string) => "col:" + name;

// ---------------------------------------------------------------------------
// Building drafts

export function draftFromDetails(details: TableDetails): DesignDraft {
  const columns: DraftColumn[] = details.columns.map((c) => ({
    key: columnKey(c.name),
    original: c.name,
    dropped: false,
    name: c.name,
    type: c.type,
    nullable: c.nullable,
    defaultValue: c.defaultValue,
    primaryKey: c.primaryKeyOrdinal > 0,
    autoIncrement: c.autoIncrement,
    comment: c.comment,
  }));
  return {
    name: details.ref.name,
    comment: details.comment ?? "",
    columns,
    indexes: details.indexes.filter((i) => !i.primary).map(draftIndex),
    foreignKeys: details.foreignKeys.map(draftForeignKey),
  };
}

function draftIndex(index: IndexInfo): DraftIndex {
  return {
    key: "idx:" + index.name,
    original: index.name,
    dropped: false,
    name: index.name,
    columns: index.columns.map(columnKey),
    unique: index.unique,
  };
}

function draftForeignKey(fk: ForeignKeyInfo): DraftForeignKey {
  return {
    key: "fk:" + fk.name,
    original: fk.name,
    dropped: false,
    name: fk.name,
    columns: fk.columns.map(columnKey),
    refSchema: fk.refSchema,
    refTable: fk.refTable,
    refColumns: [...fk.refColumns],
    onDelete: fk.onDelete ?? "",
    onUpdate: fk.onUpdate ?? "",
  };
}

export function blankColumn(type: string, name = ""): DraftColumn {
  return {
    key: newKey("col"),
    original: null,
    dropped: false,
    name,
    type,
    nullable: true,
    defaultValue: null,
    primaryKey: false,
    autoIncrement: false,
    comment: null,
  };
}

/** New-table draft with an auto-increment primary key column to start from. */
export function newTableDraft(idType: string): DesignDraft {
  return {
    name: "",
    comment: "",
    columns: [{ ...blankColumn(idType, "id"), nullable: false, primaryKey: true, autoIncrement: true }],
    indexes: [],
    foreignKeys: [],
  };
}

// ---------------------------------------------------------------------------
// Diffing

const text = (value: string | null | undefined): string | null => {
  const trimmed = (value ?? "").trim();
  return trimmed === "" ? null : trimmed;
};
const sameType = (a: string, b: string) =>
  a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();
const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);
const sameRule = (a: string | undefined, b: string | undefined) =>
  (text(a) ?? "").toUpperCase() === (text(b) ?? "").toUpperCase();

export function liveColumns(draft: DesignDraft): DraftColumn[] {
  return draft.columns.filter((c) => !c.dropped);
}

export function nameOf(draft: DesignDraft): (key: string) => string {
  const names = new Map(draft.columns.map((c) => [c.key, c.name.trim()]));
  return (key) => names.get(key) ?? key;
}

function columnDraft(column: DraftColumn, primaryKey: boolean): ColumnDraft {
  return {
    name: column.name.trim(),
    type: column.type.trim(),
    nullable: column.nullable,
    defaultValue: text(column.defaultValue),
    primaryKey,
    autoIncrement: column.autoIncrement,
    comment: text(column.comment),
  };
}

export function alterColumn(original: TableDetails["columns"][number], column: DraftColumn): DesignChange | null {
  const change: Extract<DesignChange, { kind: "alter-column" }> = { kind: "alter-column", column: column.name.trim() };
  if (!sameType(original.type, column.type)) change.type = column.type.trim();
  if (original.nullable !== column.nullable) change.nullable = column.nullable;
  if (text(original.defaultValue) !== text(column.defaultValue)) change.defaultValue = text(column.defaultValue);
  if (text(original.comment) !== text(column.comment)) change.comment = text(column.comment);
  return Object.keys(change).length > 2 ? change : null;
}

/** Primary key column keys: surviving original members keep their order, new members follow in column order. */
function primaryKeyKeys(draft: DesignDraft, originalKeys: string[]): string[] {
  const flagged = new Set(liveColumns(draft).filter((c) => c.primaryKey).map((c) => c.key));
  const kept = originalKeys.filter((k) => flagged.has(k));
  const added = liveColumns(draft)
    .filter((c) => c.primaryKey && !kept.includes(c.key))
    .map((c) => c.key);
  return [...kept, ...added];
}

export function indexChanged(original: IndexInfo, index: DraftIndex): boolean {
  return (
    index.dropped ||
    index.name.trim() !== original.name ||
    index.unique !== original.unique ||
    !sameList(index.columns, original.columns.map(columnKey))
  );
}

export function foreignKeyChanged(original: ForeignKeyInfo, fk: DraftForeignKey): boolean {
  return (
    fk.dropped ||
    fk.name.trim() !== original.name ||
    !sameList(fk.columns, original.columns.map(columnKey)) ||
    fk.refSchema !== original.refSchema ||
    fk.refTable !== original.refTable ||
    !sameList(fk.refColumns, original.refColumns) ||
    !sameRule(fk.onDelete, original.onDelete) ||
    !sameRule(fk.onUpdate, original.onUpdate)
  );
}

function addIndexChange(index: DraftIndex, name: (key: string) => string): DesignChange {
  return { kind: "add-index", name: index.name.trim(), columns: index.columns.map(name), unique: index.unique };
}

function addForeignKeyChange(fk: DraftForeignKey, name: (key: string) => string): DesignChange {
  return {
    kind: "add-foreign-key",
    name: fk.name.trim(),
    columns: fk.columns.map(name),
    refSchema: fk.refSchema,
    refTable: fk.refTable,
    refColumns: [...fk.refColumns],
    ...(text(fk.onDelete) ? { onDelete: text(fk.onDelete) as string } : {}),
    ...(text(fk.onUpdate) ? { onUpdate: text(fk.onUpdate) as string } : {}),
  };
}

function constraintChanges(original: TableDetails, draft: DesignDraft) {
  const name = nameOf(draft);
  const indexes = new Map(original.indexes.map((i) => [i.name, i]));
  const fks = new Map(original.foreignKeys.map((f) => [f.name, f]));
  const changedIndexes = draft.indexes.filter((i) => {
    const before = i.original === null ? undefined : indexes.get(i.original);
    return !before || indexChanged(before, i);
  });
  const changedFks = draft.foreignKeys.filter((f) => {
    const before = f.original === null ? undefined : fks.get(f.original);
    return !before || foreignKeyChanged(before, f);
  });
  return {
    dropFks: changedFks.flatMap((f): DesignChange[] =>
      f.original === null ? [] : [{ kind: "drop-foreign-key", name: f.original }]),
    dropIndexes: changedIndexes.flatMap((i): DesignChange[] =>
      i.original === null ? [] : [{ kind: "drop-index", name: i.original }]),
    addIndexes: changedIndexes.filter((i) => !i.dropped).map((i) => addIndexChange(i, name)),
    addFks: changedFks.filter((f) => !f.dropped).map((f) => addForeignKeyChange(f, name)),
  };
}

function columnChanges(original: TableDetails, draft: DesignDraft) {
  const before = new Map(original.columns.map((c) => [c.name, c]));
  const existing = draft.columns.filter((c) => c.original !== null && before.has(c.original));
  const renames: DesignChange[] = existing
    .filter((c) => !c.dropped && c.name.trim() !== c.original)
    .map((c) => ({ kind: "rename-column", column: c.original as string, to: c.name.trim() }));
  const drops: DesignChange[] = existing
    .filter((c) => c.dropped)
    .map((c) => ({ kind: "drop-column", column: c.original as string }));
  const adds: DesignChange[] = draft.columns
    .filter((c) => c.original === null && !c.dropped)
    .map((c) => ({ kind: "add-column", column: columnDraft(c, false) }));
  const alters = existing
    .filter((c) => !c.dropped)
    .flatMap((c) => alterColumn(before.get(c.original as string)!, c) ?? []);
  return { renames, drops, adds, alters };
}

/**
 * Primary key changes. When a key column is dropped the key goes away first
 * (`before`, ahead of the column drop: SQL Server refuses to drop a key column
 * and PostgreSQL would drop the constraint implicitly), and the new key, if
 * any, is created after the columns are in place (`after`).
 */
function primaryKeyChanges(original: TableDetails, draft: DesignDraft): { before: DesignChange[]; after: DesignChange[] } {
  const originalKeys = original.primaryKey.map(columnKey);
  const next = primaryKeyKeys(draft, originalKeys);
  if (sameList(next, originalKeys)) return { before: [], after: [] };
  const name = nameOf(draft);
  const constraintName =
    original.constraints.find((c) => c.type === "primary")?.name ??
    original.indexes.find((i) => i.primary)?.name;
  const named = constraintName ? { constraintName } : {};
  const set: DesignChange = { kind: "set-primary-key", columns: next.map(name), ...named };
  const dropped = new Set(draft.columns.filter((c) => c.dropped).map((c) => c.key));
  if (!originalKeys.some((k) => dropped.has(k))) return { before: [], after: [set] };
  return {
    before: [{ kind: "set-primary-key", columns: [], ...named }],
    after: next.length ? [set] : [],
  };
}

/**
 * Changes that turn `original` into `draft`, ordered so every statement is
 * valid when run in sequence: constraints that go away first, then column
 * drops (before renames, so a rename may reuse a dropped name), renames, adds,
 * alters, the primary key, new constraints, the comment and finally the table
 * rename (so earlier statements use the old name).
 */
export function diffDesign(original: TableDetails, draft: DesignDraft): DesignChange[] {
  const constraints = constraintChanges(original, draft);
  const columns = columnChanges(original, draft);
  const primaryKey = primaryKeyChanges(original, draft);
  const comment = text(draft.comment);
  const newName = draft.name.trim();
  return [
    ...constraints.dropFks,
    ...constraints.dropIndexes,
    ...primaryKey.before,
    ...columns.drops,
    ...columns.renames,
    ...columns.adds,
    ...columns.alters,
    ...primaryKey.after,
    ...constraints.addIndexes,
    ...constraints.addFks,
    ...(comment !== text(original.comment) ? [{ kind: "table-comment", comment } as DesignChange] : []),
    ...(newName && newName !== original.ref.name ? [{ kind: "rename-table", to: newName } as DesignChange] : []),
  ];
}

/** Changes describing a brand-new table for metadata.createTableStatement. */
export function createChanges(draft: DesignDraft): DesignChange[] {
  const name = nameOf(draft);
  const comment = text(draft.comment);
  return [
    ...liveColumns(draft).map((c): DesignChange => ({ kind: "add-column", column: columnDraft(c, c.primaryKey) })),
    ...draft.indexes.filter((i) => !i.dropped).map((i) => addIndexChange(i, name)),
    ...draft.foreignKeys.filter((f) => !f.dropped).map((f) => addForeignKeyChange(f, name)),
    ...(comment ? [{ kind: "table-comment", comment } as DesignChange] : []),
  ];
}
