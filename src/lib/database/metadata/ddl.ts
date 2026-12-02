// CREATE statements for any object. Server-side definitions are used where
// the engine keeps them (views, routines, triggers, MySQL SHOW CREATE,
// SQLite sqlite_schema); PostgreSQL and SQL Server tables are generated from
// their metadata.
import type {
  DatabaseEngine,
  MetadataContext,
  ObjectRef,
  ResultSet,
  TableDetails,
} from "../types.ts";
import {
  columnFromInfo,
  columnSql,
  commentStatements,
  createTableSql,
  type ModelColumn,
} from "./ddlParts.ts";
import { describeTable, mysqlTrigger } from "./describe.ts";
import { MYSQL_QUERIES } from "./describeQueries.ts";
import {
  bool,
  isMysqlLike,
  qualified,
  quote,
  select,
  selectSet,
  sqliteSchemaTable,
  stringLiteral,
  text,
  textOrNull,
} from "./shared.ts";

function notFound(ref: ObjectRef): Error {
  return new Error("The " + ref.kind + " " + ref.schema + "." + ref.name + " was not found");
}

/** Joins statements with ";" (T-SQL: "GO" batches). */
function script(engine: DatabaseEngine, statements: readonly string[]): string {
  const clean = statements.map((s) => s.trim()).filter(Boolean);
  if (engine === "sqlserver") return clean.join("\nGO\n\n") + "\nGO\n";
  return clean.map((s) => (s.endsWith(";") || s.startsWith("DELIMITER") ? s : s + ";")).join("\n\n") + "\n";
}

const PG_RELATION =
  " FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ? AND c.relname = ?";

/** Constraint clauses, secondary indexes, comments and triggers of a table. */
function tableParts(engine: DatabaseEngine, details: TableDetails, columns: ModelColumn[]) {
  const { schema, name } = details.ref;
  const constraintNames = new Set(details.constraints.map((c) => c.name));
  const constraints = details.constraints
    .filter((c) => c.type !== "other")
    .map((c) => "CONSTRAINT " + quote(engine, c.name) + " " + c.definition);
  return {
    items: [...columns.map((c) => columnSql(engine, c, false, true)), ...constraints],
    after: [
      ...details.indexes.filter((i) => !constraintNames.has(i.name) && i.definition).map((i) => i.definition as string),
      ...commentStatements(engine, schema, name, null, details.comment),
      ...details.columns.flatMap((c) => (c.comment ? commentStatements(engine, schema, name, c.name, c.comment) : [])),
      ...details.triggers.map((t) => t.definition),
    ].filter(Boolean),
  };
}

async function pgTableDdl(ctx: MetadataContext, ref: ObjectRef): Promise<string> {
  const [details, extra] = await Promise.all([
    describeTable(ctx, ref),
    select(ctx, "SELECT pg_catalog.pg_get_partkeydef(c.oid), c.relpersistence::text" + PG_RELATION, [ref.schema, ref.name]),
  ]);
  if (!extra.length) throw notFound(ref);
  const columns = details.columns.map((c) => columnFromInfo("postgresql", c));
  const { items, after } = tableParts("postgresql", details, columns);
  const partition = textOrNull(extra[0][0]);
  const create = createTableSql("postgresql", ref.schema, ref.name, items, partition ? " PARTITION BY " + partition : "");
  const head = text(extra[0][1]) === "u" ? create.replace("CREATE TABLE", "CREATE UNLOGGED TABLE") : create;
  return script("postgresql", [head, ...after]);
}

async function pgSequenceDdl(ctx: MetadataContext, ref: ObjectRef): Promise<string> {
  const rows = await select(
    ctx,
    "SELECT pg_catalog.format_type(s.seqtypid, NULL), s.seqincrement, s.seqmin, s.seqmax, s.seqstart, s.seqcache, CASE WHEN s.seqcycle THEN 1 ELSE 0 END FROM pg_catalog.pg_sequence s JOIN pg_catalog.pg_class c ON c.oid = s.seqrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ? AND c.relname = ?",
    [ref.schema, ref.name],
  );
  if (!rows.length) throw notFound(ref);
  const [type, increment, min, max, start, cache, cycle] = rows[0];
  return script("postgresql", [
    "CREATE SEQUENCE " + qualified("postgresql", ref.schema, ref.name) +
      " AS " + text(type) +
      " INCREMENT BY " + text(increment) +
      " MINVALUE " + text(min) +
      " MAXVALUE " + text(max) +
      " START WITH " + text(start) +
      " CACHE " + text(cache) +
      (bool(cycle) ? " CYCLE" : " NO CYCLE"),
  ]);
}

