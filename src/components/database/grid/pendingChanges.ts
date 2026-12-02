// Pending (unsaved) grid changes. Pure and immutable: every operation returns a
// new PendingChanges and leaves untouched rows' maps shared, so memoized grid
// rows only re-render when their own changes do.
//
// Row addressing uses display rows: indexes below `rows.length` are loaded rows,
// the following ones are the inserted rows in insertion order.
import { equalCell, type Cell, type GridEdit } from "@/lib/database/gridEdits";
import type { GridColumn } from "./types";

/** Marks a cell that takes the column default: omitted on INSERT, `= DEFAULT` on UPDATE. */
export const DEFAULT_VALUE: unique symbol = Symbol("DEFAULT");
export type DefaultValue = typeof DEFAULT_VALUE;
export type PendingValue = Cell | DefaultValue;

type Rows = readonly (readonly Cell[])[];
type CellMap = ReadonlyMap<number, PendingValue>;

export interface InsertedRow {
  /** Stable React key, unique within one change history. */
  id: number;
  /** Column index → value. Columns without an entry take the database default. */
  values: CellMap;
}

export interface PendingChanges {
  /** Edited cells of loaded rows: row index → column index → new value. */
  readonly updates: ReadonlyMap<number, CellMap>;
  /** New rows, displayed after the loaded rows. */
  readonly inserted: readonly InsertedRow[];
  /** Loaded row indexes marked for deletion. */
  readonly deleted: ReadonlySet<number>;
  readonly nextId: number;
}

export type RowStatus = "clean" | "updated" | "inserted" | "deleted";

export interface CellChange {
  row: number;
  column: number;
  value: PendingValue;
}

const EMPTY: PendingChanges = {
  updates: new Map(),
  inserted: [],
  deleted: new Set(),
  nextId: 1,
};

export function emptyChanges(): PendingChanges {
  return EMPTY;
}

/** Clears all pending changes after the rows were reloaded (indexes no longer match). */
export function rebaseAfterReload(changes?: PendingChanges): PendingChanges {
  void changes;
  return EMPTY;
}

export function isDefaultValue(value: PendingValue | undefined): value is DefaultValue {
  return value === DEFAULT_VALUE;
}

export function displayRowCount(changes: PendingChanges, rows: Rows): number {
  return rows.length + changes.inserted.length;
}

export function insertedAt(changes: PendingChanges, rows: Rows, row: number): InsertedRow | undefined {
  return row >= rows.length ? changes.inserted[row - rows.length] : undefined;
}

/** Current value of a cell including pending edits. */
export function valueAt(changes: PendingChanges, rows: Rows, row: number, column: number): PendingValue {
  const inserted = insertedAt(changes, rows, row);
  if (inserted) return inserted.values.has(column) ? inserted.values.get(column)! : DEFAULT_VALUE;
  const edited = changes.updates.get(row);
  if (edited?.has(column)) return edited.get(column)!;
  return rows[row]?.[column] ?? null;
}

export function rowStatus(changes: PendingChanges, rows: Rows, row: number): RowStatus {
  if (row >= rows.length) return "inserted";
  if (changes.deleted.has(row)) return "deleted";
  return changes.updates.has(row) ? "updated" : "clean";
}

/** True when the cell differs from the loaded value (or belongs to an inserted row and was set). */
export function isCellChanged(changes: PendingChanges, rows: Rows, row: number, column: number): boolean {
  const inserted = insertedAt(changes, rows, row);
  if (inserted) return inserted.values.has(column);
  return changes.updates.get(row)?.has(column) ?? false;
}

function sameValue(a: PendingValue, b: Cell): boolean {
  return a !== DEFAULT_VALUE && equalCell(a, b);
}

function samePending(a: PendingValue | undefined, b: PendingValue | undefined): boolean {
  if (a === undefined || b === undefined || a === DEFAULT_VALUE || b === DEFAULT_VALUE) return a === b;
  return equalCell(a, b);
}

function withEntry(map: CellMap | undefined, column: number, value: PendingValue | undefined): Map<number, PendingValue> {
  const next = new Map(map);
  if (value === undefined) next.delete(column);
  else next.set(column, value);
  return next;
}

/**
 * Applies many cell changes at once (paste, fill). Values equal to the loaded
 * value revert the cell. Returns `changes` itself when nothing changes, so
 * no-op commits do not create undo steps.
 */
export function setCells(changes: PendingChanges, rows: Rows, entries: readonly CellChange[]): PendingChanges {
  const updates = new Map(changes.updates);
  const inserted = [...changes.inserted];
  let changed = false;
  for (const { row, column, value } of entries) {
    if (row >= rows.length) {
      const index = row - rows.length;
      const target = inserted[index];
      // An inserted row's DEFAULT is simply the absence of a value.
      const next = value === DEFAULT_VALUE ? undefined : value;
      if (!target || samePending(target.values.get(column), next)) continue;
      inserted[index] = { ...target, values: withEntry(target.values, column, next) };
      changed = true;
      continue;
    }
    const original = rows[row]?.[column];
    if (original === undefined) continue;
    const current = updates.get(row);
    const next = sameValue(value, original) ? undefined : value;
    if (samePending(current?.get(column), next)) continue;
    const entry = withEntry(current, column, next);
    if (entry.size) updates.set(row, entry);
    else updates.delete(row);
    changed = true;
  }
  return changed ? { ...changes, updates, inserted } : changes;
}

export function setCell(
  changes: PendingChanges,
  rows: Rows,
  row: number,
  column: number,
  value: PendingValue,
): PendingChanges {
  return setCells(changes, rows, [{ row, column, value }]);
}

