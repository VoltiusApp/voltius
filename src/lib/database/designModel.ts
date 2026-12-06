import type {
  DbConstraintDetail, DbConstraintKind, DbIndexDetail, DbTableDesign, DbTableDetails,
} from "@/services/database";
import type { DatabaseEngine } from "@/types";
import type { TableRef } from "./sql";

export interface DraftItem { key: string; original: number | null; removed: boolean }
export interface DraftColumn extends DraftItem {
  name: string;
  typeName: string;
  nullable: boolean;
  default: string | null;
  identity: boolean;
  comment: string | null;
}
export interface DraftReference { schema: string; table: string; columns: string[]; onDelete: string | null; onUpdate: string | null }
export interface DraftConstraint extends DraftItem {
  kind: DbConstraintKind;
  name: string | null;
  columns: string[];
  references: DraftReference | null;
  expression: string | null;
  editable: boolean;
}
/** `columns`: column keys, or the described text of an expression. */
export interface DraftIndex extends DraftItem { name: string; columns: string[]; unique: boolean; editable: boolean }
export interface TableDraft {
  schema: string;
  name: string;
  originalName: string | null;
  baseDdl: string | null;
  comment: string | null;
  columns: DraftColumn[];
  constraints: DraftConstraint[];
  indexes: DraftIndex[];
}

type Fields<T extends DraftItem> = Omit<T, keyof DraftItem>;
export type ColumnPatch = Partial<Fields<DraftColumn>>;
export type ConstraintPatch = Partial<Fields<DraftConstraint>>;
export type IndexPatch = Partial<Fields<DraftIndex>>;
export type DraftItemKind = "column" | "constraint" | "index";

export type DraftIssueCode =
  | "tableName" | "noColumns" | "columnName" | "identityDefault" | "duplicateName" | "noKeyColumns" | "foreignKeyColumns"
  | "checkExpression" | "indexName";
export interface DraftIssue { key: string | null; code: DraftIssueCode }

const MYSQL_TYPES = [
  "int", "bigint", "smallint", "tinyint", "decimal(10,2)", "double", "float", "boolean", "varchar(255)", "char(36)", "text",
  "longtext", "json", "date", "datetime", "timestamp", "time", "blob",
] as const;

export const ENGINE_TYPES: Record<DatabaseEngine, readonly string[]> = {
  postgres: [
    "bigint", "integer", "smallint", "numeric(10,2)", "double precision", "real", "boolean", "text", "varchar(255)", "uuid",
    "jsonb", "json", "date", "timestamp", "timestamptz", "time", "interval", "bytea",
  ],
  mysql: MYSQL_TYPES,
  mariadb: MYSQL_TYPES,
  mssql: [
    "bigint", "int", "smallint", "tinyint", "bit", "decimal(18,2)", "float", "real", "nvarchar(255)", "nvarchar(max)",
    "varchar(255)", "uniqueidentifier", "date", "datetime2", "datetimeoffset", "time", "varbinary(max)",
  ],
  sqlite: ["integer", "real", "text", "blob", "numeric"],
};

export const ENGINE_ID_TYPE: Record<DatabaseEngine, string> = {
  postgres: "bigint", mysql: "bigint", mariadb: "bigint", mssql: "bigint", sqlite: "integer",
};

export const ENGINE_TEXT_TYPE: Record<DatabaseEngine, string> = {
  postgres: "text", mysql: "text", mariadb: "text", mssql: "nvarchar(255)", sqlite: "text",
};

const LIST = { column: "columns", constraint: "constraints", index: "indexes" } as const;
const PREFIX: Record<DraftItemKind, string> = { column: "c", constraint: "k", index: "i" };
const EDITABLE_METHODS = ["", "btree", "BTREE", "CLUSTERED", "NONCLUSTERED"];
const PLAIN_COLUMN = /^("[^"]+"|`[^`]+`|\[[^\]]+\]|[\w$]+)$/;

