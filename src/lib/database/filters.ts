import type { TFunction } from "i18next";
import type { DatabaseEngine } from "@/types";
import type { DbCondition, DbFilterOp, DbRowFilter } from "@/services/database";
import { quoteField } from "./values";

export type TypeCategory =
  | "integer" | "decimal" | "float" | "boolean" | "date" | "time" | "timestamp"
  | "text" | "binary" | "json" | "uuid" | "opaque" | "other";

export const NO_FILTER: DbRowFilter = Object.freeze({
  conditions: Object.freeze([]) as unknown as DbCondition[],
  whereText: "",
});

export function hasFilter(filter: DbRowFilter): boolean {
  return filter.conditions.length > 0 || filter.whereText.trim() !== "";
}

export function whereChange(draft: string, current: string): string | null {
  const next = draft.trim();
  return next === current.trim() ? null : next;
}

let counter = 0;
export function newConditionId(): string {
  counter += 1;
  return `c-${Date.now().toString(36)}-${counter}`;
}

const EXACT: Record<string, TypeCategory> = {
  boolean: "boolean", bool: "boolean", bit: "boolean", "tinyint(1)": "boolean", "bit(1)": "boolean",
  int2: "integer", int4: "integer", int8: "integer", serial: "integer", serial2: "integer",
  serial4: "integer", serial8: "integer", smallserial: "integer", bigserial: "integer",
  oid: "integer", year: "integer",
  real: "float", float: "float", float4: "float", float8: "float", double: "float", "double precision": "float",
  numeric: "decimal", decimal: "decimal", money: "decimal", smallmoney: "decimal", dec: "decimal", fixed: "decimal",
  date: "date",
  time: "time", timetz: "time", "time with time zone": "time", "time without time zone": "time",
  timestamp: "timestamp", timestamptz: "timestamp", datetime: "timestamp", datetime2: "timestamp",
  smalldatetime: "timestamp", datetimeoffset: "timestamp",
  "timestamp with time zone": "timestamp", "timestamp without time zone": "timestamp",
  uuid: "uuid", uniqueidentifier: "uuid",
  json: "json", jsonb: "json", xml: "json",
  bytea: "binary", blob: "binary", tinyblob: "binary", mediumblob: "binary", longblob: "binary",
  binary: "binary", varbinary: "binary", image: "binary", "binary varying": "binary",
  text: "text", tinytext: "text", mediumtext: "text", longtext: "text", ntext: "text",
  char: "text", character: "text", varchar: "text", "character varying": "text", nchar: "text",
  nvarchar: "text", bpchar: "text", citext: "text", name: "text", string: "text", clob: "text",
};

const OTHER_NAMES = new Set([
  "point", "line", "lseg", "box", "path", "polygon", "circle", "inet", "cidr", "macaddr", "macaddr8",
  "tsvector", "tsquery", "hstore", "geometry", "geography", "hierarchyid", "sql_variant", "array",
  "user-defined", "rowversion", "interval",
]);

const MSSQL_OPAQUE = new Set(["timestamp", "rowversion", "geography", "geometry", "hierarchyid", "sql_variant"]);

// The schema's own type names, as Rust's filter rules see them; `typeFamily` guesses display from any spelling.
export function typeCategory(engine: DatabaseEngine, type: string): TypeCategory {
  const raw = type.trim().toLowerCase().replace(/\s+/g, " ");
  if (engine === "mssql" && MSSQL_OPAQUE.has(raw)) return "opaque";
  if (EXACT[raw]) return EXACT[raw];
  if (raw.endsWith("[]") || raw.startsWith("_")) return "other";
  const base = raw
    .replace(/\([^)]*\)/g, "")
    .replace(/\b(unsigned|signed|zerofill)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (EXACT[base] && base !== "bit") return EXACT[base];
  if (/^(enum|set)\b/.test(base)) return "text";
  if (/^(tiny|small|medium|big)?int(eger)?$/.test(base)) return "integer";
  if (/^timestamp|^datetime/.test(base)) return "timestamp";
  if (/^time\b/.test(base)) return "time";
  if (OTHER_NAMES.has(base) || base === "bit" || /^interval/.test(base)) return "other";
  if (base.includes("int")) return "integer";
  if (/char|clob|text/.test(base)) return "text";
  if (base.includes("blob")) return "binary";
  if (/real|floa|doub/.test(base)) return "float";
  return "other";
}

