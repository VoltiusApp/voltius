// SQL for browsing table data with filters, multi-column sorting and paging.
// Supersedes catalog.pageQuery. Values are always bound as `?` parameters;
// typed columns get typed parameters so comparisons behave numerically.
//
// CONTRACT: shared by the table tab and the MCP tools.
import type {
  BrowseOptions,
  Cell,
  DatabaseEngine,
  FilterCondition,
  FilterOperator,
  Statement,
} from "./types.ts";
import type { TableInfo } from "./catalog.ts";
import { identifier } from "./gridEdits.ts";
import { qualifiedName } from "./metadata.ts";
import { assertFragment } from "./metadata/sqlTokens.ts";

/** Largest page the backend returns (client.MAX_ROWS_LIMIT). */
const MAX_PAGE = 10_000;
const MAX_IN_ITEMS = 1000;
const MAX_WHERE = 10_000;

export type TypeCategory =
  | "integer"
  | "float"
  | "decimal"
  | "boolean"
  | "date"
  | "time"
  | "timestamp"
  | "interval"
  | "text"
  | "binary"
  | "json"
  | "uuid"
  | "other";

const EXACT: Record<string, TypeCategory> = {
  boolean: "boolean", bool: "boolean", bit: "boolean", "tinyint(1)": "boolean", "bit(1)": "boolean",
  int2: "integer", int4: "integer", int8: "integer", serial: "integer", serial2: "integer",
  serial4: "integer", serial8: "integer", smallserial: "integer", bigserial: "integer",
  oid: "integer", year: "integer", long: "integer",
  real: "float", float: "float", float4: "float", float8: "float", double: "float",
  "double precision": "float", binary_float: "float", binary_double: "float",
  numeric: "decimal", decimal: "decimal", number: "decimal", money: "decimal",
  smallmoney: "decimal", dec: "decimal", fixed: "decimal",
  date: "date",
  time: "time", timetz: "time", "time with time zone": "time", "time without time zone": "time",
  timestamp: "timestamp", timestamptz: "timestamp", datetime: "timestamp", datetime2: "timestamp",
  smalldatetime: "timestamp", datetimeoffset: "timestamp",
  "timestamp with time zone": "timestamp", "timestamp without time zone": "timestamp",
  interval: "interval",
  uuid: "uuid", uniqueidentifier: "uuid",
  json: "json", jsonb: "json", xml: "json",
  bytea: "binary", blob: "binary", tinyblob: "binary", mediumblob: "binary", longblob: "binary",
  binary: "binary", varbinary: "binary", image: "binary", "binary varying": "binary",
  text: "text", tinytext: "text", mediumtext: "text", longtext: "text", ntext: "text",
  char: "text", character: "text", varchar: "text", "character varying": "text", nchar: "text",
  nvarchar: "text", bpchar: "text", citext: "text", name: "text", string: "text", clob: "text",
  varchar2: "text", nvarchar2: "text", "national character varying": "text",
};
const OTHER_NAMES = new Set([
  "point", "line", "lseg", "box", "path", "polygon", "circle", "inet", "cidr", "macaddr",
  "macaddr8", "tsvector", "tsquery", "hstore", "geometry", "geography", "hierarchyid",
  "sql_variant", "array", "user-defined", "rowversion",
]);

/** Coarse category of a native column type, used for operators and value typing. */
export function typeCategory(type: string): TypeCategory {
  const raw = type.trim().toLowerCase().replace(/\s+/g, " ");
  if (EXACT[raw]) return EXACT[raw];
  if (raw.endsWith("[]") || raw.startsWith("_")) return "other";
  const base = raw.replace(/\([^)]*\)/g, "").replace(/\b(unsigned|signed|zerofill)\b/g, "").replace(/\s+/g, " ").trim();
  if (EXACT[base] && base !== "bit") return EXACT[base];
  if (/^(enum|set)\b/.test(base)) return "text";
  if (/^(tiny|small|medium|big)?int(eger)?$/.test(base)) return "integer";
  if (/^timestamp|^datetime/.test(base)) return "timestamp";
  if (/^time\b/.test(base)) return "time";
  if (/^interval/.test(base)) return "interval";
  if (OTHER_NAMES.has(base) || base === "bit") return "other";
  // SQLite affinity rules for free-form declared types.
  if (base.includes("int")) return "integer";
  if (/char|clob|text/.test(base)) return "text";
  if (base.includes("blob")) return "binary";
  if (/real|floa|doub/.test(base)) return "float";
  return "other";
}

