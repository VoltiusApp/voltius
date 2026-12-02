// Result serialization for file export and clipboard copy.
//
// CONTRACT: shared by the result panel, the grid and the dump tool.
import type { Cell, DatabaseEngine, ExportFormat, ExportInput } from "./types.ts";
import { identifier } from "./gridEdits.ts";
import { sqlLiteral } from "./sqlExport.ts";
import { FORMULA, xlsxWorkbook } from "./xlsx.ts";
import { base64, hex } from "./textCodec.ts";
import { qualifiedName } from "./metadata.ts";

export const exportFormats: readonly ExportFormat[] = [
  "csv",
  "tsv",
  "json",
  "ndjson",
  "sql",
  "markdown",
  "html",
  "xlsx",
];

const EXTENSIONS: Record<ExportFormat, string> = {
  csv: "csv",
  tsv: "tsv",
  json: "json",
  ndjson: "ndjson",
  sql: "sql",
  markdown: "md",
  html: "html",
  xlsx: "xlsx",
};

/** File extension without the dot. */
export function extensionFor(format: ExportFormat): string {
  return EXTENSIONS[format];
}

/** Display text for one cell in grids and previews. */
export function cellText(value: Cell, maxLength?: number): string {
  const limit = maxLength !== undefined && maxLength > 0 ? Math.floor(maxLength) : 0;
  let text: string;
  if (value === null) text = "NULL";
  else if (value instanceof Uint8Array)
    text = "0x" + hex(limit ? value.subarray(0, Math.ceil(limit / 2) + 1) : value);
  else text = String(value);
  if (!limit || text.length <= limit) return text;
  let cut = limit - 1;
  // Never split a surrogate pair.
  if (cut > 0 && /[\ud800-\udbff]/.test(text[cut - 1])) cut--;
  return text.slice(0, cut) + "…";
}

/** Plain text of a value in delimited formats: NULL empty, bytes as hex. */
function plainText(value: Cell): string {
  if (value === null) return "";
  if (value instanceof Uint8Array) return hex(value);
  return String(value);
}

interface Delimited {
  separator: string;
  newline: string;
  header: boolean;
  /** Prefix text that a spreadsheet would run as a formula with `'`. */
  neutralize: boolean;
  /** Quote every text field (NULL stays an empty, unquoted field). */
  quoteText: boolean;
  /** Terminate the last line too. */
  trailing: boolean;
}

