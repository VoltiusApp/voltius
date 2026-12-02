// Catalog lists: databases, schemas, objects per kind, completion columns and
// the command-palette search.
import type {
  CatalogHit,
  DatabaseEngine,
  DbObject,
  MetadataContext,
  ObjectKind,
  SchemaInfo,
} from "../types.ts";
import {
  bool,
  CATALOG_MAX_ROWS,
  isMysqlLike,
  jsonStrings,
  likePattern,
  MYSQL_USER_DATABASES,
  mysqlScope,
  nameCondition,
  optionalText,
  pgUserSchema,
  select,
  sqliteSchemaTable,
  stat,
  text,
  type NameFilter,
  type Row,
} from "./shared.ts";

const KINDS: Record<DatabaseEngine, ObjectKind[]> = {
  postgresql: ["table", "view", "materialized-view", "function", "procedure", "trigger", "sequence"],
  sqlserver: ["table", "view", "function", "procedure", "trigger", "sequence"],
  mysql: ["table", "view", "function", "procedure", "trigger"],
  mariadb: ["table", "view", "function", "procedure", "trigger", "sequence"],
  sqlite: ["table", "view", "trigger"],
};

export function supportedKinds(engine: DatabaseEngine): ObjectKind[] {
  return [...KINDS[engine]];
}


export async function listDatabases(ctx: MetadataContext): Promise<string[]> {
  const sql: Record<Exclude<DatabaseEngine, "sqlite">, string> = {
    postgresql:
      "SELECT datname FROM pg_catalog.pg_database WHERE datallowconn AND NOT datistemplate AND has_database_privilege(datname, 'CONNECT') ORDER BY datname",
    sqlserver:
      "SELECT name FROM sys.databases WHERE state = 0 AND HAS_DBACCESS(name) = 1 ORDER BY name",
    mysql: "SELECT schema_name FROM information_schema.schemata ORDER BY schema_name",
    mariadb: "SELECT schema_name FROM information_schema.schemata ORDER BY schema_name",
  };
  if (ctx.engine === "sqlite") return ["main"];
  return (await select(ctx, sql[ctx.engine])).map((row) => text(row[0]));
}

function withDefault(schemas: SchemaInfo[], fallback: string): SchemaInfo[] {
  if (schemas.some((s) => s.isDefault) || !schemas.length) return schemas;
  const index = Math.max(0, schemas.findIndex((s) => s.name === fallback));
  return schemas.map((s, i) => ({ ...s, isDefault: i === index }));
}

export async function listSchemas(ctx: MetadataContext): Promise<SchemaInfo[]> {
  const queries: Record<DatabaseEngine, string> = {
    postgresql:
      "SELECT n.nspname, CASE WHEN n.nspname = current_schema() THEN 1 ELSE 0 END FROM pg_catalog.pg_namespace n WHERE " +
      pgUserSchema("n.nspname") +
      " AND has_schema_privilege(n.oid, 'USAGE') ORDER BY n.nspname",
    sqlserver:
      "SELECT s.name, CASE WHEN s.name = SCHEMA_NAME() THEN 1 ELSE 0 END FROM sys.schemas s WHERE s.schema_id NOT IN (2, 3, 4) AND s.schema_id < 16384 ORDER BY s.name",
    mysql:
      "SELECT schema_name, CASE WHEN schema_name = DATABASE() THEN 1 ELSE 0 END FROM information_schema.schemata WHERE schema_name = DATABASE() OR (DATABASE() IS NULL AND schema_name" +
      MYSQL_USER_DATABASES +
      ") ORDER BY schema_name",
    mariadb: "",
    sqlite:
      "SELECT name, CASE WHEN name = 'main' THEN 1 ELSE 0 END FROM pragma_database_list WHERE name <> 'temp' ORDER BY seq",
  };
  const sql = queries[ctx.engine] || queries.mysql;
  const schemas = (await select(ctx, sql)).map((row) => ({
    name: text(row[0]),
    isDefault: bool(row[1]),
  }));
  const fallback = ctx.engine === "postgresql" ? "public" : ctx.engine === "sqlserver" ? "dbo" : "main";
  return withDefault(schemas, fallback);
}

// Every object query returns: name, comment, row estimate, size, editable, parent.
// The schema is the first parameter unless `schemaInFrom` (SQLite names it in FROM).
type ObjectQuery = { sql: string; nameColumn: string; tail: string; schemaInFrom?: boolean };

