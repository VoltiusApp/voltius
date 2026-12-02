// Column metadata per engine. Generated/computed columns report their
// expression through `defaultValue` as "GENERATED ALWAYS AS (expr) STORED|VIRTUAL"
// so DDL generators (and the SQLite table rebuild) can restore them.
import type {
  ColumnInfo,
  DatabaseEngine,
  MetadataContext,
  ObjectRef,
} from "../types.ts";
import { parseSqliteTable, type SqliteTableExtras } from "./sqlTokens.ts";
import {
  bool,
  generatedClause,
  num,
  optionalText,
  select,
  sqliteSchemaTable,
  stringLiteral,
  stripOuterParens,
  text,
  textOrNull,
  TIMESTAMP_DEFAULT,
  type Row,
} from "./shared.ts";

const PG_COLUMNS = `SELECT a.attname,
  pg_catalog.format_type(a.atttypid, a.atttypmod),
  CASE WHEN a.attnotnull THEN 0 ELSE 1 END,
  CASE WHEN a.attgenerated IN ('s', 'v') THEN 'GENERATED ALWAYS AS (' || pg_catalog.pg_get_expr(d.adbin, d.adrelid) || CASE WHEN a.attgenerated = 's' THEN ') STORED' ELSE ') VIRTUAL' END ELSE pg_catalog.pg_get_expr(d.adbin, d.adrelid) END,
  pg_catalog.col_description(c.oid, a.attnum),
  CASE WHEN co.collname <> 'default' THEN co.collname END,
  COALESCE(array_position(pk.conkey, a.attnum), 0),
  CASE WHEN a.attidentity = 'a' OR a.attgenerated IN ('s', 'v') THEN 0 ELSE 1 END,
  CASE WHEN a.attidentity IN ('a', 'd') OR pg_catalog.pg_get_expr(d.adbin, d.adrelid) LIKE 'nextval(%' THEN 1 ELSE 0 END
FROM pg_catalog.pg_attribute a
JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
LEFT JOIN pg_catalog.pg_collation co ON co.oid = a.attcollation
LEFT JOIN pg_catalog.pg_constraint pk ON pk.conrelid = c.oid AND pk.contype = 'p'
WHERE n.nspname = ? AND c.relname = ? AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY a.attnum`;

const MS_TYPE = `CASE
  WHEN t.name IN ('varchar', 'char', 'varbinary', 'binary') THEN t.name + '(' + CASE WHEN c.max_length = -1 THEN 'max' ELSE CAST(c.max_length AS varchar(10)) END + ')'
  WHEN t.name IN ('nvarchar', 'nchar') THEN t.name + '(' + CASE WHEN c.max_length = -1 THEN 'max' ELSE CAST(c.max_length / 2 AS varchar(10)) END + ')'
  WHEN t.name IN ('decimal', 'numeric') THEN t.name + '(' + CAST(c.precision AS varchar(10)) + ',' + CAST(c.scale AS varchar(10)) + ')'
  WHEN t.name IN ('datetime2', 'time', 'datetimeoffset') THEN t.name + '(' + CAST(c.scale AS varchar(10)) + ')'
  ELSE t.name END`;

const SQLSERVER_COLUMNS = `SELECT c.name,
  ${MS_TYPE},
  CAST(c.is_nullable AS int),
  CASE WHEN cc.definition IS NOT NULL THEN 'GENERATED ALWAYS AS ' + cc.definition + CASE WHEN cc.is_persisted = 1 THEN ' STORED' ELSE ' VIRTUAL' END ELSE dc.definition END,
  CAST(ep.value AS nvarchar(4000)),
  c.collation_name,
  COALESCE(k.key_ordinal, 0),
  CASE WHEN c.is_identity = 1 OR c.is_computed = 1 OR c.generated_always_type <> 0 OR t.name IN ('timestamp', 'rowversion') THEN 0 ELSE 1 END,
  CAST(c.is_identity AS int)
FROM sys.columns c
JOIN sys.objects o ON o.object_id = c.object_id
JOIN sys.schemas s ON s.schema_id = o.schema_id
JOIN sys.types t ON t.user_type_id = c.user_type_id
LEFT JOIN sys.default_constraints dc ON dc.object_id = c.default_object_id
LEFT JOIN sys.computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = c.object_id AND ep.minor_id = c.column_id AND ep.name = N'MS_Description'
LEFT JOIN (SELECT ic.object_id, ic.column_id, ic.key_ordinal FROM sys.index_columns ic JOIN sys.indexes i ON i.object_id = ic.object_id AND i.index_id = ic.index_id WHERE i.is_primary_key = 1) k ON k.object_id = c.object_id AND k.column_id = c.column_id
WHERE s.name = ? AND o.name = ? AND c.is_hidden = 0
ORDER BY c.column_id`;

const MYSQL_COLUMNS = `SELECT c.column_name, c.column_type, CASE WHEN c.is_nullable = 'YES' THEN 1 ELSE 0 END, c.column_default, c.column_comment, c.collation_name, COALESCE(k.ordinal_position, 0), c.extra, c.generation_expression
FROM information_schema.columns c
LEFT JOIN information_schema.key_column_usage k ON k.constraint_name = 'PRIMARY' AND k.table_schema = c.table_schema AND k.table_name = c.table_name AND k.column_name = c.column_name
WHERE c.table_schema = ? AND c.table_name = ?
ORDER BY c.ordinal_position`;