function delimited(input: ExportInput, options: Delimited): string {
  const field = (value: Cell): string => {
    if (value === null) return "";
    if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") return String(value);
    let text = plainText(value);
    if (options.neutralize && FORMULA.test(text)) text = "'" + text;
    const quote = options.quoteText || text.includes(options.separator) || /["\r\n]/.test(text);
    return quote ? '"' + text.replaceAll('"', '""') + '"' : text;
  };
  const lines = input.rows.map((row) => row.map(field).join(options.separator));
  if (options.header && input.columns.length) lines.unshift(input.columns.map(field).join(options.separator));
  return lines.join(options.newline) + (options.trailing && lines.length ? options.newline : "");
}

function jsonValue(value: Cell): unknown {
  if (typeof value === "bigint")
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value.toString();
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (value instanceof Uint8Array) return base64(value);
  return value;
}

/** Column names made unique for object keys: id, id_2, id_3. */
function uniqueNames(columns: string[]): string[] {
  const seen = new Map<string, number>();
  return columns.map((name) => {
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return count === 1 ? name : name + "_" + count;
  });
}

/** Array of objects keyed by column (arrays of values when there are no column names). */
function jsonText(input: ExportInput): string {
  const names = uniqueNames(input.columns);
  const rows = input.rows.map((row) =>
    names.length ? Object.fromEntries(names.map((name, i) => [name, jsonValue(row[i] ?? null)])) : row.map(jsonValue),
  );
  return JSON.stringify(rows, null, 2);
}

/**
 * The typed NDJSON of the backend's table export and typedImport.ts: a
 * `{"columns": [...]}` header line, then one array of wire cells per row.
 * (Mirrors client.encode, which cannot be imported here without Tauri.)
 */
export function wireCell(value: Cell): { type: string; value?: string } {
  if (value === null) return { type: "null" };
  if (value instanceof Uint8Array) return { type: "blob", value: base64(value) };
  if (typeof value === "bigint") return { type: "integer", value: value.toString() };
  if (typeof value === "number") return { type: "real", value: String(value) };
  return { type: "text", value: String(value) };
}

function ndjsonText(input: ExportInput): string {
  const lines = [JSON.stringify({ columns: input.columns })];
  for (const row of input.rows) lines.push(JSON.stringify(row.map(wireCell)));
  return lines.join("\n") + "\n";
}

/** Quoted target of exported INSERTs; `result` when the rows have no table. */
function insertTarget(engine: DatabaseEngine, table: ExportInput["table"]): string {
  return table ? qualifiedName(engine, table) : identifier(engine, "result");
}

/**
 * INSERT statements with `batchSize` rows each (multi-row VALUES), using the
 * insertScript literal rules. Unnamed columns are called column1, column2, ...
 * `beforeValues` goes between the column list and VALUES (e.g. PostgreSQL's
 * OVERRIDING SYSTEM VALUE for identity columns).
 */
export function insertStatements(
  engine: DatabaseEngine,
  target: string,
  columns: readonly string[],
  rows: readonly (readonly Cell[])[],
  batchSize = 1,
  beforeValues = "",
): string[] {
  const size = Math.max(1, Math.min(1000, Math.floor(batchSize) || 1));
  const names = columns.map((name, i) => identifier(engine, name || "column" + (i + 1)));
  const list = (names.length ? " (" + names.join(", ") + ")" : "") + (beforeValues ? " " + beforeValues : "");
  const tuple = (row: readonly Cell[]) => "(" + row.map((value) => sqlLiteral(engine, value)).join(", ") + ")";
  const out: string[] = [];
  for (let i = 0; i < rows.length; i += size) {
    const batch = rows.slice(i, i + size);
    out.push(
      batch.length === 1
        ? "INSERT INTO " + target + list + " VALUES " + tuple(batch[0]) + ";"
        : "INSERT INTO " + target + list + " VALUES\n  " + batch.map(tuple).join(",\n  ") + ";",
    );
  }
  return out;
}

function sqlText(input: ExportInput): string {
  return insertStatements(input.engine, insertTarget(input.engine, input.table), input.columns, input.rows).join("\n");
}

function markdownText(input: ExportInput): string {
  const width = input.rows.reduce((max, row) => Math.max(max, row.length), input.columns.length);
  if (!width) return "";
  const header = Array.from({ length: width }, (_, i) => input.columns[i] || "column" + (i + 1));
  const escape = (text: string) => text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r\n|\r|\n/g, "<br>");
  const show = (value: Cell) => (value === null ? "NULL" : escape(plainText(value)));
  const numeric = header.map((_, i) => {
    const values = input.rows.map((row) => row[i] ?? null).filter((v) => v !== null);
    return values.length > 0 && values.every((v) => typeof v === "number" || typeof v === "bigint");
  });
  const line = (cells: string[]) => "| " + cells.join(" | ") + " |";
  return [
    line(header.map(escape)),
    line(numeric.map((n) => (n ? "---:" : "---"))),
    ...input.rows.map((row) => line(header.map((_, i) => show(row[i] ?? null)))),
  ].join("\n");
}

function htmlEscape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function htmlText(input: ExportInput): string {
  const title = htmlEscape(input.table ? input.table.name : "Result");
  const cell = (value: Cell) => {
    if (value === null) return '<td class="null">NULL</td>';
    const numeric = typeof value === "number" || typeof value === "bigint";
    return (numeric ? '<td class="n">' : "<td>") + htmlEscape(plainText(value)) + "</td>";
  };
  return [
    "<!DOCTYPE html>",
    '<html><head><meta charset="utf-8"><title>' + title + "</title>",
    "<style>body{font:13px system-ui,sans-serif}table{border-collapse:collapse}" +
      "th,td{border:1px solid #ccc;padding:4px 8px;text-align:left;vertical-align:top;white-space:pre-wrap}" +
      "th{background:#f3f3f3}td.n{text-align:right}td.null{color:#888;font-style:italic}</style>",
    "</head><body><table>",
    "<thead><tr>" + input.columns.map((c) => "<th>" + htmlEscape(c) + "</th>").join("") + "</tr></thead>",
    "<tbody>",
    ...input.rows.map((row) => "<tr>" + row.map(cell).join("") + "</tr>"),
    "</tbody></table></body></html>",
    "",
  ].join("\n");
}

