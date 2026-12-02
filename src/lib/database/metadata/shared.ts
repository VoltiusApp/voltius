// Helpers shared by the metadata modules: cell parsing, statement execution,
// quoting and small SQL text utilities. Pure and engine aware; imported by
// Node's type-stripping test runner, so relative imports keep the .ts suffix.
import { identifier } from "../gridEdits.ts";
import type {
  Cell,
  DatabaseEngine,
  MetadataContext,
  ResultSet,
} from "../types.ts";

/** Upper bound for catalog lists (objects, columns, processes, grants). */
export const CATALOG_MAX_ROWS = 5000;

export type Row = readonly Cell[];

const decoder = new TextDecoder();

/** Text of a cell; NULL becomes "". Binary values are decoded as UTF-8. */
export function text(cell: Cell | undefined): string {
  if (cell === null || cell === undefined) return "";
  if (cell instanceof Uint8Array) return decoder.decode(cell);
  return String(cell);
}

export function textOrNull(cell: Cell | undefined): string | null {
  return cell === null || cell === undefined ? null : text(cell);
}

/** Non-empty text or null (servers report "no comment" as NULL or ""). */
export function optionalText(cell: Cell | undefined): string | null {
  const value = textOrNull(cell);
  return value === null || value === "" ? null : value;
}

/** Finite number or undefined. Accepts bigint, number and numeric text. */
export function num(cell: Cell | undefined): number | undefined {
  if (cell === null || cell === undefined || cell === "") return undefined;
  if (typeof cell === "boolean") return cell ? 1 : 0;
  const value = typeof cell === "bigint" ? Number(cell) : Number(text(cell));
  return Number.isFinite(value) ? value : undefined;
}

/** Non-negative integer statistic (row estimates, sizes) or undefined. */
export function stat(cell: Cell | undefined): number | undefined {
  const value = num(cell);
  return value === undefined || value < 0 ? undefined : Math.round(value);
}

const TRUE_TEXT = new Set(["1", "t", "true", "y", "yes", "on"]);

/** Driver-independent boolean: 1, true, "t", "true", "YES", "Y" … are true. */
export function bool(cell: Cell | undefined): boolean {
  if (cell === null || cell === undefined) return false;
  if (typeof cell === "boolean") return cell;
  if (typeof cell === "bigint") return cell !== 0n;
  if (typeof cell === "number") return cell !== 0;
  return TRUE_TEXT.has(text(cell).trim().toLowerCase());
}

/** First result set that has columns (skips update counts). */
export async function selectSet(
  ctx: MetadataContext,
  sql: string,
  parameters: readonly Cell[] = [],
  maxRows: number = CATALOG_MAX_ROWS,
): Promise<ResultSet | undefined> {
  const sets = await ctx.run({ sql, parameters }, { maxRows });
  return sets.find((set) => set.columns.length > 0);
}

export async function select(
  ctx: MetadataContext,
  sql: string,
  parameters: readonly Cell[] = [],
  maxRows: number = CATALOG_MAX_ROWS,
): Promise<Row[]> {
  return (await selectSet(ctx, sql, parameters, maxRows))?.rows ?? [];
}

export function isMysqlLike(engine: DatabaseEngine): boolean {
  return engine === "mysql" || engine === "mariadb";
}

export function quote(engine: DatabaseEngine, name: string): string {
  return identifier(engine, name);
}

/** `schema.name`, or just `name` when the schema is empty. */
export function qualified(
  engine: DatabaseEngine,
  schema: string,
  name: string,
): string {
  return schema
    ? identifier(engine, schema) + "." + identifier(engine, name)
    : identifier(engine, name);
}

export function quoteList(engine: DatabaseEngine, names: readonly string[]): string {
  if (!names.length) throw new Error("Choose at least one column");
  return names.map((name) => identifier(engine, name)).join(", ");
}

/**
 * String literal that is safe in every SQL mode of the engine. PostgreSQL
 * uses E'' so backslashes mean the same with or without
 * standard_conforming_strings. MySQL doubles quotes and escapes backslashes:
 * under NO_BACKSLASH_ESCAPES the text keeps doubled backslashes, but the
 * literal can never terminate early.
 */
export function stringLiteral(engine: DatabaseEngine, value: string): string {
  if (value.includes("\0")) throw new Error("Text must not contain NUL characters");
  const quoted = value.replaceAll("'", "''");
  if (engine === "postgresql")
    return "E'" + quoted.replaceAll("\\", "\\\\") + "'";
  if (engine === "sqlserver") return "N'" + quoted + "'";
  if (isMysqlLike(engine)) return "'" + value.replaceAll("\\", "\\\\").replaceAll("'", "''") + "'";
  return "'" + quoted + "'";
}

/** Case-insensitive substring pattern for `LIKE ? ESCAPE '!'`. */
export function likePattern(engine: DatabaseEngine, search: string): string {
  let escaped = search
    .toLowerCase()
    .replaceAll("!", "!!")
    .replaceAll("%", "!%")
    .replaceAll("_", "!_");
  if (engine === "sqlserver") escaped = escaped.replaceAll("[", "![");
  return "%" + escaped + "%";
}

export interface NameFilter {
  /** Case-insensitive substring. */
  search?: string;
  /** Exact name. */
  exact?: string;
}

