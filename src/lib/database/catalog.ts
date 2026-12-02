import {
  identifier,
  type Cell,
  type DatabaseEngine,
  type GridTable,
  type Statement,
} from "./gridEdits.ts";
import type { TableDetails } from "./types.ts";

export interface DatabaseObject {
  schema: string;
  name: string;
  kind: string;
  editable: boolean;
}
export interface TableInfo extends GridTable {
  columns: { name: string; type: string; writable: boolean }[];
}
export const pageSize = 100;

export function listObjects(engine: DatabaseEngine, search: string): Statement {
  const pattern =
    "%" +
    search.replaceAll("!", "!!").replaceAll("%", "!%").replaceAll("_", "!_") +
    "%";
  const sources: Record<DatabaseEngine, string> = {
    sqlite:
      "SELECT 'main', name, type, CASE WHEN type='table' AND upper(sql) NOT LIKE 'CREATE VIRTUAL%' THEN 1 ELSE 0 END FROM main.sqlite_schema WHERE type IN ('table','view') AND name NOT GLOB 'sqlite_*' AND name",
    postgresql:
      "SELECT table_schema,table_name,table_type,CASE WHEN table_type='BASE TABLE' THEN 1 ELSE 0 END FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') AND table_name",
    sqlserver:
      "SELECT s.name,o.name,o.type_desc,CASE WHEN o.type='U' THEN 1 ELSE 0 END FROM sys.objects o JOIN sys.schemas s ON s.schema_id=o.schema_id WHERE o.type IN ('U','V') AND o.is_ms_shipped=0 AND o.name",
    mysql: "",
    mariadb: "",
  };
  const mysql =
    "SELECT table_schema,table_name,table_type,CASE WHEN engine='InnoDB' THEN 1 ELSE 0 END FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name";
  const from = sources[engine] || mysql;
  return {
    sql: from + " LIKE ? ESCAPE '!' ORDER BY 1,2",
    parameters: [pattern],
  };
}

export function describeTable(
  engine: DatabaseEngine,
  table: DatabaseObject,
): Statement {
  if (engine === "sqlite") {
    return {
      sql: "SELECT name,type,CASE WHEN hidden=0 THEN 1 ELSE 0 END,pk FROM pragma_table_xinfo(?) WHERE hidden<>1 ORDER BY cid",
      parameters: [table.name],
    };
  }
  const parameters = [table.schema, table.name];
  if (engine === "sqlserver")
    return {
      parameters,
      sql: `SELECT c.name,t.name,
    CASE WHEN c.is_identity=1 OR c.is_computed=1 OR c.generated_always_type<>0 OR t.name IN ('timestamp','rowversion') THEN 0 ELSE 1 END,
    COALESCE(k.key_ordinal,0) FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.user_type_id
    JOIN sys.objects o ON c.object_id=o.object_id JOIN sys.schemas s ON s.schema_id=o.schema_id
    LEFT JOIN (SELECT ic.object_id,ic.column_id,ic.key_ordinal FROM sys.index_columns ic
      JOIN sys.indexes i ON i.object_id=ic.object_id AND i.index_id=ic.index_id WHERE i.is_primary_key=1 AND ic.key_ordinal>0) k
      ON k.object_id=c.object_id AND k.column_id=c.column_id
    WHERE s.name=? AND o.name=? AND c.is_hidden=0 ORDER BY c.column_id`,
    };
  const writable =
    engine === "postgresql"
      ? "CASE WHEN c.is_generated='NEVER' AND c.is_identity='NO' THEN 1 ELSE 0 END"
      : "CASE WHEN UPPER(c.extra) LIKE '%STORED GENERATED%' OR UPPER(c.extra) LIKE '%VIRTUAL GENERATED%' OR UPPER(c.extra) LIKE '%AUTO_INCREMENT%' THEN 0 ELSE 1 END";
  return {
    parameters,
    sql: `SELECT c.column_name,c.data_type,${writable},COALESCE(k.ordinal_position,0)
    FROM information_schema.columns c LEFT JOIN
      (SELECT u.table_schema,u.table_name,u.column_name,u.ordinal_position FROM information_schema.key_column_usage u
       JOIN information_schema.table_constraints t ON t.constraint_name=u.constraint_name AND t.table_schema=u.table_schema
       AND t.table_name=u.table_name WHERE t.constraint_type='PRIMARY KEY') k
    ON k.table_schema=c.table_schema AND k.table_name=c.table_name AND k.column_name=c.column_name
    WHERE c.table_schema=? AND c.table_name=? ORDER BY c.ordinal_position`,
  };
}