function pgQuery(kind: ObjectKind): ObjectQuery | null {
  const relkinds: Partial<Record<ObjectKind, string>> = {
    table: "'r','p','f'",
    view: "'v'",
    "materialized-view": "'m'",
    sequence: "'S'",
  };
  const from =
    " FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ?";
  if (relkinds[kind])
    return {
      sql:
        "SELECT c.relname, obj_description(c.oid, 'pg_class'), CASE WHEN c.relkind IN ('r','m','p') AND c.reltuples >= 0 THEN c.reltuples::bigint END, CASE WHEN c.relkind IN ('r','m') THEN pg_catalog.pg_total_relation_size(c.oid) END, CASE WHEN c.relkind IN ('r','p','f') THEN 1 ELSE 0 END, NULL" +
        from +
        " AND c.relkind IN (" +
        relkinds[kind] +
        ")",
      nameColumn: "c.relname",
      tail: " ORDER BY c.relname",
    };
  if (kind === "function" || kind === "procedure")
    return {
      sql:
        "SELECT p.proname, MAX(obj_description(p.oid, 'pg_proc')), NULL, NULL, 0, NULL FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = ? AND p.prokind = '" +
        (kind === "function" ? "f" : "p") +
        "'",
      nameColumn: "p.proname",
      tail: " GROUP BY p.proname ORDER BY p.proname",
    };
  if (kind === "trigger")
    return {
      sql:
        "SELECT t.tgname, obj_description(t.oid, 'pg_trigger'), NULL, NULL, 0, c.relname FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ? AND NOT t.tgisinternal",
      nameColumn: "t.tgname",
      tail: " ORDER BY t.tgname, c.relname",
    };
  return null;
}

const MS_DESCRIPTION =
  " LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.minor_id = 0 AND ep.name = N'MS_Description' AND ep.major_id = ";

function sqlServerQuery(kind: ObjectKind): ObjectQuery | null {
  if (kind === "table")
    return {
      sql:
        "SELECT t.name, CAST(ep.value AS nvarchar(4000)), (SELECT SUM(p.rows) FROM sys.partitions p WHERE p.object_id = t.object_id AND p.index_id IN (0, 1)), (SELECT SUM(a.total_pages) FROM sys.partitions p JOIN sys.allocation_units a ON a.container_id = p.partition_id WHERE p.object_id = t.object_id) * 8192, CASE WHEN t.temporal_type = 1 THEN 0 ELSE 1 END, NULL FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id" +
        MS_DESCRIPTION +
        "t.object_id WHERE s.name = ? AND t.is_ms_shipped = 0",
      nameColumn: "t.name",
      tail: " ORDER BY t.name",
    };
  if (kind === "trigger")
    return {
      sql:
        "SELECT tr.name, CAST(ep.value AS nvarchar(4000)), NULL, NULL, 0, o.name FROM sys.triggers tr JOIN sys.objects o ON o.object_id = tr.parent_id JOIN sys.schemas s ON s.schema_id = o.schema_id" +
        MS_DESCRIPTION +
        "tr.object_id WHERE s.name = ? AND tr.parent_class = 1",
      nameColumn: "tr.name",
      tail: " ORDER BY tr.name, o.name",
    };
  const types: Partial<Record<ObjectKind, string>> = {
    view: "'V'",
    function: "'FN','IF','TF','FS','FT'",
    procedure: "'P','PC'",
    sequence: "'SO'",
  };
  if (!types[kind]) return null;
  return {
    sql:
      "SELECT o.name, CAST(ep.value AS nvarchar(4000)), NULL, NULL, 0, NULL FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id" +
      MS_DESCRIPTION +
      "o.object_id WHERE s.name = ? AND o.is_ms_shipped = 0 AND o.type IN (" +
      types[kind] +
      ")",
    nameColumn: "o.name",
    tail: " ORDER BY o.name",
  };
}

