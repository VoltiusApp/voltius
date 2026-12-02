// Full table structure: columns, keys, indexes, foreign keys both ways,
// constraints and triggers. Engine SQL lives in describeQueries.ts; this file
// turns canonical rows into TableDetails.
import type {
  ColumnInfo,
  ConstraintInfo,
  DatabaseEngine,
  ForeignKeyInfo,
  IndexInfo,
  MetadataContext,
  ObjectRef,
  TableDetails,
  TriggerInfo,
} from "../types.ts";
import { describeColumns, sqliteColumns, sqliteObjectSql } from "./columns.ts";
import { foreignKeyClause, primaryKeyClause, uniqueClause } from "./ddlParts.ts";
import {
  MYSQL_QUERIES,
  PG_QUERIES,
  SQLITE_QUERIES,
  SQLSERVER_QUERIES,
} from "./describeQueries.ts";
import { objectRows } from "./lists.ts";
import { parseSqliteTable, sqliteTriggerHeader, type SqliteTableExtras } from "./sqlTokens.ts";
import {
  bool,
  groupRows,
  isMysqlLike,
  normalizeAction,
  num,
  optionalText,
  qualified,
  quote,
  quoteList,
  select,
  sqliteSchemaTable,
  stripOuterParens,
  text,
  type Row,
} from "./shared.ts";

// Canonical index row: name, unique, primary, method, definition, column[, included, descending].
export function assembleIndexes(rows: readonly Row[]): IndexInfo[] {
  return groupRows(rows, (row) => text(row[0])).map((group) => {
    const first = group[0];
    const method = optionalText(first[3]);
    const definition = optionalText(first[4]);
    return {
      name: text(first[0]),
      columns: group.filter((row) => !bool(row[6])).map((row) => text(row[5]) || "(expression)"),
      unique: bool(first[1]),
      primary: bool(first[2]),
      ...(method !== null ? { method } : {}),
      ...(definition !== null ? { definition } : {}),
    };
  });
}

// Canonical FK row: name, schema, table, column, refSchema, refTable, refColumn, onUpdate, onDelete.
export function assembleForeignKeys(rows: readonly Row[]): ForeignKeyInfo[] {
  return groupRows(rows, (row) => JSON.stringify([text(row[1]), text(row[2]), text(row[0])])).map(
    (group) => {
      const first = group[0];
      const onUpdate = normalizeAction(first[7]);
      const onDelete = normalizeAction(first[8]);
      return {
        name: text(first[0]),
        schema: text(first[1]),
        table: text(first[2]),
        columns: group.map((row) => text(row[3])),
        refSchema: text(first[4]),
        refTable: text(first[5]),
        refColumns: group.map((row) => text(row[6])).filter(Boolean),
        ...(onUpdate ? { onUpdate } : {}),
        ...(onDelete ? { onDelete } : {}),
      };
    },
  );
}

function primaryKeyOf(columns: readonly ColumnInfo[]): string[] {
  return columns
    .filter((c) => c.primaryKeyOrdinal > 0)
    .sort((a, b) => a.primaryKeyOrdinal - b.primaryKeyOrdinal)
    .map((c) => c.name);
}

function foreignConstraints(engine: DatabaseEngine, fks: readonly ForeignKeyInfo[]): ConstraintInfo[] {
  return fks.map((fk) => ({ name: fk.name, type: "foreign", definition: foreignKeyClause(engine, fk, false) }));
}

type Structure = Pick<TableDetails, "indexes" | "foreignKeys" | "referencedBy" | "constraints" | "triggers">;

/** Fresh arrays per call so callers can never share mutable state. */
function emptyStructure(): Structure {
  return { indexes: [], foreignKeys: [], referencedBy: [], constraints: [], triggers: [] };
}

const PG_TIMING = (type: number) => (type & 2 ? "BEFORE" : type & 64 ? "INSTEAD OF" : "AFTER");
const PG_EVENTS: [number, string][] = [
  [4, "INSERT"],
  [16, "UPDATE"],
  [8, "DELETE"],
  [32, "TRUNCATE"],
];
const PG_CONSTRAINT_TYPES: Record<string, ConstraintInfo["type"]> = {
  p: "primary",
  u: "unique",
  c: "check",
  f: "foreign",
  x: "exclusion",
};