export function tableInfo(table: DatabaseObject, rows: Cell[][]): TableInfo {
  return {
    ...table,
    columns: rows.map(([name, type, writable]) => ({
      name: String(name),
      type: String(type),
      writable: table.editable && Number(writable) === 1,
    })),
    primaryKey: rows
      .map((row, i) => ({ index: i, ordinal: Number(row[3]) }))
      .filter((k) => k.ordinal > 0)
      .sort((a, b) => a.ordinal - b.ordinal)
      .map((k) => k.index),
  };
}

/**
 * Grid metadata from describeTable output. Columns stay writable only when
 * the table is `editable`; a primary key with a column missing from the
 * projection yields no key, so rows cannot be addressed by a partial key.
 */
export function tableInfoFromDetails(
  details: TableDetails,
  editable: boolean,
): TableInfo {
  const columns = details.columns.map((column) => ({
    name: column.name,
    type: column.type,
    writable: editable && column.writable,
  }));
  const key = details.primaryKey.map((name) =>
    columns.findIndex((column) => column.name === name),
  );
  return {
    schema: details.ref.schema,
    name: details.ref.name,
    columns,
    primaryKey: key.some((index) => index < 0) ? [] : key,
  };
}

export interface BrowseOptions {
  sort?: number;
  descending?: boolean;
  filterColumn?: number;
  contains?: string;
}
export function pageQuery(
  engine: DatabaseEngine,
  table: TableInfo,
  page: number,
  options: BrowseOptions = {},
): Statement {
  if (!Number.isSafeInteger(page) || page < 0 || page > 1_000_000)
    throw Error("Invalid page");
  const q = (s: string) => identifier(engine, s);
  const columns = table.columns.map((c) => q(c.name));
  const keys = table.primaryKey
    .filter((i) => i !== options.sort)
    .map((i) => columns[i]);
  if (options.sort !== undefined) {
    if (!columns[options.sort]) throw Error("Unknown sort column");
    keys.unshift(
      columns[options.sort] + (options.descending ? " DESC" : " ASC"),
    );
  }
  // Rows without a key are browsable. The database supplies their ordering.
  const order = keys.length
    ? " ORDER BY " + keys.join(",")
    : engine === "sqlserver"
      ? " ORDER BY (SELECT NULL)"
      : "";
  const limit =
    engine === "sqlserver"
      ? " OFFSET ? ROWS FETCH NEXT ? ROWS ONLY"
      : " LIMIT ? OFFSET ?";
  let where = "";
  const parameters: Cell[] = [];
  if (options.contains && options.filterColumn !== undefined) {
    const column = columns[options.filterColumn];
    if (!column) throw Error("Unknown filter column");
    const type =
      engine === "sqlserver"
        ? "nvarchar(max)"
        : engine === "mysql" || engine === "mariadb"
          ? "CHAR"
          : "TEXT";
    where = " WHERE CAST(" + column + " AS " + type + ") LIKE ? ESCAPE '!'";
    parameters.push(
      "%" +
        options.contains
          .replaceAll("!", "!!")
          .replaceAll("%", "!%")
          .replaceAll("_", "!_") +
        "%",
    );
  }
  const offset = BigInt(page * pageSize),
    size = BigInt(pageSize);
  parameters.push(
    ...(engine === "sqlserver" ? [offset, size] : [size, offset]),
  );
  return {
    sql:
      "SELECT " +
      columns.join(",") +
      " FROM " +
      q(table.schema) +
      "." +
      q(table.name) +
      where +
      order +
      limit,
    parameters,
  };
}
