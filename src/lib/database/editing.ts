import type {
  DbColumn, DbColumnNode, DbEditSource, DbEditTarget, DbRowChange, DbRowValues, DbSchemaNode, DbSchemaTree, DbTableDetails, DbTableNode, DbValue,
  DbValueKind,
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

/** The result row a grid row shows, null for a staged new row. */
export const resultIndex = (key: RowKey): number | null => {
  const { added, n } = parseKey(key);
  return added ? null : n;
};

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
  | { type: "add"; cells?: CellEdits }
  | { type: "toggleDelete"; rows: readonly RowKey[] }
  | { type: "batch"; actions: readonly EditAction[] }
  | { type: "undo" }
  | { type: "discard" };

export const valueText = (v: DbValue): string | null => (v.t === "null" ? null : cellText(v));

const sameValue = (original: DbValue | undefined, value: string | null) =>
  original !== undefined && valueText(original) === value;

const sameEdits = (a: CellEdits, b: CellEdits) => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && b[+k] === a[+k]);
};

interface Working { cells: Record<number, CellEdits>; added: { id: number; values: CellEdits }[]; deleted: number[]; nextId: number }

function setCells(w: Working, row: RowKey, cells: CellEdits, original?: readonly DbValue[]): boolean {
  const { added, n } = parseKey(row);
  if (added) {
    const at = w.added.findIndex((r) => r.id === n);
    const target = w.added[at];
    if (!target) return false;
    const values = { ...target.values, ...cells };
    if (sameEdits(values, target.values)) return false;
    w.added[at] = { ...target, values };
    return true;
  }
  const before = w.cells[n] ?? {};
  const merged: Record<number, string | null> = { ...before, ...cells };
  for (const col of Object.keys(cells).map(Number)) {
    // An edit made over a preview would write back only its loaded part.
    if (original?.[col]?.t === "text_preview") {
      if (col in before) merged[col] = before[col];
      else delete merged[col];
    } else if (sameValue(original?.[col], merged[col])) delete merged[col];
  }
  if (sameEdits(merged, before)) return false;
  if (Object.keys(merged).length) w.cells[n] = merged;
  else delete w.cells[n];
  return true;
}

function toggleDelete(w: Working, rows: readonly RowKey[]): boolean {
  const keys = rows.map(parseKey);
  const existing = keys.filter((k) => !k.added).map((k) => k.n);
  const dropped = new Set(keys.filter((k) => k.added).map((k) => k.n));
  const restore = existing.length > 0 && dropped.size === 0 && existing.every((i) => w.deleted.includes(i));
  const deleted = restore ? w.deleted.filter((i) => !existing.includes(i)) : [...new Set([...w.deleted, ...existing])];
  const added = w.added.filter((r) => !dropped.has(r.id));
  if (deleted.length === w.deleted.length && added.length === w.added.length) return false;
  w.deleted = deleted;
  w.added = added;
  return true;
}

function applyEdit(w: Working, action: EditAction): boolean {
  switch (action.type) {
    case "add":
      w.added.push({ id: w.nextId, values: action.cells ?? {} });
      w.nextId += 1;
      return true;
    case "set": return setCells(w, action.row, action.cells, action.original);
    case "toggleDelete": return toggleDelete(w, action.rows);
    case "batch": return action.actions.reduce((changed, a) => applyEdit(w, a) || changed, false);
    default: return false;
  }
}