/** ` AND <condition>` plus parameters for a name column. */
export function nameCondition(
  engine: DatabaseEngine,
  column: string,
  filter: NameFilter,
): { sql: string; parameters: Cell[] } {
  if (filter.exact !== undefined)
    return { sql: " AND " + column + " = ?", parameters: [filter.exact] };
  const search = filter.search?.trim();
  if (!search) return { sql: "", parameters: [] };
  return {
    sql: " AND LOWER(" + column + ") LIKE ? ESCAPE '!'",
    parameters: [likePattern(engine, search)],
  };
}

/** Groups consecutive-or-not rows by key, keeping first-appearance order. */
export function groupRows(rows: readonly Row[], key: (row: Row) => string): Row[][] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const k = key(row);
    const group = groups.get(k);
    if (group) group.push(row);
    else groups.set(k, [row]);
  }
  return [...groups.values()];
}

/** Parses a JSON array of strings; anything else yields []. */
export function jsonStrings(cell: Cell | undefined): string[] {
  const raw = text(cell);
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.map((item: unknown) =>
      item !== null && typeof item === "object"
        ? String(Object.values(item as Record<string, unknown>)[0] ?? "")
        : String(item),
    );
  } catch {
    return [];
  }
}

const FK_ACTIONS = ["NO ACTION", "RESTRICT", "CASCADE", "SET NULL", "SET DEFAULT"];
const PG_ACTION_CODES: Record<string, string> = {
  a: "NO ACTION",
  r: "RESTRICT",
  c: "CASCADE",
  n: "SET NULL",
  d: "SET DEFAULT",
};

/** Normalizes driver spellings (pg codes, SET_NULL, set null) to "SET NULL". */
export function normalizeAction(cell: Cell | undefined): string | undefined {
  const raw = text(cell).trim();
  if (!raw) return undefined;
  const mapped = PG_ACTION_CODES[raw] ?? raw.replaceAll("_", " ").toUpperCase();
  return FK_ACTIONS.includes(mapped) ? mapped : undefined;
}

/** Validated referential action for DDL; SQL Server has no RESTRICT. */
export function actionSql(engine: DatabaseEngine, action: string | undefined): string | null {
  if (action === undefined || action.trim() === "") return null;
  const normalized = action.trim().replace(/\s+/g, " ").toUpperCase();
  if (!FK_ACTIONS.includes(normalized))
    throw new Error("Unknown referential action: " + action);
  if (engine === "sqlserver" && normalized === "RESTRICT") return "NO ACTION";
  return normalized;
}

const GENERATED = /^GENERATED ALWAYS AS \(([\s\S]*)\)\s+(STORED|VIRTUAL)$/i;

/**
 * Computed columns travel through `ColumnInfo.defaultValue` in one engine
 * neutral spelling so DDL generators can restore them.
 */
export function generatedClause(expression: string, stored: boolean): string {
  return "GENERATED ALWAYS AS (" + expression + ") " + (stored ? "STORED" : "VIRTUAL");
}

export function parseGenerated(
  value: string | null,
): { expression: string; stored: boolean } | null {
  if (value === null) return null;
  const match = GENERATED.exec(value.trim());
  return match
    ? { expression: match[1], stored: match[2].toUpperCase() === "STORED" }
    : null;
}

/** Index of the parenthesis closing the one at `open`, or -1. Skips quoted text. */
export function closingParen(sql: string, open: number): number {
  let depth = 0;
  let quoteChar = "";
  for (let i = open; i < sql.length; i++) {
    const c = sql[i];
    if (quoteChar) {
      if (c === quoteChar) {
        if (sql[i + 1] === quoteChar) i++;
        else quoteChar = "";
      }
      continue;
    }
    if (c === "'" || c === '"' || c === "`") quoteChar = c;
    else if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** "((0))" → "0", "(getdate())" → "getdate()"; "(a)+(b)" stays. */
export function stripOuterParens(value: string): string {
  let result = value.trim();
  while (result.startsWith("(") && closingParen(result, 0) === result.length - 1)
    result = result.slice(1, -1).trim();
  return result;
}

/** PostgreSQL condition excluding information_schema and pg_* schemas. */
export function pgUserSchema(column: string): string {
  return column + " <> 'information_schema' AND " + column + " !~ '^pg_'";
}

const MYSQL_SYSTEM = "('mysql','information_schema','performance_schema','sys')";

/** MySQL/MariaDB: the current database, or every user database without one. */
export function mysqlScope(column: string): string {
  return column + " = COALESCE(DATABASE(), " + column + ") AND " + column + " NOT IN " + MYSQL_SYSTEM;
}

/** Excludes MySQL system databases. */
export const MYSQL_USER_DATABASES = " NOT IN " + MYSQL_SYSTEM;

/** Quoted `<schema>.sqlite_schema` of a SQLite database. */
export function sqliteSchemaTable(schema: string): string {
  return identifier("sqlite", schema || "main") + ".sqlite_schema";
}

/** Defaults every engine accepts without parentheses (MySQL timestamp family). */
export const TIMESTAMP_DEFAULT =
  /^(current_timestamp|now|localtime|localtimestamp)(\(\d*\))?$/i;

const MAX_ID = /^[1-9][0-9]{0,18}$/;

/** Server session ids are positive integers; anything else is rejected. */
export function processId(id: string): string {
  const trimmed = id.trim();
  if (!MAX_ID.test(trimmed)) throw new Error("Invalid process id: " + id);
  return trimmed;
}