const OPERATORS: Record<TypeCategory, FilterOperator[]> = {
  text: ["=", "!=", "contains", "not-contains", "starts-with", "ends-with", "like", "in", "not-in", "<", "<=", ">", ">=", "between", "is-null", "is-not-null"],
  integer: ["=", "!=", "<", "<=", ">", ">=", "between", "in", "not-in", "is-null", "is-not-null"],
  float: ["=", "!=", "<", "<=", ">", ">=", "between", "is-null", "is-not-null"],
  decimal: ["=", "!=", "<", "<=", ">", ">=", "between", "in", "not-in", "is-null", "is-not-null"],
  date: ["=", "!=", "<", "<=", ">", ">=", "between", "is-null", "is-not-null"],
  time: ["=", "!=", "<", "<=", ">", ">=", "between", "is-null", "is-not-null"],
  timestamp: ["=", "!=", "<", "<=", ">", ">=", "between", "is-null", "is-not-null"],
  interval: ["=", "!=", "<", "<=", ">", ">=", "between", "is-null", "is-not-null"],
  boolean: ["=", "!=", "is-null", "is-not-null"],
  uuid: ["=", "!=", "in", "not-in", "contains", "starts-with", "is-null", "is-not-null"],
  binary: ["=", "!=", "is-null", "is-not-null"],
  json: ["contains", "not-contains", "=", "!=", "like", "is-null", "is-not-null"],
  other: ["=", "!=", "<", "<=", ">", ">=", "contains", "not-contains", "like", "in", "not-in", "is-null", "is-not-null"],
};

/** Operators that make sense for a column of the given native type. */
export function operatorsFor(type: string): FilterOperator[] {
  return [...OPERATORS[typeCategory(type)]];
}

// ---------------------------------------------------------------------------
// Values

const NUMERIC = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const TRUE_WORDS = new Set(["true", "t", "1", "yes", "y", "on"]);
const FALSE_WORDS = new Set(["false", "f", "0", "no", "n", "off"]);

/**
 * "1"/"0" for boolean text, null when the text is not a boolean. Text "1"/"0"
 * binds into PostgreSQL boolean (untyped parameters), MySQL TINYINT(1),
 * SQL Server BIT and SQLite numeric affinity alike.
 */
export function booleanText(text: string): "1" | "0" | null {
  const value = text.trim().toLowerCase();
  if (TRUE_WORDS.has(value)) return "1";
  if (FALSE_WORDS.has(value)) return "0";
  return null;
}

/** Bytes from hex text with an optional 0x / \x prefix, null when not hex. */
export function hexBytes(text: string): Uint8Array | null {
  const hex = text.trim().replace(/^(?:0x|\\x)/i, "").replace(/\s+/g, "");
  if (hex.length % 2 || !/^[0-9a-f]*$/i.test(hex)) return null;
  return Uint8Array.from({ length: hex.length / 2 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
}

/**
 * Text converted to the cell a column category expects: integers → bigint,
 * decimals stay exact text, booleans → "1"/"0", binary from hex, temporal
 * values trimmed. Floats stay text (exact for REAL columns) unless
 * `floatNumbers`. Throws `"x" is not ...` when the text does not fit.
 */
export function convertText(category: TypeCategory, text: string, floatNumbers: boolean): Cell {
  const value = text.trim();
  const fail = (what: string) => Error(`"${text}" is not ${what}`);
  switch (category) {
    case "integer":
      if (!/^[+-]?\d+$/.test(value)) throw fail("a whole number");
      return BigInt(value);
    case "float":
      if (/^[+-]?(?:inf|infinity|nan)$/i.test(value)) return value;
      if (!NUMERIC.test(value)) throw fail("a number");
      return floatNumbers ? Number(value) : value;
    case "decimal":
      if (!NUMERIC.test(value)) throw fail("a number");
      return value;
    case "boolean": {
      const flag = booleanText(text);
      if (flag === null) throw fail("true or false");
      return flag;
    }
    case "binary": {
      const bytes = hexBytes(text);
      if (!bytes) throw fail("hexadecimal bytes");
      return bytes;
    }
    case "date":
    case "time":
    case "timestamp":
    case "interval":
    case "uuid":
      return value;
    default:
      return text;
  }
}

function typedValue(category: TypeCategory, text: string, column: string): Cell {
  try {
    return convertText(category, text, false);
  } catch (e) {
    throw Error("Filter on " + column + ": " + (e instanceof Error ? e.message : String(e)));
  }
}

/** Comma separated list; items may be double-quoted to contain commas. */
export function splitList(text: string): string[] {
  const items: string[] = [];
  let item = "";
  let quoted = false;
  let wasQuoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        item += '"';
        i++;
      } else if (c === '"') quoted = false;
      else item += c;
    } else if (c === '"' && !item.trim()) {
      quoted = true;
      wasQuoted = true;
      item = "";
    } else if (c === ",") {
      if (wasQuoted || item.trim()) items.push(wasQuoted ? item : item.trim());
      item = "";
      wasQuoted = false;
    } else if (!wasQuoted) item += c;
  }
  if (wasQuoted || item.trim()) items.push(wasQuoted ? item : item.trim());
  return items;
}

