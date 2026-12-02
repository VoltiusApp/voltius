// Pure helpers that interpret native column types and convert between cell
// values and editor text. The backend returns integers as bigint and nearly
// everything else as text, so typing decisions rely on the column type first
// and on the loaded value second (SQLite columns may have no declared type).
import type { Cell, DatabaseEngine } from "@/lib/database/gridEdits";
import { DEFAULT_VALUE, type PendingValue } from "./pendingChanges";

export type ValueKind =
  | "boolean"
  | "integer"
  | "decimal"
  | "date"
  | "datetime"
  | "time"
  | "json"
  | "binary"
  | "uuid"
  | "enum"
  | "longtext"
  | "text";

export type EditorKind = "inline" | "boolean" | "multiline" | "json" | "binary" | "enum";

export const MAX_BINARY_FILE_BYTES = 2 * 1024 * 1024;
const LONG_INLINE_TEXT = 120;

const RULES: readonly [ValueKind, RegExp][] = [
  ["boolean", /^(bool|boolean)$/],
  ["integer", /^(tinyint|smallint|mediumint|int|integer|bigint|int2|int4|int8|serial|smallserial|bigserial|serial2|serial4|serial8)$/],
  ["decimal", /^(numeric|decimal|real|float|float4|float8|double|double precision|money|smallmoney|number|dec|fixed)$/],
  ["date", /^date$/],
  ["datetime", /^(timestamp|timestamptz|datetime|datetime2|smalldatetime|datetimeoffset)$/],
  ["time", /^(time|timetz)$/],
  ["json", /^(json|jsonb)$/],
  ["binary", /^(bytea|blob|tinyblob|mediumblob|longblob|binary|varbinary|image|binary varying|rowversion)$/],
  ["uuid", /^(uuid|uniqueidentifier)$/],
  ["enum", /^(enum|set)$/],
  ["longtext", /^(text|mediumtext|longtext|ntext|clob|nclob|xml)$/],
];

/** Lower-cased base name without length/precision and modifiers like `unsigned`. */
function baseType(type: string): string {
  return type
    .toLowerCase()
    .replace(/\(.*$/s, "")
    .replace(/\b(unsigned|signed|zerofill)\b/g, "")
    .replace(/\s+with(out)? time zone$/, "")
    .replace(/\[\]$/, "")
    .trim();
}

function lengthOf(type: string): number | "max" | null {
  const match = /\(\s*(\d+|max)\s*[,)]/i.exec(type);
  if (!match) return null;
  return match[1].toLowerCase() === "max" ? "max" : Number(match[1]);
}

/** Classifies a native column type for rendering and editing. */
export function valueKind(type: string, engine: DatabaseEngine): ValueKind {
  const lower = type.toLowerCase().trim();
  if (lower.endsWith("[]")) return "text";
  const base = baseType(lower);
  const mysqlLike = engine === "mysql" || engine === "mariadb";
  if (base === "bit") {
    if (engine === "sqlserver") return "boolean";
    if (mysqlLike && (lengthOf(lower) ?? 1) === 1) return "boolean";
    return "text";
  }
  if (mysqlLike && base === "tinyint" && lengthOf(lower) === 1) return "boolean";
  for (const [kind, pattern] of RULES) if (pattern.test(base)) return kind;
  if (/^(n?varchar|character varying|varchar2|nvarchar2)$/.test(base)) {
    const length = lengthOf(lower);
    return length === "max" || (typeof length === "number" && length > 255) ? "longtext" : "text";
  }
  // SQLite affinity rules: anything containing INT is an integer.
  if (engine === "sqlite" && base.includes("int")) return "integer";
  return "text";
}

export function isNumericKind(kind: ValueKind): boolean {
  return kind === "integer" || kind === "decimal";
}

/** Options of a MySQL/MariaDB `enum('a','b')` or `set(...)` type; empty for other types. */
export function enumOptions(type: string): string[] {
  const match = /^\s*(?:enum|set)\s*\((.*)\)\s*$/is.exec(type);
  if (!match) return [];
  const options: string[] = [];
  const pattern = /'((?:[^']|'')*)'/g;
  for (let m = pattern.exec(match[1]); m; m = pattern.exec(match[1])) options.push(m[1].replaceAll("''", "'"));
  return options;
}

const TRUE_TEXT = new Set(["t", "true", "1", "y", "yes", "on"]);
const FALSE_TEXT = new Set(["f", "false", "0", "n", "no", "off"]);

/** Interprets driver representations of booleans ("t", "1", 1n, true, …). */
export function booleanOf(value: PendingValue | undefined): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "bigint") return value !== 0n;
  if (typeof value === "number") return value !== 0;
  if (typeof value !== "string") return null;
  const text = value.trim().toLowerCase();
  if (TRUE_TEXT.has(text)) return true;
  if (FALSE_TEXT.has(text)) return false;
  return null;
}

