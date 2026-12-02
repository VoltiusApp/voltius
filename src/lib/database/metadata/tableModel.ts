// An in-memory table definition that designer changes are applied to. Used to
// render CREATE TABLE for new tables and for the SQLite table rebuild.
import type {
  DatabaseEngine,
  DesignChange,
  TableDetails,
} from "../types.ts";
import {
  columnFromDraft,
  columnFromInfo,
  columnSql,
  createIndexSql,
  createTableSql,
  foreignKeyClause,
  primaryKeyClause,
  uniqueClause,
  type ForeignKeyDraft,
  type ModelColumn,
} from "./ddlParts.ts";
import { mentionsIdentifier } from "./sqlTokens.ts";
import { isMysqlLike, stringLiteral } from "./shared.ts";

export interface DraftColumn extends ModelColumn {
  /** Name after deferred renames (SQLite renames after the rebuild). */
  finalName: string;
  /** Existing column the data is copied from; null for new columns. */
  source: string | null;
  /** Text came from the server and needs no validation. */
  trusted: boolean;
}

export interface ModelIndex {
  name: string;
  columns: string[];
  unique: boolean;
  /** Verbatim CREATE INDEX of an existing index. */
  definition?: string;
}

export interface TableModel {
  name: string;
  finalName: string;
  columns: DraftColumn[];
  primaryKey: string[];
  /** Name of the index backing the primary key (SQLite autoindex). */
  primaryKeyIndex?: string;
  uniques: { name: string; columns: string[] }[];
  /** Verbatim CHECK clauses. */
  checks: string[];
  foreignKeys: (ForeignKeyDraft & { name: string })[];
  indexes: ModelIndex[];
  triggers: string[];
  /** Table options such as SQLite's WITHOUT ROWID and STRICT. */
  options: string[];
  comment: string | null;
}

export function emptyModel(name: string): TableModel {
  return {
    name,
    finalName: name,
    columns: [],
    primaryKey: [],
    uniques: [],
    checks: [],
    foreignKeys: [],
    indexes: [],
    triggers: [],
    options: [],
    comment: null,
  };
}

const TABLE_OPTIONS = /^(WITHOUT ROWID|STRICT)$/i;

export function modelFromDetails(engine: DatabaseEngine, details: TableDetails): TableModel {
  const primaryKeyIndex = details.indexes.find((i) => i.primary)?.name;
  return {
    ...emptyModel(details.ref.name),
    columns: details.columns.map((c) => ({
      ...columnFromInfo(engine, c),
      finalName: c.name,
      source: c.name,
      trusted: true,
    })),
    primaryKey: [...details.primaryKey],
    ...(primaryKeyIndex !== undefined ? { primaryKeyIndex } : {}),
    uniques: details.indexes
      .filter((i) => i.unique && !i.primary && !i.definition)
      .map((i) => ({ name: i.name, columns: [...i.columns] })),
    checks: details.constraints.filter((c) => c.type === "check").map((c) => c.definition),
    foreignKeys: details.foreignKeys.map((fk) => ({
      name: fk.name,
      columns: [...fk.columns],
      refSchema: fk.refSchema,
      refTable: fk.refTable,
      refColumns: [...fk.refColumns],
      onDelete: fk.onDelete,
      onUpdate: fk.onUpdate,
    })),
    indexes: details.indexes
      .filter((i) => i.definition && !i.primary)
      .map((i) => ({ name: i.name, columns: [...i.columns], unique: i.unique, definition: i.definition })),
    triggers: details.triggers.map((t) => t.definition),
    options: details.constraints
      .filter((c) => c.type === "other" && TABLE_OPTIONS.test(c.definition))
      .map((c) => c.definition.toUpperCase()),
    comment: details.comment,
  };
}

