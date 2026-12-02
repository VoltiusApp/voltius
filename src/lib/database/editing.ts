import type {
  DbColumn, DbColumnNode, DbEditSource, DbEditTarget, DbRowChange, DbRowValues, DbSchemaTree, DbValue, DbValueKind,
} from "@/services/database";
import type { DatabaseEngine } from "@/types";
import { cellText, typeFamily } from "./values";

/** `r<index>` for a row of the result, `n<id>` for a staged new row. */
export type RowKey = string;
export const resultRowKey = (index: number): RowKey => `r${index}`;
const addedRowKey = (id: number): RowKey => `n${id}`;

function parseKey(key: RowKey): { added: boolean; n: number } {
  return { added: key.startsWith("n"), n: Number(key.slice(1)) };
}

/** Column index to its staged value, `null` for NULL. */
export type CellEdits = Readonly<Record<number, string | null>>;

export interface StagedSnapshot {
  cells: Readonly<Record<number, CellEdits>>;
  added: readonly { id: number; values: CellEdits }[];
  deleted: readonly number[];
  nextId: number;
}

export interface StagedEdits {
  current: StagedSnapshot;
  past: readonly StagedSnapshot[];
}

export const NO_EDITS: StagedEdits = { current: { cells: {}, added: [], deleted: [], nextId: 1 }, past: [] };

export type EditAction =
  | { type: "set"; row: RowKey; cells: CellEdits; original?: readonly DbValue[] }
  | { type: "add" }
  | { type: "toggleDelete"; rows: readonly RowKey[] }
  | { type: "undo" }
  | { type: "discard" };

export const valueText = (v: DbValue): string | null => (v.t === "null" ? null : cellText(v));

const sameValue = (original: DbValue | undefined, value: string | null) =>
  original !== undefined && valueText(original) === value;

const sameEdits = (a: CellEdits, b: CellEdits) => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && b[+k] === a[+k]);
};

function setCells(s: StagedSnapshot, row: RowKey, cells: CellEdits, original?: readonly DbValue[]): StagedSnapshot {
  const { added, n } = parseKey(row);
  if (added) {
    const target = s.added.find((r) => r.id === n);
    if (!target || sameEdits({ ...target.values, ...cells }, target.values)) return s;
    return { ...s, added: s.added.map((r) => (r.id === n ? { ...r, values: { ...r.values, ...cells } } : r)) };
  }
  const before = s.cells[n] ?? {};
  const merged: Record<number, string | null> = { ...before, ...cells };
  for (const col of Object.keys(cells).map(Number)) {
    if (sameValue(original?.[col], merged[col])) delete merged[col];
  }
  if (sameEdits(merged, before)) return s;
  const { [n]: _, ...rest } = s.cells;
  return { ...s, cells: Object.keys(merged).length ? { ...rest, [n]: merged } : rest };
}

function toggleDelete(s: StagedSnapshot, rows: readonly RowKey[]): StagedSnapshot {
  const keys = rows.map(parseKey);
  const existing = keys.filter((k) => !k.added).map((k) => k.n);
  const dropped = new Set(keys.filter((k) => k.added).map((k) => k.n));
  const restore = existing.length > 0 && dropped.size === 0 && existing.every((i) => s.deleted.includes(i));
  const deleted = restore ? s.deleted.filter((i) => !existing.includes(i)) : [...new Set([...s.deleted, ...existing])];
  const added = s.added.filter((r) => !dropped.has(r.id));
  if (deleted.length === s.deleted.length && added.length === s.added.length) return s;
  return { ...s, deleted, added };
}

export function reduceEdits(state: StagedEdits, action: EditAction): StagedEdits {
  if (action.type === "discard") return NO_EDITS;
  if (action.type === "undo") {
    const last = state.past[state.past.length - 1];
    return last ? { current: last, past: state.past.slice(0, -1) } : state;
  }
  const s = state.current;
  const next = action.type === "add"
    ? { ...s, added: [...s.added, { id: s.nextId, values: {} }], nextId: s.nextId + 1 }
    : action.type === "set" ? setCells(s, action.row, action.cells, action.original) : toggleDelete(s, action.rows);
  return next === s ? state : { current: next, past: [...state.past, s] };
}

const editedRows = (s: StagedSnapshot) => Object.keys(s.cells).map(Number).filter((i) => !s.deleted.includes(i));

export function changeCount(s: StagedSnapshot): number {
  return s.deleted.length + editedRows(s).length + s.added.length;
}

export const lastAddedKey = (s: StagedSnapshot): RowKey | null => {
  const last = s.added[s.added.length - 1];
  return last ? addedRowKey(last.id) : null;
};

export type RowState = "clean" | "edited" | "added" | "deleted";

export interface GridRow {
  key: RowKey;
  /** The result row's values, staged ones replacing them. */
  cells: readonly DbValue[];
  /** The values as loaded; empty for a new row. */
  original: readonly DbValue[];
  state: RowState;
  edited: ReadonlySet<number>;
  /** A new row's columns left to their default. */
  unset: ReadonlySet<number>;
}

const NONE: ReadonlySet<number> = new Set();
const NULL_VALUE: DbValue = { t: "null" };
const staged = (v: string | null): DbValue => (v === null ? NULL_VALUE : { t: "text", v });