async function pgStructure(ctx: MetadataContext, ref: ObjectRef): Promise<Structure> {
  const parameters = [ref.schema, ref.name];
  const [indexes, outgoing, incoming, constraints, triggers] = await Promise.all([
    select(ctx, PG_QUERIES.indexes, parameters),
    select(ctx, PG_QUERIES.foreignKeys, parameters),
    select(ctx, PG_QUERIES.referencedBy, parameters),
    select(ctx, PG_QUERIES.constraints, parameters),
    select(ctx, PG_QUERIES.triggers, parameters),
  ]);
  return {
    indexes: assembleIndexes(indexes),
    foreignKeys: assembleForeignKeys(outgoing),
    referencedBy: assembleForeignKeys(incoming),
    constraints: constraints.map((row) => ({
      name: text(row[0]),
      type: PG_CONSTRAINT_TYPES[text(row[1])] ?? "other",
      definition: text(row[2]),
    })),
    triggers: triggers.map((row) => {
      const type = num(row[1]) ?? 0;
      return {
        name: text(row[0]),
        timing: PG_TIMING(type),
        events: PG_EVENTS.filter(([bit]) => type & bit).map(([, name]) => name).join(" OR "),
        definition: text(row[2]),
      };
    }),
  };
}

function sqlServerIndexDefinition(ref: ObjectRef, group: readonly Row[]): string {
  const first = group[0];
  const keys = group.filter((row) => !bool(row[6]));
  const included = group.filter((row) => bool(row[6])).map((row) => text(row[5]));
  const columns = keys.map((row) => quote("sqlserver", text(row[5])) + (bool(row[7]) ? " DESC" : ""));
  const filter = optionalText(first[4]);
  const type = text(first[3]);
  return (
    "CREATE " +
    (bool(first[1]) ? "UNIQUE " : "") +
    type +
    " INDEX " +
    quote("sqlserver", text(first[0])) +
    " ON " +
    qualified("sqlserver", ref.schema, ref.name) +
    (columns.length && type !== "CLUSTERED COLUMNSTORE" ? " (" + columns.join(", ") + ")" : "") +
    (included.length ? " INCLUDE (" + quoteList("sqlserver", included) + ")" : "") +
    (filter ? " WHERE " + filter : "")
  );
}

async function sqlServerStructure(ctx: MetadataContext, ref: ObjectRef): Promise<Structure> {
  const parameters = [ref.schema, ref.name];
  const [indexRows, outgoing, incoming, checks, triggers] = await Promise.all([
    select(ctx, SQLSERVER_QUERIES.indexes, parameters),
    select(ctx, SQLSERVER_QUERIES.foreignKeys, parameters),
    select(ctx, SQLSERVER_QUERIES.referencedBy, parameters),
    select(ctx, SQLSERVER_QUERIES.constraints, [...parameters, ...parameters]),
    select(ctx, SQLSERVER_QUERIES.triggers, parameters),
  ]);
  const groups = groupRows(indexRows, (row) => text(row[0]));
  const indexes = assembleIndexes(indexRows).map((index, i) => ({
    ...index,
    definition: sqlServerIndexDefinition(ref, groups[i]),
  }));
  const foreignKeys = assembleForeignKeys(outgoing);
  const keyConstraints = groups.flatMap((group, i): ConstraintInfo[] => {
    const index = indexes[i];
    const clustered = text(group[0][3]);
    if (index.primary)
      return [{ name: index.name, type: "primary", definition: primaryKeyClause("sqlserver", index.columns, undefined, clustered) }];
    if (bool(group[0][8]))
      return [{ name: index.name, type: "unique", definition: uniqueClause("sqlserver", index.columns) }];
    return [];
  });
  return {
    indexes,
    foreignKeys,
    referencedBy: assembleForeignKeys(incoming),
    constraints: [
      ...keyConstraints,
      ...foreignConstraints("sqlserver", foreignKeys),
      ...checks.map((row) => ({
        name: text(row[0]),
        type: text(row[1]) === "check" ? ("check" as const) : ("other" as const),
        definition: text(row[2]),
      })),
    ],
    triggers: groupRows(triggers, (row) => text(row[0])).map((group) => ({
      name: text(group[0][0]),
      timing: text(group[0][1]),
      events: group.map((row) => text(row[2])).filter(Boolean).join(" OR "),
      definition: text(group[0][3]),
    })),
  };
}

async function mysqlConstraintRows(ctx: MetadataContext, ref: ObjectRef): Promise<Row[]> {
  const parameters = [ref.schema, ref.name];
  try {
    return await select(ctx, MYSQL_QUERIES.constraints(ctx.engine === "mariadb"), parameters);
  } catch {
    // MySQL before 8.0.16 has no CHECK_CONSTRAINTS view; a failed SELECT
    // does not affect an open MySQL transaction, so fall back.
    return select(ctx, MYSQL_QUERIES.constraintsWithoutChecks, parameters);
  }
}