function mysqlQuery(engine: DatabaseEngine, kind: ObjectKind): ObjectQuery | null {
  const tableTypes: Partial<Record<ObjectKind, string>> = {
    table: "'BASE TABLE','SYSTEM VERSIONED'",
    view: "'VIEW'",
    sequence: engine === "mariadb" ? "'SEQUENCE'" : undefined,
  };
  if (tableTypes[kind])
    return {
      sql:
        "SELECT table_name, CASE WHEN table_type = 'VIEW' THEN NULL ELSE table_comment END, table_rows, data_length + index_length, CASE WHEN table_type <> 'VIEW' AND UPPER(engine) = 'INNODB' THEN 1 ELSE 0 END, NULL FROM information_schema.tables WHERE table_schema = ? AND table_type IN (" +
        tableTypes[kind] +
        ")",
      nameColumn: "table_name",
      tail: " ORDER BY table_name",
    };
  if (kind === "function" || kind === "procedure")
    return {
      sql:
        "SELECT routine_name, routine_comment, NULL, NULL, 0, NULL FROM information_schema.routines WHERE routine_schema = ? AND routine_type = '" +
        kind.toUpperCase() +
        "'",
      nameColumn: "routine_name",
      tail: " ORDER BY routine_name",
    };
  if (kind === "trigger")
    return {
      sql: "SELECT trigger_name, NULL, NULL, NULL, 0, event_object_table FROM information_schema.triggers WHERE trigger_schema = ?",
      nameColumn: "trigger_name",
      tail: " ORDER BY trigger_name",
    };
  return null;
}

function sqliteQuery(schema: string, kind: ObjectKind): ObjectQuery | null {
  if (kind !== "table" && kind !== "view" && kind !== "trigger") return null;
  return {
    sql:
      "SELECT name, NULL, NULL, NULL, CASE WHEN type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%' THEN 1 ELSE 0 END, CASE WHEN type = 'trigger' THEN tbl_name END FROM " +
      sqliteSchemaTable(schema) +
      " WHERE type = '" +
      kind +
      "' AND name NOT LIKE 'sqlite!_%' ESCAPE '!'",
    nameColumn: "name",
    tail: " ORDER BY name",
    schemaInFrom: true,
  };
}

function objectQuery(engine: DatabaseEngine, schema: string, kind: ObjectKind) {
  if (engine === "postgresql") return pgQuery(kind);
  if (engine === "sqlserver") return sqlServerQuery(kind);
  if (engine === "sqlite") return sqliteQuery(schema, kind);
  return mysqlQuery(engine, kind);
}

function toObject(schema: string, kind: ObjectKind, row: Row): DbObject {
  const object: DbObject = { schema, name: text(row[0]), kind, editable: bool(row[4]) };
  const comment = optionalText(row[1]);
  const rows = stat(row[2]);
  const size = stat(row[3]);
  const parent = optionalText(row[5]);
  return {
    ...object,
    ...(comment !== null ? { comment } : {}),
    ...(rows !== undefined ? { rowEstimate: rows } : {}),
    ...(size !== undefined ? { sizeBytes: size } : {}),
    ...(parent !== null ? { parent } : {}),
  };
}

/** Objects of one kind, optionally filtered by name. Shared with describeTable. */
export async function objectRows(
  ctx: MetadataContext,
  schema: string,
  kind: ObjectKind,
  filter: NameFilter,
): Promise<DbObject[]> {
  const query = objectQuery(ctx.engine, schema, kind);
  if (!query) return [];
  const condition = nameCondition(ctx.engine, query.nameColumn, filter);
  const rows = await select(ctx, query.sql + condition.sql + query.tail, [
    ...(query.schemaInFrom ? [] : [schema]),
    ...condition.parameters,
  ]);
  return rows.map((row) => toObject(schema, kind, row));
}

export function listObjects(
  ctx: MetadataContext,
  schema: string,
  kind: ObjectKind,
  search?: string,
): Promise<DbObject[]> {
  return objectRows(ctx, schema, kind, { search });
}

function clampLimit(limit: number | undefined, fallback: number, max: number): number {
  const value = limit === undefined || !Number.isFinite(limit) ? fallback : Math.floor(limit);
  return Math.min(Math.max(1, value), max);
}