// ---------------------------------------------------------------------------
// Conditions

type Column = TableInfo["columns"][number];

function textCast(engine: DatabaseEngine, column: string): string {
  if (engine === "sqlserver") return "CAST(" + column + " AS nvarchar(max))";
  if (engine === "mysql" || engine === "mariadb") return "CAST(" + column + " AS CHAR)";
  return "CAST(" + column + " AS TEXT)";
}

/** Column expression used for LIKE: text columns as-is, others cast to text. */
function likeExpression(engine: DatabaseEngine, column: Column, quoted: string): string {
  return typeCategory(column.type) === "text" ? quoted : textCast(engine, quoted);
}

/** Column expression used for comparisons. */
function compareExpression(engine: DatabaseEngine, column: Column, quoted: string): string {
  const category = typeCategory(column.type);
  const type = column.type.trim().toLowerCase();
  if (category === "json") return textCast(engine, quoted);
  if (engine === "sqlserver" && (type === "text" || type === "ntext")) return textCast(engine, quoted);
  return quoted;
}

function likePattern(op: FilterOperator, value: string): string {
  const escaped = value.replace(/[!%_[]/g, (c) => "!" + c);
  if (op === "starts-with") return escaped + "%";
  if (op === "ends-with") return "%" + escaped;
  return "%" + escaped + "%";
}

const COMPARISON: Partial<Record<FilterOperator, string>> = {
  "=": "=", "!=": "<>", "<": "<", "<=": "<=", ">": ">", ">=": ">=",
};

function condition(
  engine: DatabaseEngine,
  table: TableInfo,
  filter: FilterCondition,
): { sql: string; parameters: Cell[] } {
  const column = table.columns[filter.column];
  if (!column) throw Error("Unknown filter column");
  const quoted = identifier(engine, column.name);
  const category = typeCategory(column.type);
  const value = (text: string) => typedValue(category, text, column.name);
  const op = filter.op;
  if (op === "is-null" || op === "is-not-null")
    return { sql: quoted + (op === "is-null" ? " IS NULL" : " IS NOT NULL"), parameters: [] };
  if (COMPARISON[op])
    return { sql: compareExpression(engine, column, quoted) + " " + COMPARISON[op] + " ?", parameters: [value(filter.value)] };
  if (op === "between") {
    if (!filter.value.trim() || !filter.value2?.trim()) throw Error(`Filter on ${column.name} needs two values`);
    return {
      sql: compareExpression(engine, column, quoted) + " BETWEEN ? AND ?",
      parameters: [value(filter.value), value(filter.value2)],
    };
  }
  if (op === "in" || op === "not-in") {
    const items = splitList(filter.value);
    if (items.length > MAX_IN_ITEMS) throw Error(`Filter on ${column.name} lists more than ${MAX_IN_ITEMS} values`);
    if (!items.length) return { sql: op === "in" ? "1 = 0" : "1 = 1", parameters: [] };
    const marks = items.map(() => "?").join(", ");
    const sql = compareExpression(engine, column, quoted) + (op === "in" ? " IN (" : " NOT IN (") + marks + ")";
    return { sql, parameters: items.map(value) };
  }
  const expression = likeExpression(engine, column, quoted);
  if (op === "like") return { sql: expression + " LIKE ?", parameters: [filter.value] };
  const like = engine === "postgresql" ? " ILIKE " : " LIKE ";
  const negated = op === "not-contains" ? " NOT" : "";
  return {
    sql: expression + negated + like + "? ESCAPE '!'",
    parameters: [likePattern(op === "not-contains" ? "contains" : op, filter.value)],
  };
}

function whereClause(
  engine: DatabaseEngine,
  table: TableInfo,
  options: Pick<BrowseOptions, "filters" | "conjunction" | "where">,
): { sql: string; parameters: Cell[] } {
  const parts = options.filters.filter((f) => f.enabled).map((f) => condition(engine, table, f));
  const clauses: string[] = [];
  if (parts.length) {
    const joined = parts.map((p) => p.sql).join(options.conjunction === "or" ? " OR " : " AND ");
    clauses.push(parts.length > 1 ? "(" + joined + ")" : joined);
  }
  const raw = options.where?.trim();
  if (raw) {
    const problem = validateWhere(raw, engine);
    if (problem) throw Error(problem);
    // The newline ends a MySQL `#` comment before the closing parenthesis.
    clauses.push("(" + raw + "\n)");
  }
  return {
    sql: clauses.length ? " WHERE " + clauses.join(" AND ") : "",
    parameters: parts.flatMap((p) => p.parameters),
  };
}

function orderBy(engine: DatabaseEngine, table: TableInfo, options: BrowseOptions): string {
  const seen = new Set<number>();
  const keys: string[] = [];
  for (const key of options.sort) {
    const column = table.columns[key.column];
    if (!column) throw Error("Unknown sort column");
    if (seen.has(key.column)) continue;
    seen.add(key.column);
    keys.push(identifier(engine, column.name) + (key.descending ? " DESC" : " ASC"));
  }
  // The primary key breaks ties so pages never overlap or skip rows.
  for (const index of table.primaryKey) {
    const column = table.columns[index];
    if (!column || seen.has(index)) continue;
    seen.add(index);
    keys.push(identifier(engine, column.name) + " ASC");
  }
  if (keys.length) return " ORDER BY " + keys.join(", ");
  return engine === "sqlserver" ? " ORDER BY (SELECT NULL)" : "";
}

/** SELECT for one page. Values are always bound as parameters. */
export function browseStatement(
  engine: DatabaseEngine,
  table: TableInfo,
  options: BrowseOptions,
): Statement {
  if (!Number.isSafeInteger(options.offset) || options.offset < 0) throw Error("Invalid page offset");
  if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > MAX_PAGE)
    throw Error("Invalid page size");
  if (!table.columns.length) throw Error("The table has no columns");
  const columns = table.columns.map((c) => identifier(engine, c.name)).join(", ");
  const where = whereClause(engine, table, options);
  const offset = BigInt(options.offset);
  const limit = BigInt(options.limit);
  const page =
    engine === "sqlserver" ? " OFFSET ? ROWS FETCH NEXT ? ROWS ONLY" : " LIMIT ? OFFSET ?";
  return {
    sql: "SELECT " + columns + " FROM " + qualifiedName(engine, table) + where.sql + orderBy(engine, table, options) + page,
    parameters: [...where.parameters, ...(engine === "sqlserver" ? [offset, limit] : [limit, offset])],
  };
}