/** Restores the loaded value; for inserted rows the cell returns to DEFAULT. */
export function revertCell(changes: PendingChanges, rows: Rows, row: number, column: number): PendingChanges {
  const inserted = insertedAt(changes, rows, row);
  if (inserted) {
    if (!inserted.values.has(column)) return changes;
    const next = [...changes.inserted];
    next[row - rows.length] = { ...inserted, values: withEntry(inserted.values, column, undefined) };
    return { ...changes, inserted: next };
  }
  const edited = changes.updates.get(row);
  if (!edited?.has(column)) return changes;
  const updates = new Map(changes.updates);
  const remaining = withEntry(edited, column, undefined);
  if (remaining.size) updates.set(row, remaining);
  else updates.delete(row);
  return { ...changes, updates };
}

/** Drops every pending change of the given rows; inserted rows are removed. */
export function revertRows(changes: PendingChanges, rows: Rows, targets: readonly number[]): PendingChanges {
  const loaded = targets.filter((row) => row < rows.length);
  const dropped = new Set(targets.filter((row) => row >= rows.length).map((row) => row - rows.length));
  if (!loaded.some((row) => changes.updates.has(row) || changes.deleted.has(row)) && !dropped.size) return changes;
  const updates = new Map(changes.updates);
  const deleted = new Set(changes.deleted);
  for (const row of loaded) {
    updates.delete(row);
    deleted.delete(row);
  }
  return { ...changes, updates, deleted, inserted: changes.inserted.filter((_, i) => !dropped.has(i)) };
}

/** Appends a new row. Missing columns take the database default. */
export function insertRow(changes: PendingChanges, values?: ReadonlyMap<number, PendingValue>): PendingChanges {
  return insertRows(changes, [values ?? new Map()]);
}

export function insertRows(changes: PendingChanges, rowsValues: readonly ReadonlyMap<number, PendingValue>[]): PendingChanges {
  if (!rowsValues.length) return changes;
  const added = rowsValues.map((values, i) => ({ id: changes.nextId + i, values: new Map(values) }));
  return { ...changes, inserted: [...changes.inserted, ...added], nextId: changes.nextId + added.length };
}

/**
 * Copies rows (including their pending edits) into new inserted rows. Primary
 * key and read-only columns are left to their defaults so serial/identity keys
 * keep working and natural keys are visibly empty.
 */
export function duplicateRows(
  changes: PendingChanges,
  rows: Rows,
  targets: readonly number[],
  columns: readonly GridColumn[],
): PendingChanges {
  const copied = targets.map((row) => {
    const values = new Map<number, PendingValue>();
    columns.forEach((column, index) => {
      if (!column.writable || (column.primaryKeyOrdinal ?? 0) > 0) return;
      const value = valueAt(changes, rows, row, index);
      if (value !== DEFAULT_VALUE) values.set(index, value);
    });
    return values;
  });
  return insertRows(changes, copied);
}

export function duplicateRow(
  changes: PendingChanges,
  rows: Rows,
  row: number,
  columns: readonly GridColumn[],
): PendingChanges {
  return duplicateRows(changes, rows, [row], columns);
}

/**
 * Marks loaded rows for deletion, or unmarks them when all of them already are.
 * Inserted rows among the targets are removed outright.
 */
export function toggleDelete(changes: PendingChanges, rows: Rows, targets: readonly number[]): PendingChanges {
  const loaded = [...new Set(targets.filter((row) => row >= 0 && row < rows.length))];
  const dropped = new Set(targets.filter((row) => row >= rows.length).map((row) => row - rows.length));
  if (!loaded.length && !dropped.size) return changes;
  const restore = loaded.length > 0 && loaded.every((row) => changes.deleted.has(row));
  const deleted = new Set(changes.deleted);
  for (const row of loaded) {
    if (restore) deleted.delete(row);
    else deleted.add(row);
  }
  const inserted = dropped.size ? changes.inserted.filter((_, i) => !dropped.has(i)) : changes.inserted;
  return { ...changes, deleted, inserted };
}

/** Number of rows with pending work (updated, inserted or deleted). */
export function changeCount(changes: PendingChanges): number {
  let updated = 0;
  for (const row of changes.updates.keys()) if (!changes.deleted.has(row)) updated++;
  return updated + changes.inserted.length + changes.deleted.size;
}

export function hasChanges(changes: PendingChanges): boolean {
  return changes.updates.size > 0 || changes.inserted.length > 0 || changes.deleted.size > 0;
}

function splitDefaults(values: CellMap): { values: Map<number, Cell>; defaults: Set<number> } {
  const plain = new Map<number, Cell>();
  const defaults = new Set<number>();
  for (const [column, value] of values) {
    if (value === DEFAULT_VALUE) defaults.add(column);
    else plain.set(column, value);
  }
  return { values: plain, defaults };
}

/**
 * Converts pending changes into edits for `saveGridEdits`: deletions first (so
 * a re-inserted key does not collide), then updates of rows that are not
 * deleted, then inserts. DEFAULT cells are omitted from inserts.
 */
export function toGridEdits(changes: PendingChanges, rows: Rows): GridEdit[] {
  const edits: GridEdit[] = [];
  for (const row of [...changes.deleted].sort((a, b) => a - b)) {
    if (rows[row]) edits.push({ kind: "delete", original: rows[row] });
  }
  for (const row of [...changes.updates.keys()].sort((a, b) => a - b)) {
    if (changes.deleted.has(row) || !rows[row]) continue;
    const { values, defaults } = splitDefaults(changes.updates.get(row)!);
    edits.push(
      defaults.size
        ? { kind: "update", original: rows[row], values, defaults }
        : { kind: "update", original: rows[row], values },
    );
  }
  for (const row of changes.inserted) {
    edits.push({ kind: "insert", values: splitDefaults(row.values).values });
  }
  return edits;
}