const ORDERED: DbFilterOp[] = ["eq", "ne", "lt", "le", "gt", "ge", "between"];
const NULLS: DbFilterOp[] = ["isNull", "isNotNull"];
const LISTS: DbFilterOp[] = ["in", "notIn"];

const OPERATORS: Record<TypeCategory, DbFilterOp[]> = {
  text: ["eq", "ne", "contains", "notContains", "startsWith", "endsWith", ...LISTS, ...ORDERED.slice(2), ...NULLS],
  integer: [...ORDERED, ...LISTS, ...NULLS],
  decimal: [...ORDERED, ...LISTS, ...NULLS],
  float: [...ORDERED, ...NULLS],
  date: [...ORDERED, ...NULLS],
  time: [...ORDERED, ...NULLS],
  timestamp: [...ORDERED, ...NULLS],
  boolean: ["eq", "ne", ...NULLS],
  uuid: ["eq", "ne", ...LISTS, "contains", "startsWith", ...NULLS],
  binary: NULLS,
  opaque: NULLS,
  json: ["contains", "notContains", "eq", "ne", ...NULLS],
  other: ["eq", "ne", "lt", "le", "gt", "ge", "contains", "notContains", ...LISTS, ...NULLS],
};

export function operatorsFor(engine: DatabaseEngine, type: string): DbFilterOp[] {
  return [...OPERATORS[typeCategory(engine, type)]];
}

export function arity(op: DbFilterOp): 0 | 1 | 2 | "list" {
  switch (op) {
    case "isNull":
    case "isNotNull":
      return 0;
    case "between":
      return 2;
    case "in":
    case "notIn":
      return "list";
    default:
      return 1;
  }
}

export function booleanValue(engine: DatabaseEngine, value: boolean): string {
  if (engine === "postgres") return value ? "true" : "false";
  return value ? "1" : "0";
}

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const WHOLE = /^[+-]?\d+$/;

export function valueProblem(engine: DatabaseEngine, type: string, value: string): string | null {
  const text = value.trim();
  if (text === "") return null;
  switch (typeCategory(engine, type)) {
    case "integer":
      return WHOLE.test(text) ? null : "database.filter.problem.wholeNumber";
    case "decimal":
    case "float":
      return NUMBER.test(text) ? null : "database.filter.problem.number";
    default:
      return null;
  }
}

export function splitList(text: string): string[] {
  const items: string[] = [];
  let item = "";
  let quoted = false;
  let wasQuoted = false;
  const flush = () => {
    if (wasQuoted || item.trim()) items.push(wasQuoted ? item : item.trim());
    item = "";
    wasQuoted = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        item += '"';
        i++;
      } else if (c === '"') quoted = false;
      else item += c;
    } else if (c === '"' && !item.trim() && !wasQuoted) {
      quoted = true;
      wasQuoted = true;
      item = "";
    } else if (c === ",") flush();
    else if (!wasQuoted) item += c;
  }
  flush();
  return items;
}

export function joinList(items: string[]): string {
  return items.map((v) => quoteField(v, /^$|^\s|\s$|[",]/)).join(", ");
}

const SYMBOLS: Partial<Record<DbFilterOp, string>> = { eq: "=", ne: "≠", lt: "<", le: "≤", gt: ">", ge: "≥" };
const MAX_SHOWN = 40;

export function operatorLabel(op: DbFilterOp, t: TFunction): string {
  return SYMBOLS[op] ?? t(op === "between" ? "database.filter.between" : `database.filter.op.${op}`);
}

const shown = (value: string) => (value.length > MAX_SHOWN ? `${value.slice(0, MAX_SHOWN)}…` : value);

export function conditionLabel(c: DbCondition, t: TFunction): string {
  if (c.kind === "search") return t("database.filter.anyColumn", { text: shown(c.text) });
  const [first = "", second = ""] = c.values.map(shown);
  const word = (op: DbFilterOp) => t(`database.filter.op.${op}`);
  switch (arity(c.op)) {
    case 0:
      return `${c.column} ${word(c.op)}`;
    case 2:
      return `${c.column} ${t("database.filter.op.between", { a: first, b: second })}`;
    case "list":
      return `${c.column} ${word(c.op)} (${c.values.map(shown).join(", ")})`;
    default:
      return `${c.column} ${operatorLabel(c.op, t)} ${first}`;
  }
}