export function gridRows(rows: readonly DbValue[][], indices: readonly number[], s: StagedSnapshot, width: number): GridRow[] {
  const deleted = new Set(s.deleted);
  const shown: GridRow[] = indices.map((i) => {
    const row = rows[i];
    const edits = s.cells[i];
    const base = { key: resultRowKey(i), original: row, unset: NONE };
    if (!edits) return { ...base, cells: row, state: deleted.has(i) ? "deleted" : "clean", edited: NONE };
    const edited = new Set(Object.keys(edits).map(Number));
    const cells = row.map((v, c) => (edited.has(c) ? staged(edits[c]) : v));
    return { ...base, cells, state: deleted.has(i) ? "deleted" : "edited", edited };
  });
  const added: GridRow[] = s.added.map((r) => {
    const set = new Set(Object.keys(r.values).map(Number));
    const cells = Array.from({ length: width }, (_, c) => (set.has(c) ? staged(r.values[c]) : NULL_VALUE));
    const unset = new Set(Array.from({ length: width }, (_, c) => c).filter((c) => !set.has(c)));
    return { key: addedRowKey(r.id), cells, original: [], state: "added", edited: set, unset };
  });
  return shown.concat(added);
}

export type EditBlock = "readOnly" | "noTable" | "noSchema" | "noKey" | "keyType" | "duplicateColumns";

export interface EditPlan {
  target: DbEditTarget;
  /** The table column each result column shows, or null for one it can't write. */
  columns: readonly (DbColumnNode | null)[];
  /** Result column index of each primary key column, in key order. */
  key: readonly number[];
}

function byName<T extends { name: string }>(items: readonly T[], name: string): T | undefined {
  const exact = items.find((i) => i.name === name);
  if (exact) return exact;
  const folded = items.filter((i) => i.name.toLowerCase() === name.toLowerCase());
  return folded.length === 1 ? folded[0] : undefined;
}

function readable(engine: DatabaseEngine, node: DbColumnNode | undefined, column: DbColumn): node is DbColumnNode {
  if (!node || typeFamily(node.type_name) === "binary" || typeFamily(column.type_name) === "binary") return false;
  return !(engine === "postgres" && column.type_name.startsWith("_"));
}

const writable = (engine: DatabaseEngine, node: DbColumnNode | undefined, column: DbColumn): node is DbColumnNode =>
  readable(engine, node, column) && !node.generated;

export function editPlan(
  engine: DatabaseEngine,
  tree: DbSchemaTree | null,
  source: DbEditSource | null,
  columns: readonly DbColumn[] | null,
  readOnly: boolean,
): EditPlan | EditBlock {
  if (readOnly) return "readOnly";
  if (!source || !tree || !columns) return "noTable";
  if (source.schema === null) return "noSchema";
  const owner = byName(tree.schemas, source.schema);
  const table = owner && byName(owner.tables, source.table);
  if (!owner || !table || table.kind !== "table") return "noTable";
  const shown = columns.map((c) => byName(table.columns, c.name));
  if (shown.some((node, i) => node && shown.indexOf(node) !== i)) return "duplicateColumns";
  const pk = table.columns.filter((c) => c.primary_key);
  if (pk.some((p) => !p.comparable)) return "keyType";
  const key = pk.map((p) => shown.indexOf(p));
  if (pk.length === 0 || key.some((i) => i < 0 || !readable(engine, shown[i], columns[i]))) return "noKey";
  return {
    target: { schema: owner.name, table: table.name, primaryKey: pk.map((p) => p.name) },
    columns: shown.map((node, i) => (writable(engine, node, columns[i]) ? node : null)),
    key,
  };
}

export const isPlan = (p: EditPlan | EditBlock): p is EditPlan => typeof p !== "string";

const KINDS: Partial<Record<DbValue["t"], DbValueKind>> = { int: "int", float: "float", text: "text" };

export function toChanges(plan: EditPlan, rows: readonly DbValue[][], s: StagedSnapshot): DbRowChange[] {
  const names = new Map<number, string>([
    ...plan.columns.flatMap((node, c): [number, string][] => (node ? [[c, node.name]] : [])),
    ...plan.key.map((c, k): [number, string] => [c, plan.target.primaryKey[k]]),
  ]);
  const loaded = [...names.keys()];
  const named = (cols: readonly number[], value: (col: number) => string | null): DbRowValues =>
    Object.fromEntries(cols.map((c) => [names.get(c) ?? "", value(c)]));
  const texts = (i: number) => (c: number) => valueText(rows[i][c]);
  const known = (i: number) => ({
    key: named(plan.key, texts(i)),
    kinds: Object.fromEntries(loaded.flatMap((c) => {
      const kind = KINDS[rows[i][c].t];
      return kind ? [[names.get(c), kind]] : [];
    })),
  });
  const cols = (edits: CellEdits) => Object.keys(edits).map(Number);
  return [
    ...s.deleted.map((i): DbRowChange => ({ kind: "delete", ...known(i), values: {}, original: named(loaded, texts(i)) })),
    ...editedRows(s).map((i): DbRowChange => {
      const edits = s.cells[i];
      return {
        kind: "update",
        ...known(i),
        values: named(cols(edits), (c) => edits[c]),
        original: named(cols(edits), texts(i)),
      };
    }),
    ...s.added.map((r): DbRowChange => ({ kind: "insert", key: {}, values: named(cols(r.values), (c) => r.values[c]), original: {} })),
  ];
}