const ALL_COLUMNS: Record<Exclude<DatabaseEngine, "mariadb">, string> = {
  postgresql:
    "SELECT n.nspname, c.relname, (SELECT json_agg(a.attname ORDER BY a.attnum) FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped)::text FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r','p','f','v','m') AND " +
    pgUserSchema("n.nspname") +
    " AND has_schema_privilege(n.oid, 'USAGE') ORDER BY n.nspname, c.relname LIMIT ?",
  sqlserver:
    "SELECT TOP (?) s.name, o.name, (SELECT c.name AS n FROM sys.columns c WHERE c.object_id = o.object_id ORDER BY c.column_id FOR JSON PATH) FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id WHERE o.type IN ('U', 'V') AND o.is_ms_shipped = 0 ORDER BY s.name, o.name",
  mysql:
    "SELECT c.table_schema, c.table_name, JSON_ARRAYAGG(c.column_name) FROM information_schema.columns c WHERE " +
    mysqlScope("c.table_schema") +
    " GROUP BY c.table_schema, c.table_name ORDER BY c.table_schema, c.table_name LIMIT ?",
  sqlite:
    "SELECT 'main', m.name, json_group_array(p.name) FROM main.sqlite_schema m JOIN pragma_table_info(m.name, 'main') p WHERE m.type IN ('table', 'view') AND m.name NOT LIKE 'sqlite!_%' ESCAPE '!' GROUP BY m.name ORDER BY m.name LIMIT ?",
};

export async function allColumns(
  ctx: MetadataContext,
  limit?: number,
): Promise<Record<string, string[]>> {
  const max = clampLimit(limit, 2000, CATALOG_MAX_ROWS);
  const sql = ALL_COLUMNS[ctx.engine === "mariadb" ? "mysql" : ctx.engine];
  const rows = await select(ctx, sql, [BigInt(max)], max);
  const result: Record<string, string[]> = {};
  for (const row of rows) result[text(row[0]) + "." + text(row[1])] = jsonStrings(row[2]);
  return result;
}

// Search queries return: schema, name, kind, editable[, column].
function searchSql(engine: DatabaseEngine, columns: boolean): string {
  const pgKind =
    "CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized-view' WHEN 'S' THEN 'sequence' ELSE 'table' END";
  const pgFrom =
    " FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE " +
    pgUserSchema("n.nspname");
  const msKind =
    "CASE o.type WHEN 'U' THEN 'table' WHEN 'V' THEN 'view' WHEN 'SO' THEN 'sequence' WHEN 'P' THEN 'procedure' WHEN 'PC' THEN 'procedure' ELSE 'function' END";
  const msFrom =
    " FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id WHERE o.is_ms_shipped = 0";
  // CONVERT keeps UNION branches on one collation (information_schema mixes them).
  const myObjects =
    "SELECT CONVERT(table_schema USING utf8mb4) AS s, CONVERT(table_name USING utf8mb4) AS n, CASE WHEN table_type = 'VIEW' THEN 'view' WHEN table_type = 'SEQUENCE' THEN 'sequence' ELSE 'table' END AS k, CASE WHEN table_type <> 'VIEW' AND UPPER(engine) = 'INNODB' THEN 1 ELSE 0 END AS e FROM information_schema.tables WHERE " +
    mysqlScope("table_schema") +
    " AND LOWER(table_name) LIKE ? ESCAPE '!' UNION ALL SELECT CONVERT(routine_schema USING utf8mb4), CONVERT(routine_name USING utf8mb4), LOWER(routine_type), 0 FROM information_schema.routines WHERE " +
    mysqlScope("routine_schema") +
    " AND LOWER(routine_name) LIKE ? ESCAPE '!'";
  const queries: Record<Exclude<DatabaseEngine, "mariadb">, [string, string]> = {
    postgresql: [
      "SELECT n.nspname AS s, c.relname AS n, " + pgKind + " AS k, CASE WHEN c.relkind IN ('r','p','f') THEN 1 ELSE 0 END AS e" + pgFrom +
        " AND c.relkind IN ('r','p','f','v','m','S') AND lower(c.relname) LIKE ? ESCAPE '!' UNION SELECT n.nspname, p.proname, CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END, 0 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE " +
        pgUserSchema("n.nspname") + " AND p.prokind IN ('f','p') AND lower(p.proname) LIKE ? ESCAPE '!'",
      "SELECT n.nspname AS s, c.relname AS n, " + pgKind + " AS k, CASE WHEN c.relkind IN ('r','p','f') THEN 1 ELSE 0 END AS e, a.attname AS col FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid = a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE " +
        pgUserSchema("n.nspname") + " AND c.relkind IN ('r','p','f','v','m') AND a.attnum > 0 AND NOT a.attisdropped AND lower(a.attname) LIKE ? ESCAPE '!'",
    ],
    sqlserver: [
      "SELECT s.name AS s, o.name AS n, " + msKind + " AS k, CASE WHEN o.type = 'U' THEN 1 ELSE 0 END AS e" + msFrom +
        " AND o.type IN ('U','V','P','PC','FN','IF','TF','FS','FT','SO') AND LOWER(o.name) LIKE ? ESCAPE '!'",
      "SELECT s.name AS s, o.name AS n, " + msKind + " AS k, CASE WHEN o.type = 'U' THEN 1 ELSE 0 END AS e, c.name AS col" + msFrom.replace(" WHERE", " JOIN sys.columns c ON c.object_id = o.object_id WHERE") +
        " AND o.type IN ('U','V') AND LOWER(c.name) LIKE ? ESCAPE '!'",
    ],
    mysql: [
      myObjects,
      "SELECT c.table_schema AS s, c.table_name AS n, CASE WHEN t.table_type = 'VIEW' THEN 'view' ELSE 'table' END AS k, CASE WHEN t.table_type <> 'VIEW' AND UPPER(t.engine) = 'INNODB' THEN 1 ELSE 0 END AS e, c.column_name AS col FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name WHERE " +
        mysqlScope("c.table_schema") + " AND LOWER(c.column_name) LIKE ? ESCAPE '!'",
    ],
    sqlite: [
      "SELECT 'main' AS s, name AS n, type AS k, CASE WHEN type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%' THEN 1 ELSE 0 END AS e FROM main.sqlite_schema WHERE type IN ('table','view','trigger') AND name NOT LIKE 'sqlite!_%' ESCAPE '!' AND LOWER(name) LIKE ? ESCAPE '!'",
      "SELECT 'main' AS s, m.name AS n, m.type AS k, CASE WHEN m.type = 'table' AND m.sql NOT LIKE 'CREATE VIRTUAL%' THEN 1 ELSE 0 END AS e, p.name AS col FROM main.sqlite_schema m JOIN pragma_table_info(m.name, 'main') p WHERE m.type IN ('table','view') AND m.name NOT LIKE 'sqlite!_%' ESCAPE '!' AND LOWER(p.name) LIKE ? ESCAPE '!'",
    ],
  };
  return queries[isMysqlLike(engine) ? "mysql" : (engine as Exclude<DatabaseEngine, "mariadb">)][columns ? 1 : 0];
}