/** CREATE TRIGGER text from an information_schema.triggers row (name, timing, event, body). */
export function mysqlTrigger(engine: DatabaseEngine, ref: ObjectRef, row: Row): TriggerInfo {
  const [name, timing, event, body] = row.map((cell) => text(cell));
  return {
    name,
    timing,
    events: event,
    definition:
      "CREATE TRIGGER " + quote(engine, name) + " " + timing + " " + event +
      " ON " + qualified(engine, ref.schema, ref.name) + " FOR EACH ROW " + body,
  };
}

function mysqlConstraints(
  engine: DatabaseEngine,
  rows: readonly Row[],
  columns: readonly ColumnInfo[],
  indexes: readonly IndexInfo[],
  foreignKeys: readonly ForeignKeyInfo[],
): ConstraintInfo[] {
  return rows.flatMap((row): ConstraintInfo[] => {
    const name = text(row[0]);
    const kind = text(row[1]).toUpperCase();
    if (kind === "PRIMARY KEY")
      return [{ name, type: "primary", definition: primaryKeyClause(engine, primaryKeyOf(columns)) }];
    if (kind === "UNIQUE") {
      const index = indexes.find((i) => i.name === name);
      return index ? [{ name, type: "unique", definition: uniqueClause(engine, index.columns) }] : [];
    }
    if (kind === "FOREIGN KEY") return foreignConstraints(engine, foreignKeys.filter((fk) => fk.name === name));
    const clause = optionalText(row[2]);
    return kind === "CHECK" && clause !== null
      ? [{ name, type: "check", definition: "CHECK (" + stripOuterParens(clause) + ")" }]
      : [];
  });
}

async function mysqlStructure(ctx: MetadataContext, ref: ObjectRef, columns: ColumnInfo[]): Promise<Structure> {
  const parameters = [ref.schema, ref.name];
  const [indexRows, outgoing, incoming, constraintRows, triggers] = await Promise.all([
    select(ctx, MYSQL_QUERIES.indexes, parameters),
    select(ctx, MYSQL_QUERIES.foreignKeys, parameters),
    select(ctx, MYSQL_QUERIES.referencedBy, parameters),
    mysqlConstraintRows(ctx, ref),
    select(ctx, MYSQL_QUERIES.triggers, parameters),
  ]);
  const indexes = assembleIndexes(indexRows);
  const foreignKeys = assembleForeignKeys(outgoing);
  return {
    indexes,
    foreignKeys,
    referencedBy: assembleForeignKeys(incoming),
    constraints: mysqlConstraints(ctx.engine, constraintRows, columns, indexes, foreignKeys),
    triggers: triggers.map((row) => mysqlTrigger(ctx.engine, ref, row)),
  };
}

/** SQLite does not name foreign keys; use the declared name or a stable synthetic one. */
function sqliteForeignKeyName(table: string, columns: string[], extras: SqliteTableExtras): string {
  const key = columns.map((c) => c.toLowerCase()).join(",");
  const named = extras.foreignKeyNames.find((fk) => fk.columns.map((c) => c.toLowerCase()).join(",") === key);
  return named?.name ?? "fk_" + table + "_" + columns.join("_");
}

/** Rows: child table, id, seq, parent, from, to, on_update, on_delete. */
function sqliteForeignKeys(
  schema: string,
  rows: readonly Row[],
  extrasOf: (child: string) => SqliteTableExtras,
  parentKey: (table: string) => string[],
): ForeignKeyInfo[] {
  return groupRows(rows, (row) => text(row[0]) + "\u0000" + text(row[1])).map((group) => {
    const first = group[0];
    const table = text(first[0]);
    const columns = group.map((row) => text(row[4]));
    const declared = group.map((row) => optionalText(row[5]));
    const refTable = text(first[3]);
    const onUpdate = normalizeAction(first[6]);
    const onDelete = normalizeAction(first[7]);
    return {
      name: sqliteForeignKeyName(table, columns, extrasOf(table)),
      schema,
      table,
      columns,
      refSchema: schema,
      refTable,
      refColumns: declared.every((c) => c !== null) ? (declared as string[]) : parentKey(refTable),
      ...(onUpdate ? { onUpdate } : {}),
      ...(onDelete ? { onDelete } : {}),
    };
  });
}

async function sqliteParentKeys(ctx: MetadataContext, schema: string, rows: readonly Row[], own: string, ownKey: string[]) {
  const tables = [...new Set(rows.filter((r) => r[5] === null).map((r) => text(r[3])))];
  const keys = new Map<string, string[]>([[own.toLowerCase(), ownKey]]);
  for (const table of tables.filter((t) => !keys.has(t.toLowerCase()))) {
    const pk = await select(ctx, SQLITE_QUERIES.primaryKey, [table, schema]);
    keys.set(table.toLowerCase(), pk.map((row) => text(row[0])));
  }
  return (table: string) => keys.get(table.toLowerCase()) ?? [];
}