/** A boolean in the representation the engine binds best; keeps the original when unchanged. */
export function booleanCell(next: boolean, engine: DatabaseEngine, original?: PendingValue): Cell {
  if (original !== undefined && original !== DEFAULT_VALUE && booleanOf(original) === next) return original;
  if (engine === "postgresql") return next ? "true" : "false";
  return next ? 1n : 0n;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

/** Parses hex text (`0x…`, `\x…`, `X'…'` or bare, whitespace ignored). */
export function parseHex(text: string): Uint8Array | null {
  let hex = text.trim().replace(/\s+/g, "");
  const quoted = /^x'([0-9a-f]*)'$/i.exec(hex);
  if (quoted) hex = quoted[1];
  else hex = hex.replace(/^(0x|\\x)/i, "");
  if (hex.length % 2 || !/^[0-9a-f]*$/i.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/** Classic 16-bytes-per-line hex dump of the first `limit` bytes. */
export function hexDump(bytes: Uint8Array, limit = 4096): string {
  const lines: string[] = [];
  const end = Math.min(bytes.length, limit);
  for (let offset = 0; offset < end; offset += 16) {
    const chunk = bytes.subarray(offset, Math.min(offset + 16, end));
    const hex = Array.from(chunk, (b) => b.toString(16).padStart(2, "0")).join(" ").padEnd(47, " ");
    const ascii = Array.from(chunk, (b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ".")).join("");
    lines.push(offset.toString(16).padStart(8, "0") + "  " + hex + "  " + ascii);
  }
  return lines.join("\n");
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Re-indents valid JSON text (`indent` spaces, or compact for null) by moving
 * whitespace only. Unlike JSON.stringify(JSON.parse()) it keeps big integers,
 * number spelling and duplicate keys exactly as written.
 */
export function reformatJson(text: string, indent: number | null): string {
  const newline = (depth: number) => (indent === null ? "" : "\n" + " ".repeat(depth * indent));
  const opensContainer = (s: string) => s.endsWith("{") || s.endsWith("[");
  let out = "";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (const ch of text) {
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") continue;
    const closing = ch === "}" || ch === "]";
    if (closing && opensContainer(out)) out += ch; // empty {} or []
    else if (closing) out += newline(--depth) + ch;
    else if (opensContainer(out)) out += newline(++depth) + ch;
    else if (ch === ",") out += "," + newline(depth);
    else if (ch === ":") out += indent === null ? ":" : ": ";
    else out += ch;
    if (ch === '"') inString = true;
  }
  return out;
}

/** Text shown in an editor for a value; NULL and DEFAULT start empty. */
export function editorText(value: PendingValue | undefined, kind: ValueKind): string {
  if (value === null || value === undefined || value === DEFAULT_VALUE) return "";
  if (value instanceof Uint8Array) return bytesToHex(value);
  if (kind === "json" && typeof value === "string" && isJson(value)) return reformatJson(value, 2);
  return String(value);
}

export type ParseError = "integer" | "number" | "boolean" | "json" | "uuid" | "hex" | "required";
export type ParseResult = { ok: true; value: Cell } | { ok: false; error: ParseError };

const INTEGER = /^[+-]?\d+$/;
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const SPECIAL_FLOAT = /^[+-]?(nan|infinity|inf)$/i;
const UUID = /^\{?[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}\}?$/i;

function parseNumber(text: string, kind: ValueKind, original: PendingValue | undefined): ParseResult {
  if (INTEGER.test(text) && (kind === "integer" || typeof original === "bigint")) return { ok: true, value: BigInt(text) };
  if (kind === "integer") return { ok: false, error: "integer" };
  if (!DECIMAL.test(text) && !SPECIAL_FLOAT.test(text)) return { ok: false, error: "number" };
  // Decimals stay text so NUMERIC precision survives; drivers convert.
  return { ok: true, value: typeof original === "number" ? Number(text) : text };
}

/**
 * Converts editor or pasted text into a cell for a column. Empty text is NULL
 * for non-text columns (an error when the column is NOT NULL) and the empty
 * string for text columns.
 */
export function parseInput(
  text: string,
  kind: ValueKind,
  engine: DatabaseEngine,
  original?: PendingValue,
  nullable?: boolean,
): ParseResult {
  const trimmed = text.trim();
  const textual = kind === "text" || kind === "longtext" || kind === "enum";
  if (!textual && (trimmed === "" || (trimmed === "NULL" && kind !== "json")))
    return nullable === false ? { ok: false, error: "required" } : { ok: true, value: null };
  const numericOriginal = typeof original === "bigint" || typeof original === "number";
  if (kind === "integer" || kind === "decimal" || (kind === "text" && numericOriginal && DECIMAL.test(trimmed)))
    return parseNumber(trimmed, kind, original);
  switch (kind) {
    case "boolean": {
      const parsed = booleanOf(trimmed);
      return parsed === null ? { ok: false, error: "boolean" } : { ok: true, value: booleanCell(parsed, engine, original) };
    }
    case "json":
      // Keep the text (numbers stay exact); compact it unless the stored value was multi-line.
      if (!isJson(trimmed)) return { ok: false, error: "json" };
      return { ok: true, value: typeof original === "string" && original.includes("\n") ? trimmed : reformatJson(trimmed, null) };
    case "uuid":
      return UUID.test(trimmed) ? { ok: true, value: trimmed } : { ok: false, error: "uuid" };
    case "binary": {
      const bytes = parseHex(trimmed);
      return bytes ? { ok: true, value: bytes } : { ok: false, error: "hex" };
    }
    case "date":
    case "datetime":
    case "time":
      return { ok: true, value: trimmed };
    default:
      return { ok: true, value: text };
  }
}

/** Which editor opens for a cell. Long or multi-line text gets the multi-line editor. */
export function editorKind(kind: ValueKind, value: PendingValue | undefined): EditorKind {
  if (kind === "boolean") return "boolean";
  if (kind === "json") return "json";
  if (kind === "binary" || value instanceof Uint8Array) return "binary";
  if (kind === "enum") return "enum";
  if (typeof value === "string" && (value.includes("\n") || value.length > LONG_INLINE_TEXT)) return "multiline";
  return "inline";
}