function find(model: TableModel, finalName: string): DraftColumn {
  const column =
    model.columns.find((c) => c.finalName === finalName) ??
    model.columns.find((c) => c.finalName.toLowerCase() === finalName.toLowerCase());
  if (!column) throw new Error("Column " + finalName + " does not exist");
  return column;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function dropColumn(model: TableModel, finalName: string): TableModel {
  const name = find(model, finalName).name;
  const keep = (columns: readonly string[]) => !columns.some((c) => same(c, name));
  return {
    ...model,
    columns: model.columns.filter((c) => c.name !== name),
    primaryKey: model.primaryKey.filter((c) => !same(c, name)),
    uniques: model.uniques.filter((u) => keep(u.columns)),
    foreignKeys: model.foreignKeys.filter((fk) => keep(fk.columns)),
    indexes: model.indexes.filter(
      (i) => keep(i.columns) && !(i.definition && mentionsIdentifier(i.definition, name)),
    ),
    checks: model.checks.filter((check) => !mentionsIdentifier(check, name)),
  };
}

function renameColumn(model: TableModel, from: string, to: string, defer: boolean): TableModel {
  const column = find(model, from);
  if (model.columns.some((c) => c !== column && (same(c.finalName, to) || same(c.name, to))))
    throw new Error("Column " + to + " already exists");
  if (defer)
    return { ...model, columns: model.columns.map((c) => (c === column ? { ...c, finalName: to } : c)) };
  const rename = (names: readonly string[]) => names.map((n) => (same(n, column.name) ? to : n));
  return {
    ...model,
    columns: model.columns.map((c) => (c === column ? { ...c, name: to, finalName: to } : c)),
    primaryKey: rename(model.primaryKey),
    uniques: model.uniques.map((u) => ({ ...u, columns: rename(u.columns) })),
    foreignKeys: model.foreignKeys.map((fk) => ({ ...fk, columns: rename(fk.columns) })),
    indexes: model.indexes.map((i) => ({ ...i, columns: rename(i.columns) })),
  };
}

function removeNamed<T extends { name: string }>(items: readonly T[], name: string): T[] | null {
  const kept = items.filter((item) => item.name !== name);
  return kept.length === items.length ? null : kept;
}

function dropIndex(model: TableModel, name: string): TableModel {
  const indexes = removeNamed(model.indexes, name);
  if (indexes) return { ...model, indexes };
  const uniques = removeNamed(model.uniques, name);
  if (uniques) return { ...model, uniques };
  if (model.primaryKeyIndex === name) return { ...model, primaryKey: [] };
  throw new Error("Index " + name + " does not exist");
}

/**
 * Applies one designer change. Column names in changes are the names the
 * user sees (after earlier renames); `deferRenames` keeps the original name
 * in the model so SQLite can rename after copying the data.
 */
export function applyChange(model: TableModel, change: DesignChange, deferRenames: boolean): TableModel {
  const build = (names: readonly string[]) => names.map((n) => find(model, n).name);
  switch (change.kind) {
    case "add-column": {
      const name = change.column.name;
      if (!name.trim()) throw new Error("Enter a column name");
      if (model.columns.some((c) => same(c.name, name) || same(c.finalName, name)))
        throw new Error("Column " + name + " already exists");
      const column: DraftColumn = { ...columnFromDraft(change.column), finalName: name, source: null, trusted: false };
      return {
        ...model,
        columns: [...model.columns, column],
        primaryKey: change.column.primaryKey ? [...model.primaryKey, name] : model.primaryKey,
      };
    }
    case "drop-column":
      return dropColumn(model, change.column);
    case "rename-column":
      return renameColumn(model, change.column, change.to, deferRenames);
    case "alter-column": {
      const column = find(model, change.column);
      const next: DraftColumn = {
        ...column,
        ...(change.type !== undefined ? { type: change.type, collation: null } : {}),
        ...(change.nullable !== undefined ? { nullable: change.nullable } : {}),
        ...(change.defaultValue !== undefined ? { defaultValue: change.defaultValue === "" ? null : change.defaultValue } : {}),
        ...(change.comment !== undefined ? { comment: change.comment } : {}),
        trusted: false,
      };
      return { ...model, columns: model.columns.map((c) => (c === column ? next : c)) };
    }
    case "add-index":
      return { ...model, indexes: [...model.indexes, { name: change.name, columns: build(change.columns), unique: change.unique }] };
    case "drop-index":
      return dropIndex(model, change.name);
    case "add-foreign-key":
      return {
        ...model,
        foreignKeys: [
          ...model.foreignKeys,
          {
            name: change.name,
            columns: build(change.columns),
            refSchema: change.refSchema,
            refTable: change.refTable,
            refColumns: [...change.refColumns],
            onDelete: change.onDelete,
            onUpdate: change.onUpdate,
          },
        ],
      };
    case "drop-foreign-key": {
      const foreignKeys = removeNamed(model.foreignKeys, change.name);
      if (!foreignKeys) throw new Error("Foreign key " + change.name + " does not exist");
      return { ...model, foreignKeys };
    }
    case "set-primary-key":
      return { ...model, primaryKey: build(change.columns) };
    case "rename-table":
      if (!change.to.trim()) throw new Error("Enter a table name");
      return deferRenames ? { ...model, finalName: change.to } : { ...model, name: change.to, finalName: change.to };
    case "table-comment":
      return { ...model, comment: change.comment };
  }
}

const SQLITE_AUTOINCREMENT =
  "SQLite supports AUTOINCREMENT only on a single INTEGER PRIMARY KEY column";

/** CREATE TABLE plus its indexes, in model (build) names. */
export function renderModel(engine: DatabaseEngine, schema: string, model: TableModel): { create: string; indexes: string[] } {
  const pk = model.primaryKey;
  const inline = engine === "sqlite" && pk.length === 1 && model.columns.some((c) => c.name === pk[0] && c.autoIncrement);
  const items = model.columns.map((c) => {
    const inlineKey = inline && c.name === pk[0];
    const eligible = inlineKey && /^integer$/i.test(c.type.trim());
    if (engine === "sqlite" && c.autoIncrement && !eligible) {
      // An existing column that is no longer the sole key loses AUTOINCREMENT;
      // a new column asking for it is a mistake.
      if (c.source === null) throw new Error(SQLITE_AUTOINCREMENT);
      return columnSql(engine, { ...c, autoIncrement: false }, inlineKey, c.trusted);
    }
    return columnSql(engine, c, inlineKey, c.trusted);
  });
  const constraints = [
    ...(pk.length && !inline
      ? [primaryKeyClause(engine, pk, engine === "sqlserver" ? "PK_" + model.name : undefined)]
      : []),
    ...model.uniques.map((u) => uniqueClause(engine, u.columns)),
    ...model.checks,
    ...model.foreignKeys.map((fk) => foreignKeyClause(engine, fk)),
  ];
  const suffix =
    engine === "sqlite" && model.options.length
      ? " " + model.options.join(", ")
      : isMysqlLike(engine) && model.comment
        ? " COMMENT = " + stringLiteral(engine, model.comment)
        : "";
  return {
    create: createTableSql(engine, schema, model.name, [...items, ...constraints], suffix),
    indexes: model.indexes.map((i) => i.definition ?? createIndexSql(engine, schema, model.name, i)),
  };
}