/** Ranks prefix matches first, then shorter names. */
function ranked(engine: DatabaseEngine, inner: string, nameColumn: string): string {
  const length = engine === "sqlserver" ? "LEN" : "LENGTH";
  const order =
    " ORDER BY CASE WHEN LOWER(x." + nameColumn + ") LIKE ? ESCAPE '!' THEN 0 ELSE 1 END, " +
    length + "(x." + nameColumn + "), x." + nameColumn + (nameColumn === "n" ? "" : ", x.n");
  return engine === "sqlserver"
    ? "SELECT TOP (?) * FROM (" + inner + ") x" + order
    : "SELECT * FROM (" + inner + ") x" + order + " LIMIT ?";
}

const KIND_NAMES = new Set<string>(["table", "view", "materialized-view", "function", "procedure", "trigger", "sequence"]);

function hitFrom(row: Row, column: boolean): CatalogHit | null {
  const kind = text(row[2]);
  if (!KIND_NAMES.has(kind)) return null;
  const object: DbObject = {
    schema: text(row[0]),
    name: text(row[1]),
    kind: kind as ObjectKind,
    editable: bool(row[3]),
  };
  return column ? { object, column: text(row[4]) } : { object };
}

export async function searchCatalog(
  ctx: MetadataContext,
  term: string,
  limit?: number,
): Promise<CatalogHit[]> {
  const search = term.trim();
  if (!search) return [];
  const max = clampLimit(limit, 50, 500);
  const pattern = likePattern(ctx.engine, search);
  const prefix = pattern.slice(1);
  const run = async (columns: boolean) => {
    const inner = searchSql(ctx.engine, columns);
    const likes = inner.split("LIKE ?").length - 1;
    const filters = Array.from({ length: likes }, () => pattern);
    const sql = ranked(ctx.engine, inner, columns ? "col" : "n");
    const parameters =
      ctx.engine === "sqlserver"
        ? [BigInt(max), ...filters, prefix]
        : [...filters, prefix, BigInt(max)];
    const rows = await select(ctx, sql, parameters, max);
    return rows.map((row) => hitFrom(row, columns)).filter((hit): hit is CatalogHit => hit !== null);
  };
  const objects = await run(false);
  const columns = objects.length >= max ? [] : await run(true);
  return [...objects, ...columns].slice(0, max);
}