const PG_SOURCES: Partial<Record<ObjectRef["kind"], string>> = {
  view: "SELECT 'CREATE OR REPLACE VIEW ' || pg_catalog.quote_ident(n.nspname) || '.' || pg_catalog.quote_ident(c.relname) || E' AS\\n' || pg_catalog.pg_get_viewdef(c.oid, true)" + PG_RELATION + " AND c.relkind = 'v'",
  "materialized-view": "SELECT 'CREATE MATERIALIZED VIEW ' || pg_catalog.quote_ident(n.nspname) || '.' || pg_catalog.quote_ident(c.relname) || E' AS\\n' || pg_catalog.pg_get_viewdef(c.oid, true)" + PG_RELATION + " AND c.relkind = 'm'",
  function: "SELECT pg_catalog.pg_get_functiondef(p.oid) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = ? AND p.proname = ? AND p.prokind = 'f' ORDER BY p.oid",
  procedure: "SELECT pg_catalog.pg_get_functiondef(p.oid) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = ? AND p.proname = ? AND p.prokind = 'p' ORDER BY p.oid",
  trigger: "SELECT pg_catalog.pg_get_triggerdef(t.oid, true) FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ? AND t.tgname = ? AND NOT t.tgisinternal ORDER BY c.relname",
};

async function pgDdl(ctx: MetadataContext, ref: ObjectRef): Promise<string> {
  if (ref.kind === "table") return pgTableDdl(ctx, ref);
  if (ref.kind === "sequence") return pgSequenceDdl(ctx, ref);
  const sql = PG_SOURCES[ref.kind];
  if (!sql) throw notFound(ref);
  const rows = await select(ctx, sql, [ref.schema, ref.name]);
  if (!rows.length) throw notFound(ref);
  const statements = rows.map((row) => text(row[0]).trim().replace(/;$/, ""));
  if (ref.kind !== "view" && ref.kind !== "materialized-view") return script("postgresql", statements);
  const details = await describeTable(ctx, ref);
  const target = ref.kind === "view" ? "VIEW " : "MATERIALIZED VIEW ";
  const comment =
    details.comment === null
      ? []
      : ["COMMENT ON " + target + qualified("postgresql", ref.schema, ref.name) + " IS " + stringLiteral("postgresql", details.comment)];
  const indexes = details.indexes.map((i) => i.definition ?? "");
  return script("postgresql", [...statements, ...indexes, ...comment]);
}

const SQLSERVER_MODULES: Partial<Record<ObjectRef["kind"], string>> = {
  view: "'V'",
  function: "'FN','IF','TF','FS','FT'",
  procedure: "'P','PC'",
  trigger: "'TR'",
};

async function sqlServerTableDdl(ctx: MetadataContext, ref: ObjectRef): Promise<string> {
  const [details, identities] = await Promise.all([
    describeTable(ctx, ref),
    select(
      ctx,
      "SELECT c.name, CAST(ic.seed_value AS nvarchar(64)), CAST(ic.increment_value AS nvarchar(64)) FROM sys.identity_columns ic JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id JOIN sys.objects o ON o.object_id = ic.object_id JOIN sys.schemas s ON s.schema_id = o.schema_id WHERE s.name = ? AND o.name = ?",
      [ref.schema, ref.name],
    ),
  ]);
  if (!details.columns.length) throw notFound(ref);
  const seeds = new Map(identities.map((row) => [text(row[0]), "IDENTITY(" + text(row[1]) + "," + text(row[2]) + ")"]));
  const columns = details.columns.map((c) => {
    const identity = seeds.get(c.name);
    return { ...columnFromInfo("sqlserver", c), ...(identity ? { identity } : {}) };
  });
  const { items, after } = tableParts("sqlserver", details, columns);
  return script("sqlserver", [createTableSql("sqlserver", ref.schema, ref.name, items), ...after]);
}

async function sqlServerSequenceDdl(ctx: MetadataContext, ref: ObjectRef): Promise<string> {
  const rows = await select(
    ctx,
    "SELECT TYPE_NAME(sq.user_type_id), CAST(sq.start_value AS nvarchar(64)), CAST(sq.increment AS nvarchar(64)), CAST(sq.minimum_value AS nvarchar(64)), CAST(sq.maximum_value AS nvarchar(64)), CAST(sq.is_cycling AS int), CAST(sq.is_cached AS int), sq.cache_size FROM sys.sequences sq JOIN sys.schemas s ON s.schema_id = sq.schema_id WHERE s.name = ? AND sq.name = ?",
    [ref.schema, ref.name],
  );
  if (!rows.length) throw notFound(ref);
  const [type, start, increment, min, max, cycling, cached, cacheSize] = rows[0];
  const cache = !bool(cached) ? " NO CACHE" : textOrNull(cacheSize) ? " CACHE " + text(cacheSize) : " CACHE";
  return script("sqlserver", [
    "CREATE SEQUENCE " + qualified("sqlserver", ref.schema, ref.name) +
      " AS " + text(type) +
      " START WITH " + text(start) +
      " INCREMENT BY " + text(increment) +
      " MINVALUE " + text(min) +
      " MAXVALUE " + text(max) +
      (bool(cycling) ? " CYCLE" : " NO CYCLE") +
      cache,
  ]);
}