const isIdentity = (extra: string | null) => !!extra && /AS IDENTITY|AUTO_INCREMENT|^IDENTITY\(/i.test(extra);

const isGenerated = (extra: string | null) => !!extra && /^(GENERATED ALWAYS (AS )?\(|AS \()|\b(VIRTUAL|STORED) GENERATED\b/i.test(extra);

const checkBody = (definition: string) => /^CHECK \((.*)\)$/s.exec(definition)?.[1].trim() ?? null;

function constraintExpression(c: DbConstraintDetail): string | null {
  if (c.kind === "check") return checkBody(c.definition) ?? c.definition.trim();
  return c.kind === "exclusion" ? c.definition : null;
}

export const selfReference = (schema: string, table: string | null, target: { schema: string; table: string }) =>
  target.schema === schema && target.table === table;

function indexedList(definition: string): string[] | null {
  const on = definition.search(/\bON\b/i);
  const open = on < 0 ? -1 : definition.indexOf("(", on);
  if (open < 0) return null;
  const items = [""];
  let depth = 0;
  for (const ch of definition.slice(open + 1)) {
    if (ch === "(") depth += 1;
    if (ch === ")" && depth-- === 0) return items.map((i) => i.trim());
    if (ch === "," && depth === 0) items.push("");
    else items[items.length - 1] += ch;
  }
  return null;
}

function plainDefinition(x: DbIndexDetail): boolean {
  if (!x.definition) return true;
  const list = indexedList(x.definition);
  return !/\bWHERE\b/i.test(x.definition) && !!list && list.length === x.columns.length
    && list.every((c) => PLAIN_COLUMN.test(c));
}

function describedItems(details: DbTableDetails, table: TableRef, engine?: DatabaseEngine) {
  const keyOf = new Map(details.columns.map((c, i) => [c.name, PREFIX.column + i]));
  const keys = (names: string[]) => names.map((n) => keyOf.get(n) ?? n);
  const backing = new Set(details.constraints.map((c) => c.name));
  const editableIndex = (x: DbIndexDetail) => EDITABLE_METHODS.includes(x.method ?? "") && !x.filter && !x.included.length
    && x.columns.length > 0 && x.columns.every((n) => keyOf.has(n)) && plainDefinition(x)
    && !(engine === "sqlite" && x.name.startsWith("sqlite_autoindex_"));
  const columns: DraftColumn[] = details.columns.map((c, i) => ({
    key: PREFIX.column + i, original: i, removed: false, name: c.name, typeName: c.type_name, nullable: c.nullable,
    default: c.default_expression, identity: isIdentity(c.extra), comment: c.comment,
  }));
  const constraints: DraftConstraint[] = details.constraints.map((c, i) => ({
    key: PREFIX.constraint + i, original: i, removed: false, kind: c.kind, name: c.name, columns: keys(c.columns),
    references: c.references && {
      schema: c.references.schema, table: c.references.table,
      columns: selfReference(table.schema, table.table, c.references) ? keys(c.references.columns) : c.references.columns,
      onDelete: c.references.on_delete, onUpdate: c.references.on_update,
    },
    expression: constraintExpression(c), editable: c.kind === "check" ? checkBody(c.definition) !== null : c.kind !== "exclusion",
  }));
  const indexes: DraftIndex[] = details.indexes.flatMap((x, i) => (x.primary || backing.has(x.name) ? [] : [{
    key: PREFIX.index + i, original: i, removed: false, name: x.name, columns: keys(x.columns), unique: x.unique,
    editable: editableIndex(x),
  }]));
  return { columns, constraints, indexes };
}

export function draftFromDetails(table: TableRef, details: DbTableDetails, engine: DatabaseEngine): TableDraft {
  return {
    schema: table.schema, name: table.table, originalName: table.table, baseDdl: details.ddl, comment: details.comment,
    ...describedItems(details, table, engine),
  };
}

export function newTableDraft(engine: DatabaseEngine, schema: string): TableDraft {
  const empty: TableDraft = {
    schema, name: "", originalName: null, baseDdl: null, comment: null, columns: [], constraints: [], indexes: [],
  };
  const draft = addColumn(empty, { name: "id", typeName: ENGINE_ID_TYPE[engine], nullable: false, identity: engine !== "sqlite" });
  return setPrimaryKey(draft, [draft.columns[0].key]);
}

const itemsOf = (draft: TableDraft, kind: DraftItemKind): DraftItem[] => draft[LIST[kind]];

function mapItems(draft: TableDraft, kind: DraftItemKind, fn: (items: DraftItem[]) => DraftItem[]): TableDraft {
  return { ...draft, [LIST[kind]]: fn(itemsOf(draft, kind)) };
}

const locked = (item: DraftItem) => "editable" in item && !item.editable;

function nextKey(draft: TableDraft, kind: DraftItemKind): string {
  const prefix = PREFIX[kind];
  const used = itemsOf(draft, kind).map((i) => Number(i.key.slice(prefix.length)));
  return prefix + (Math.max(-1, ...used) + 1);
}

function addItem(draft: TableDraft, kind: DraftItemKind, values: object): TableDraft {
  const item = { key: nextKey(draft, kind), original: null, removed: false, ...values };
  return mapItems(draft, kind, (items) => [...items, item]);
}

function updateItem(draft: TableDraft, kind: DraftItemKind, key: string, patch: object): TableDraft {
  return mapItems(draft, kind, (items) => items.map((i) => (i.key === key && !locked(i) ? { ...i, ...patch } : i)));
}

export const addColumn = (draft: TableDraft, patch: ColumnPatch = {}) => addItem(draft, "column", {
  name: "", typeName: "", nullable: true, default: null, identity: false, comment: null, ...patch,
});

export const updateColumn = (draft: TableDraft, key: string, patch: ColumnPatch) =>
  updateItem(draft, "column", key, patch.identity ? { ...patch, default: null } : patch);

export const addConstraint = (draft: TableDraft, kind: Exclude<DbConstraintKind, "exclusion">, patch: ConstraintPatch = {}) =>
  addItem(draft, "constraint", {
    kind, name: null, columns: [],
    references: kind === "foreign_key" ? { schema: draft.schema, table: "", columns: [], onDelete: null, onUpdate: null } : null,
    expression: kind === "check" ? "" : null, editable: true, ...patch,
  });

export const updateConstraint = (draft: TableDraft, key: string, patch: ConstraintPatch) =>
  updateItem(draft, "constraint", key, patch);

function freeIndexName(draft: TableDraft): string {
  const base = `${draft.name || "table"}_idx`;
  const taken = new Set<string | null>([...draft.indexes.map((i) => i.name), ...draft.constraints.map((c) => c.name)]);
  let n = 1;
  while (taken.has(n === 1 ? base : base + n)) n += 1;
  return n === 1 ? base : base + n;
}

export const addIndex = (draft: TableDraft, patch: IndexPatch = {}) =>
  addItem(draft, "index", { name: freeIndexName(draft), columns: [], unique: false, editable: true, ...patch });

export const updateIndex = (draft: TableDraft, key: string, patch: IndexPatch) => updateItem(draft, "index", key, patch);

function detach(draft: TableDraft, column: string): TableDraft {
  const strip = <T extends DraftConstraint | DraftIndex>(item: T): T[] => {
    if (!item.columns.includes(column)) return [item];
    const columns = item.columns.filter((k) => k !== column);
    if (columns.length) return [{ ...item, columns }];
    return item.original === null ? [] : [{ ...item, columns, removed: true }];
  };
  return { ...draft, constraints: draft.constraints.flatMap(strip), indexes: draft.indexes.flatMap(strip) };
}

export function removeItem(draft: TableDraft, kind: DraftItemKind, key: string): TableDraft {
  const item = itemsOf(draft, kind).find((i) => i.key === key);
  if (!item || locked(item)) return draft;
  if (item.original !== null) return updateItem(draft, kind, key, { removed: true });
  const rest = mapItems(draft, kind, (items) => items.filter((i) => i.key !== key));
  return kind === "column" ? detach(rest, key) : rest;
}

export const restoreItem = (draft: TableDraft, kind: DraftItemKind, key: string) => updateItem(draft, kind, key, { removed: false });

export function moveColumn(draft: TableDraft, key: string, delta: number): TableDraft {
  const from = draft.columns.findIndex((c) => c.key === key);
  const to = Math.max(0, Math.min(draft.columns.length - 1, from + delta));
  if (draft.originalName !== null || from < 0 || to === from) return draft;
  const columns = [...draft.columns];
  columns.splice(to, 0, ...columns.splice(from, 1));
  return { ...draft, columns };
}

export function setPrimaryKey(draft: TableDraft, columns: string[]): TableDraft {
  const keys = draft.constraints.filter((c) => c.kind === "primary_key");
  const current = keys.find((c) => !c.removed) ?? keys[0];
  const before = current && !current.removed ? current.columns : [];
  const keyed = {
    ...draft,
    columns: draft.columns.map((c) => (columns.includes(c.key) && !before.includes(c.key) ? { ...c, nullable: false } : c)),
  };
  if (!current) return columns.length ? addConstraint(keyed, "primary_key", { columns }) : keyed;
  if (!columns.length) return removeItem(keyed, "constraint", current.key);
  return updateItem(keyed, "constraint", current.key, { columns, removed: false });
}

function inDesign(draft: TableDraft) {
  const gone = new Set(draft.columns.filter((c) => c.removed).map((c) => c.key));
  return <T extends DraftConstraint | DraftIndex>(item: T) => !item.removed && !item.columns.some((k) => gone.has(k));
}

export function toDesign(draft: TableDraft): DbTableDesign {
  const byKey = new Map(draft.columns.map((c) => [c.key, c.name]));
  const names = (keys: string[]) => keys.map((k) => byKey.get(k) ?? k);
  const kept = inDesign(draft);
  return {
    table: { schema: draft.schema, table: draft.name, qualify: true },
    original: draft.originalName,
    baseDdl: draft.baseDdl,
    comment: draft.comment,
    columns: draft.columns.filter((c) => !c.removed).map((c) => ({
      original: c.original, name: c.name, typeName: c.typeName, nullable: c.nullable, default: c.default,
      identity: c.identity, comment: c.comment,
    })),
    constraints: draft.constraints.filter(kept).map((c) => ({
      original: c.original, kind: c.kind, name: c.name || null, columns: names(c.columns),
      references: c.references && {
        schema: c.references.schema, table: c.references.table,
        columns: selfReference(draft.schema, draft.originalName, c.references) ? names(c.references.columns) : c.references.columns,
        on_delete: c.references.onDelete, on_update: c.references.onUpdate,
      },
      expression: c.expression,
    })),
    indexes: draft.indexes.filter(kept).map((i) => ({ original: i.original, name: i.name, columns: names(i.columns), unique: i.unique })),
  };
}

const blank = (v: unknown) => (typeof v === "string" && !v.trim() ? null : v);

function same(a: unknown, b: unknown): boolean {
  if (blank(a) === blank(b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return Object.keys(x).length === Object.keys(y).length && Object.keys(x).every((k) => same(x[k], y[k]));
}

export const sameDraft = (a: TableDraft, b: TableDraft) => same(a, b);

const fields = (item: DraftItem) => ({ ...item, key: "", removed: false, editable: true });

export function draftChanges(draft: TableDraft, details: DbTableDetails | null): number {
  const table = { schema: draft.schema, table: draft.originalName ?? draft.name };
  const before = details ? describedItems(details, table) : { columns: [], constraints: [], indexes: [] };
  const count = (kind: DraftItemKind) => itemsOf(draft, kind).filter((item) => {
    const was = item.original === null ? undefined : (before[LIST[kind]] as DraftItem[]).find((w) => w.original === item.original);
    return item.removed || !was || !same(fields(item), fields(was));
  }).length;
  const renamed = details !== null && draft.name !== draft.originalName;
  return count("column") + count("constraint") + count("index") + Number(renamed)
    + Number(!same(draft.comment, details?.comment ?? null));
}

function duplicated(items: (DraftItem & { name: string | null })[], before: readonly { name: string | null }[]): string[] {
  const claims = items.flatMap((item) => {
    const now = item.removed ? null : item.name;
    const was = item.original === null ? null : (before[item.original]?.name ?? null);
    return [now, was].filter((name) => name).map((name) => ({ key: item.key, name }));
  });
  const taken = (item: DraftItem & { name: string | null }) => claims.some((c) => c.key !== item.key && c.name === item.name);
  return items.filter((item) => !item.removed && item.name && taken(item)).map((item) => item.key);
}

export function validateDraft(draft: TableDraft, details: DbTableDetails | null): DraftIssue[] {
  const issues: DraftIssue[] = [];
  const flag = (code: DraftIssueCode, key: string | null = null) => issues.push({ key, code });
  const columns = draft.columns.filter((c) => !c.removed);
  const kept = inDesign(draft);
  const constraints = draft.constraints.filter((c) => kept(c) && c.editable);
  const indexes = draft.indexes.filter((i) => kept(i) && i.editable);
  if (!draft.name.trim()) flag("tableName");
  if (!columns.length) flag("noColumns");
  for (const c of columns) {
    if (!c.name.trim()) flag("columnName", c.key);
    if (c.identity && c.default?.trim()) flag("identityDefault", c.key);
  }
  const duplicates = [
    duplicated(draft.columns, details?.columns ?? []),
    duplicated(draft.constraints, details?.constraints ?? []),
    duplicated(draft.indexes, details?.indexes ?? []),
  ];
  duplicates.flat().forEach((key) => flag("duplicateName", key));
  for (const c of constraints) {
    if (c.kind !== "check" && !c.columns.length) flag("noKeyColumns", c.key);
    const targets = c.references?.columns.length ?? 0;
    if (c.kind === "foreign_key" && (!c.references?.table || (targets > 0 && targets !== c.columns.length))) {
      flag("foreignKeyColumns", c.key);
    }
    if (c.kind === "check" && !c.expression?.trim()) flag("checkExpression", c.key);
  }
  for (const i of indexes) {
    if (!i.name.trim()) flag("indexName", i.key);
    if (!i.columns.length) flag("noKeyColumns", i.key);
  }
  return issues;
}

const WRITTEN_AS = /GENERATED ALWAYS AS \(|\bAS \(|^AS /i;

const declares = (line: string, name: string) =>
  [name, `\`${name}\``, `"${name}"`, `[${name}]`].some((n) => line.trimStart().startsWith(`${n} `));

export function generatedAs(details: DbTableDetails | null, column: DraftColumn): string | null {
  const described = column.original === null ? null : details?.columns[column.original];
  if (!details || !described?.extra || !isGenerated(described.extra)) return null;
  if (WRITTEN_AS.test(described.extra)) return described.extra;
  const line = details.ddl.split("\n").find((l) => declares(l, described.name)) ?? "";
  const at = line.search(WRITTEN_AS);
  return at < 0 ? described.extra : line.slice(at).trim().replace(/,$/, "");
}

export function identityLocked(engine: DatabaseEngine, column: DraftColumn): string | null {
  if (engine === "sqlite") return "database.design.reason.identitySqlite";
  return engine === "mssql" && column.original !== null ? "database.design.reason.identityMssql" : null;
}