async function sqliteStructure(
  ctx: MetadataContext,
  ref: ObjectRef,
  columns: ColumnInfo[],
  extras: SqliteTableExtras,
): Promise<Structure> {
  const schema = ref.schema || "main";
  const from = sqliteSchemaTable(schema);
  const [indexRows, outgoing, incoming, triggers] = await Promise.all([
    select(ctx, SQLITE_QUERIES.indexes(from), [ref.name, schema, schema]),
    select(ctx, SQLITE_QUERIES.foreignKeys, [ref.name, schema]),
    select(ctx, SQLITE_QUERIES.referencedBy(from), [schema, ref.name]),
    select(ctx, SQLITE_QUERIES.triggers(from), [ref.name]),
  ]);
  const primaryKey = primaryKeyOf(columns);
  const outgoingRows = outgoing.map((row) => [ref.name, ...row.slice(0, 7)]);
  const keyOf = await sqliteParentKeys(ctx, schema, outgoingRows, ref.name, primaryKey);
  const childSql = new Map(incoming.map((row) => [text(row[0]).toLowerCase(), optionalText(row[8])]));
  const extrasOf = (table: string) =>
    table.toLowerCase() === ref.name.toLowerCase() ? extras : parseSqliteTable(childSql.get(table.toLowerCase()) ?? null);
  const indexes = assembleIndexes(indexRows);
  const foreignKeys = sqliteForeignKeys(schema, outgoingRows, extrasOf, keyOf);
  const uniques = indexes.filter((i) => i.unique && !i.primary && !i.definition);
  return {
    indexes,
    foreignKeys,
    referencedBy: sqliteForeignKeys(schema, incoming.map((row) => row.slice(0, 8)), extrasOf, (t) =>
      t.toLowerCase() === ref.name.toLowerCase() ? primaryKey : [],
    ),
    constraints: [
      ...(primaryKey.length ? [{ name: "PRIMARY KEY", type: "primary" as const, definition: primaryKeyClause("sqlite", primaryKey) }] : []),
      ...uniques.map((i) => ({ name: i.name, type: "unique" as const, definition: uniqueClause("sqlite", i.columns) })),
      ...foreignConstraints("sqlite", foreignKeys),
      ...extras.checks.map((c) => ({ name: c.name, type: "check" as const, definition: c.definition })),
      ...extras.options.map((o) => ({ name: o, type: "other" as const, definition: o })),
    ],
    triggers: triggers.map((row) => ({
      name: text(row[0]),
      ...sqliteTriggerHeader(text(row[1])),
      definition: text(row[1]),
    })),
  };
}

// Views have no keys or indexes; skip their round trips.
const HAS_KEYS = new Set(["table", "materialized-view"]);

async function structure(
  ctx: MetadataContext,
  ref: ObjectRef,
  columns: ColumnInfo[],
  extras: SqliteTableExtras,
): Promise<Structure> {
  if (!HAS_KEYS.has(ref.kind)) return emptyStructure();
  if (ctx.engine === "postgresql") return pgStructure(ctx, ref);
  if (ctx.engine === "sqlserver") return sqlServerStructure(ctx, ref);
  if (ctx.engine === "sqlite") return sqliteStructure(ctx, ref, columns, extras);
  if (isMysqlLike(ctx.engine)) return mysqlStructure(ctx, ref, columns);
  return emptyStructure();
}

export async function describeTable(ctx: MetadataContext, ref: ObjectRef): Promise<TableDetails> {
  const sqliteSql = ctx.engine === "sqlite" ? await sqliteObjectSql(ctx, ref) : null;
  const extras = parseSqliteTable(sqliteSql);
  const [columns, meta] = await Promise.all([
    ctx.engine === "sqlite" ? sqliteColumns(ctx, ref, extras) : describeColumns(ctx, ref),
    objectRows(ctx, ref.schema, ref.kind, { exact: ref.name }),
  ]);
  const details = await structure(ctx, ref, columns, extras);
  const object = meta[0];
  return {
    ref,
    columns,
    primaryKey: primaryKeyOf(columns),
    ...details,
    comment: object?.comment ?? null,
    ...(object?.rowEstimate !== undefined ? { rowEstimate: object.rowEstimate } : {}),
    ...(object?.sizeBytes !== undefined ? { sizeBytes: object.sizeBytes } : {}),
  };
}