async function sqlServerDdl(ctx: MetadataContext, ref: ObjectRef): Promise<string> {
  if (ref.kind === "table") return sqlServerTableDdl(ctx, ref);
  if (ref.kind === "sequence") return sqlServerSequenceDdl(ctx, ref);
  const types = SQLSERVER_MODULES[ref.kind];
  if (!types) throw notFound(ref);
  const rows = await select(
    ctx,
    "SELECT OBJECT_DEFINITION(o.object_id) FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id WHERE s.name = ? AND o.name = ? AND o.type IN (" + types + ")",
    [ref.schema, ref.name],
  );
  if (!rows.length) throw notFound(ref);
  const definition = textOrNull(rows[0][0]);
  return definition === null
    ? "-- The definition of " + qualified("sqlserver", ref.schema, ref.name) + " is encrypted or not visible to this login.\n"
    : script("sqlserver", [definition]);
}

/** Wraps routine bodies that contain ";" in DELIMITER blocks for script runs. */
function mysqlRoutine(sql: string): string {
  const body = sql.trim().replace(/;$/, "");
  return body.includes(";") ? "DELIMITER $$\n" + body + "$$\nDELIMITER ;" : body + ";";
}

function column(set: ResultSet | undefined, labels: string[], fallback: number): string | null {
  if (!set?.rows.length) return null;
  const index = set.columns.findIndex((c) => labels.includes(c.toLowerCase()));
  return textOrNull(set.rows[0][index >= 0 ? index : fallback]);
}

const MYSQL_SHOW: Partial<Record<ObjectRef["kind"], { keyword: string; labels: string[]; index: number }>> = {
  table: { keyword: "TABLE", labels: ["create table"], index: 1 },
  view: { keyword: "VIEW", labels: ["create view"], index: 1 },
  sequence: { keyword: "SEQUENCE", labels: ["create table", "create sequence"], index: 1 },
  function: { keyword: "FUNCTION", labels: ["create function"], index: 2 },
  procedure: { keyword: "PROCEDURE", labels: ["create procedure"], index: 2 },
  trigger: { keyword: "TRIGGER", labels: ["sql original statement"], index: 2 },
};

async function mysqlDdl(ctx: MetadataContext, ref: ObjectRef): Promise<string> {
  const show = MYSQL_SHOW[ref.kind];
  if (!show) throw notFound(ref);
  const set = await selectSet(ctx, "SHOW CREATE " + show.keyword + " " + qualified(ctx.engine, ref.schema, ref.name));
  const definition = column(set, show.labels, show.index);
  if (definition === null)
    return "-- The definition of " + qualified(ctx.engine, ref.schema, ref.name) + " is not visible to this login.\n";
  if (ref.kind !== "table") return script(ctx.engine, [ref.kind === "view" || ref.kind === "sequence" ? definition : mysqlRoutine(definition)]);
  const triggers = await select(ctx, MYSQL_QUERIES.triggers, [ref.schema, ref.name]);
  const engine = ctx.engine;
  return script(engine, [definition, ...triggers.map((row) => mysqlRoutine(mysqlTrigger(engine, ref, row).definition))]);
}

async function sqliteDdl(ctx: MetadataContext, ref: ObjectRef): Promise<string> {
  if (ref.kind !== "table" && ref.kind !== "view" && ref.kind !== "trigger") throw notFound(ref);
  const from = sqliteSchemaTable(ref.schema);
  const rows = await select(ctx, "SELECT sql FROM " + from + " WHERE name = ? AND type = ?", [ref.name, ref.kind]);
  if (!rows.length || rows[0][0] === null) throw notFound(ref);
  const related =
    ref.kind === "table"
      ? await select(
          ctx,
          "SELECT sql FROM " + from + " WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY type, name",
          [ref.name],
        )
      : [];
  return script("sqlite", [text(rows[0][0]), ...related.map((row) => text(row[0]))]);
}

export async function objectDdl(ctx: MetadataContext, ref: ObjectRef): Promise<string> {
  if (ctx.engine === "postgresql") return pgDdl(ctx, ref);
  if (ctx.engine === "sqlserver") return sqlServerDdl(ctx, ref);
  if (ctx.engine === "sqlite") return sqliteDdl(ctx, ref);
  if (isMysqlLike(ctx.engine)) return mysqlDdl(ctx, ref);
  throw notFound(ref);
}