export function reduceEdits(state: StagedEdits, action: EditAction): StagedEdits {
  if (action.type === "discard") return NO_EDITS;
  if (action.type === "undo") {
    const last = state.past[state.past.length - 1];
    return last ? { current: last, past: state.past.slice(0, -1) } : state;
  }
  const s = state.current;
  const next: Working = { cells: { ...s.cells }, added: [...s.added], deleted: [...s.deleted], nextId: s.nextId };
  return applyEdit(next, action) ? { current: next, past: [...state.past, s] } : state;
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

export type CellRefusal = "deleted" | "readOnly" | "preview";

/** Why a cell of a row can't take a value, null when it can. */
export function cellRefusal(writable: boolean, row: GridRow, col: number): CellRefusal | null {
  if (row.state === "deleted") return "deleted";
  if (!writable || row.original[col]?.t === "bytes") return "readOnly";
  if (row.original[col]?.t === "text_preview") return "preview";
  return null;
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

/** The schema tree's node for a table, matched as `editPlan` matches a result's source. */
export function findTable(tree: DbSchemaTree | null, schema: string, table: string): { owner: DbSchemaNode; table: DbTableNode } | null {
  const owner = tree && byName(tree.schemas, schema);
  const node = owner && byName(owner.tables, table);
  return owner && node ? { owner, table: node } : null;
}

export const tableColumnsOf = (tree: DbSchemaTree | null, ref: { schema: string; table: string }): DbColumnNode[] | null =>
  findTable(tree, ref.schema, ref.table)?.table.columns ?? null;

/** The table's primary key columns, none when the schema isn't loaded or the object has none. */
export const primaryKeyOf = (tree: DbSchemaTree | null, ref: { schema: string; table: string }): string[] =>
  tableColumnsOf(tree, ref)?.filter((c) => c.primary_key).map((c) => c.name) ?? [];

export type ColumnMark = "primary" | "foreign" | null;

/** Key markers for a table's result columns: primary keys from the schema, foreign keys from the table's details. */
export function columnMarks(
  tree: DbSchemaTree | null, ref: { schema: string; table: string }, columns: readonly DbColumn[], details: DbTableDetails | null,
): ColumnMark[] {
  const primary = new Set(primaryKeyOf(tree, ref));
  const foreign = new Set(details?.constraints.filter((c) => c.kind === "foreign_key").flatMap((c) => c.columns));
  return columns.map((c) => (primary.has(c.name) ? "primary" : foreign.has(c.name) ? "foreign" : null));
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
  const found = findTable(tree, source.schema, source.table);
  if (!found || found.table.kind !== "table") return "noTable";
  const { owner, table } = found;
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

/** The i18n key of why staging is refused, or null when it is allowed. */
export const blockedKey = (lock: string | null, planned: EditPlan | EditBlock): string | null =>
  lock ?? (isPlan(planned) ? null : `database.workspace.edit.blocked.${planned}`);

export type RequestedValue = string | number | boolean | null;
export type RequestedRow = Readonly<Record<string, RequestedValue>>;

export interface RequestedChange {
  kind: DbRowChange["kind"];
  key?: RequestedRow;
  values?: RequestedRow;
}

export interface StagedSummary {
  table: { schema: string; name: string };
  staged: Record<DbRowChange["kind"], number>;
  /** Every change staged in the tab, the user's own included. */
  pending: number;
  statements: string[];
  /** The changes stay staged when only the preview failed, so a retry must not stage them again. */
  previewError?: string;
}

/** The grid actions that stage `changes` on the loaded result, or what is wrong with them. */
export function requestedEdits(
  plan: EditPlan,
  columns: readonly DbColumn[],
  rows: readonly DbValue[][],
  s: StagedSnapshot,
  changes: readonly RequestedChange[],
): { actions: EditAction[] } | { errors: string[] } {
  const errors: string[] = [];
  const names = columns.map((c) => c.name).join(", ");
  const column = (at: string, name: string) => {
    const found = byName(columns, name);
    if (!found) errors.push(`${at}: unknown column "${name}" (the result has ${names})`);
    return found ? columns.indexOf(found) : -1;
  };
  const text = (v: RequestedValue) => (v === null ? null : String(v));

  const row = (at: string, key: RequestedRow | undefined) => {
    const entries = Object.entries(key ?? {});
    if (entries.length === 0) {
      errors.push(`${at}: needs a \`key\` naming the row`);
      return -1;
    }
    const cols = entries.map(([name, v]) => [column(at, name), text(v)] as const);
    if (cols.some(([c]) => c < 0)) return -1;
    const matches = rows.flatMap((r, i) => (cols.every(([c, v]) => valueText(r[c]) === v) ? [i] : []));
    if (matches.length !== 1) {
      errors.push(`${at}: key ${JSON.stringify(key)} matches ${matches.length} loaded rows, not one`);
      return -1;
    }
    return matches[0];
  };

  const cells = (at: string, values: RequestedRow | undefined): CellEdits => {
    const out: Record<number, string | null> = {};
    for (const [name, v] of Object.entries(values ?? {})) {
      const c = column(at, name);
      const node = c < 0 ? null : plan.columns[c];
      if (c >= 0 && !node) errors.push(`${at}: column "${name}" can't be edited`);
      else if (node && v === null && !node.nullable) errors.push(`${at}: column "${name}" doesn't accept NULL`);
      else if (node) out[c] = text(v);
    }
    return out;
  };

  const actions: EditAction[] = [];
  const deletes = new Set<number>();
  changes.forEach((change, i) => {
    const at = `changes[${i}]`;
    const hasValues = Object.keys(change.values ?? {}).length > 0;
    if (change.kind === "insert") {
      if (change.key) errors.push(`${at}: an insert takes no \`key\``);
      actions.push({ type: "add", cells: cells(at, change.values) });
      return;
    }
    if (change.kind === "update" && !hasValues) errors.push(`${at}: an update needs \`values\``);
    if (change.kind === "delete" && change.values) errors.push(`${at}: a delete takes no \`values\``);
    const index = row(at, change.key);
    if (index < 0) return;
    if (change.kind === "delete") deletes.add(index);
    else actions.push({ type: "set", row: resultRowKey(index), cells: cells(at, change.values), original: rows[index] });
  });
  const toDelete = [...deletes].filter((i) => !s.deleted.includes(i)).map(resultRowKey);
  if (toDelete.length) actions.push({ type: "toggleDelete", rows: toDelete });
  return errors.length ? { errors } : { actions };
}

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
  const checked = (i: number, cs: readonly number[]) => cs.filter((c) => rows[i][c].t !== "text_preview");
  const known = (i: number) => ({
    key: named(plan.key, texts(i)),
    kinds: Object.fromEntries(loaded.flatMap((c) => {
      const kind = KINDS[rows[i][c].t];
      return kind ? [[names.get(c), kind]] : [];
    })),
  });
  const cols = (edits: CellEdits) => Object.keys(edits).map(Number);
  return [
    ...s.deleted.map((i): DbRowChange => ({ kind: "delete", ...known(i), values: {}, original: named(checked(i, loaded), texts(i)) })),
    ...editedRows(s).map((i): DbRowChange => {
      const edits = s.cells[i];
      return {
        kind: "update",
        ...known(i),
        values: named(cols(edits), (c) => edits[c]),
        original: named(checked(i, cols(edits)), texts(i)),
      };
    }),
    ...s.added.map((r): DbRowChange => ({ kind: "insert", key: {}, values: named(cols(r.values), (c) => r.values[c]), original: {} })),
  ];
}