/** SELECT COUNT(*) with the same filters. */
export function countStatement(
  engine: DatabaseEngine,
  table: TableInfo,
  options: Pick<BrowseOptions, "filters" | "conjunction" | "where">,
): Statement {
  const where = whereClause(engine, table, options);
  const count = engine === "sqlserver" ? "COUNT_BIG(*)" : "COUNT(*)";
  return { sql: "SELECT " + count + " FROM " + qualifiedName(engine, table) + where.sql, parameters: where.parameters };
}

// ---------------------------------------------------------------------------
// Chips and raw conditions

const LABELS: Record<FilterOperator, string> = {
  "=": "=", "!=": "≠", "<": "<", "<=": "≤", ">": ">", ">=": "≥",
  contains: "contains", "not-contains": "does not contain", "starts-with": "starts with",
  "ends-with": "ends with", like: "like", in: "in", "not-in": "not in", between: "between",
  "is-null": "is null", "is-not-null": "is not null",
};
const CHIP_VALUE = 40;

function chipValue(text: string): string {
  if (text === "") return "''";
  const chars = Array.from(text);
  return chars.length > CHIP_VALUE ? chars.slice(0, CHIP_VALUE - 1).join("") + "…" : text;
}

/** Short human-readable chip text, e.g. `status = active`. */
export function describeFilter(
  columnName: string,
  filter: FilterCondition,
): string {
  const label = LABELS[filter.op];
  if (filter.op === "is-null" || filter.op === "is-not-null") return columnName + " " + label;
  if (filter.op === "between")
    return `${columnName} between ${chipValue(filter.value)} and ${chipValue(filter.value2 ?? "")}`;
  if (filter.op === "in" || filter.op === "not-in")
    return `${columnName} ${label} (${splitList(filter.value).map(chipValue).join(", ")})`;
  return `${columnName} ${label} ${chipValue(filter.value)}`;
}

/**
 * Rejects raw WHERE text that would end the statement or open a comment.
 * The `;`, comment, quote and parenthesis rules are metadata's assertFragment;
 * on top of it, quoting that only some engines understand (dollar quotes,
 * backslash-escaped quotes) is refused because it could hide a `;`.
 */
export function validateWhere(
  where: string,
  engine: DatabaseEngine = "postgresql",
): string | null {
  if (!where.trim()) return null;
  if (where.length > MAX_WHERE) return "The condition is too long";
  try {
    // Engine-aware: MySQL `#` comments are rejected, SQL Server [brackets]
    // accepted; backslash-escaped quotes and dollar quoting are rejected for
    // every engine because their meaning depends on server settings.
    assertFragment(engine, where, "The condition");
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