/**
 * Serializes rows. Text formats return a string, xlsx returns the bytes of an
 * Office Open XML workbook. CSV/TSV/XLSX neutralize spreadsheet formulas.
 */
export function serialize(
  format: ExportFormat,
  input: ExportInput,
): string | Uint8Array {
  switch (format) {
    case "csv":
      return delimited(input, { separator: ",", newline: "\r\n", header: true, neutralize: true, quoteText: true, trailing: true });
    case "tsv":
      return delimited(input, { separator: "\t", newline: "\r\n", header: true, neutralize: true, quoteText: false, trailing: true });
    case "json":
      return jsonText(input) + "\n";
    case "ndjson":
      return ndjsonText(input);
    case "sql":
      return input.rows.length ? sqlText(input) + "\n" : "";
    case "markdown":
      return markdownText(input) + "\n";
    case "html":
      return htmlText(input);
    case "xlsx":
      return xlsxWorkbook(input.columns, input.rows, input.table?.name ?? "Result");
  }
}

/**
 * Text for the clipboard: TSV by default so it pastes into spreadsheets.
 * TSV carries values only (no header row) so it pastes back into the grid;
 * CSV, JSON, SQL and Markdown include the column names. Clipboard text is
 * not formula-neutralized: it must round-trip exact values.
 */
export function clipboardText(
  format: "tsv" | "csv" | "json" | "sql" | "markdown",
  input: ExportInput,
): string {
  switch (format) {
    case "tsv":
      return delimited(input, { separator: "\t", newline: "\n", header: false, neutralize: false, quoteText: false, trailing: false });
    case "csv":
      return delimited(input, { separator: ",", newline: "\n", header: true, neutralize: false, quoteText: false, trailing: false });
    case "json":
      return jsonText(input);
    case "sql":
      return sqlText(input);
    case "markdown":
      return markdownText(input);
  }
}

/**
 * RFC 4180 style records: quoted fields with doubled quotes, CRLF/LF/CR line
 * ends, a final line break optional. `strict` rejects an unterminated quote
 * and text after a closing quote; otherwise such text is kept literally.
 */
export function parseDelimited(text: string, separator: string, strict: boolean): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let wasQuoted = false;
  let closed = false;
  const finish = () => {
    record.push(field);
    field = "";
    wasQuoted = false;
    closed = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === separator) finish();
    else if (c === "\r" || c === "\n") {
      finish();
      records.push(record);
      record = [];
      if (c === "\r" && text[i + 1] === "\n") i++;
    } else if (c === '"' && !field && !wasQuoted) {
      quoted = true;
      wasQuoted = true;
    } else {
      if (closed && strict) throw Error("Unexpected text after a closing quote in line " + (records.length + 1));
      field += c;
    }
  }
  if (quoted && strict) throw Error("Unterminated quoted field in line " + (records.length + 1));
  if (field || record.length || wasQuoted) {
    finish();
    records.push(record);
  }
  return records;
}

/** Parses pasted spreadsheet/TSV/CSV text into rows of cells (strings). */
export function parseClipboardTable(text: string): string[][] {
  const body = text.replace(/\r\n$|\n$|\r$/, "");
  if (!body) return text ? [[""]] : [];
  if (body.includes("\t")) return parseDelimited(body, "\t", false);
  if (!/[\r\n]/.test(body)) return [[body]];
  const csv = parseDelimited(body, ",", false);
  const width = csv[0].length;
  if (width > 1 && csv.every((row) => row.length === width)) return csv;
  // One column; quoted multi-line cells (as spreadsheets copy them) stay whole.
  return parseDelimited(body, "\t", false);
}