function baseColumn(row: Row): ColumnInfo {
  return {
    name: text(row[0]),
    type: text(row[1]),
    nullable: bool(row[2]),
    defaultValue: textOrNull(row[3]),
    comment: optionalText(row[4]),
    collation: optionalText(row[5]),
    primaryKeyOrdinal: num(row[6]) ?? 0,
    writable: bool(row[7]),
    autoIncrement: bool(row[8]),
  };
}

const NUMERIC_TYPE = /^(tinyint|smallint|mediumint|int|integer|bigint|decimal|numeric|float|double|real|bit|year|bool|boolean)\b/i;
const NUMBER = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i;

/**
 * MySQL reports literal defaults unquoted and expression defaults without
 * their parentheses; turn both back into DDL. MariaDB already reports SQL.
 */
export function mysqlDefault(
  engine: DatabaseEngine,
  value: string | null,
  extra: string,
  type: string,
): string | null {
  if (value === null) return null;
  if (engine === "mariadb") return value === "NULL" ? null : value;
  if (TIMESTAMP_DEFAULT.test(value)) return value;
  if (/DEFAULT_GENERATED/i.test(extra)) return "(" + value + ")";
  if (NUMERIC_TYPE.test(type) && NUMBER.test(value)) return value;
  if (/^b'[01]*'$/i.test(value)) return value;
  return stringLiteral(engine, value);
}

function mysqlColumn(engine: DatabaseEngine, row: Row): ColumnInfo {
  const extra = text(row[7]);
  const type = text(row[1]);
  const generated = /\b(VIRTUAL|STORED|PERSISTENT) GENERATED\b/i.exec(extra);
  const autoIncrement = /auto_increment/i.test(extra);
  return {
    ...baseColumn(row),
    defaultValue: generated
      ? generatedClause(text(row[8]), generated[1].toUpperCase() !== "VIRTUAL")
      : mysqlDefault(engine, textOrNull(row[3]), extra, type),
    writable: !generated && !autoIncrement,
    autoIncrement,
  };
}

function sqlServerColumn(row: Row): ColumnInfo {
  const column = baseColumn(row);
  const value = column.defaultValue;
  return {
    ...column,
    defaultValue: value === null || value.startsWith("GENERATED ") ? value : stripOuterParens(value),
  };
}

/** CREATE statement of a SQLite table or view (null when unknown). */
export async function sqliteObjectSql(ctx: MetadataContext, ref: ObjectRef): Promise<string | null> {
  const rows = await select(
    ctx,
    "SELECT sql FROM " + sqliteSchemaTable(ref.schema) + " WHERE name = ? AND type IN ('table', 'view')",
    [ref.name],
  );
  return rows.length ? textOrNull(rows[0][0]) : null;
}

/** SQLite columns; `extras` comes from the parsed CREATE TABLE text. */
export async function sqliteColumns(
  ctx: MetadataContext,
  ref: ObjectRef,
  extras: SqliteTableExtras,
): Promise<ColumnInfo[]> {
  const rows = await select(
    ctx,
    'SELECT name, type, CASE WHEN "notnull" = 0 THEN 1 ELSE 0 END, dflt_value, pk, hidden FROM pragma_table_xinfo(?, ?) WHERE hidden <> 1 ORDER BY cid',
    [ref.name, ref.schema || "main"],
  );
  return rows.map((row) => {
    const name = text(row[0]);
    const extra = extras.columns.find((c) => c.name.toLowerCase() === name.toLowerCase());
    const hidden = num(row[5]) ?? 0;
    const generated =
      hidden >= 2 && extra?.generated
        ? generatedClause(extra.generated.expression, extra.generated.stored)
        : null;
    return {
      name,
      type: text(row[1]),
      nullable: bool(row[2]),
      defaultValue: hidden >= 2 ? generated : textOrNull(row[3]),
      comment: null,
      collation: extra?.collation ?? null,
      primaryKeyOrdinal: num(row[4]) ?? 0,
      writable: hidden === 0,
      autoIncrement: extra?.autoIncrement ?? false,
    };
  });
}

export async function describeColumns(
  ctx: MetadataContext,
  ref: ObjectRef,
): Promise<ColumnInfo[]> {
  const parameters = [ref.schema, ref.name];
  switch (ctx.engine) {
    case "postgresql":
      return (await select(ctx, PG_COLUMNS, parameters)).map(baseColumn);
    case "sqlserver":
      return (await select(ctx, SQLSERVER_COLUMNS, parameters)).map(sqlServerColumn);
    case "sqlite":
      return sqliteColumns(ctx, ref, parseSqliteTable(await sqliteObjectSql(ctx, ref)));
    default: {
      const engine = ctx.engine;
      return (await select(ctx, MYSQL_COLUMNS, parameters)).map((row) => mysqlColumn(engine, row));
    }
  }
}
