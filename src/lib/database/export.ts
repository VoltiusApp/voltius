import type { DbColumn, DbTableExportFormat, DbValue } from "@/services/database";
import type { DatabaseEngine } from "@/types";
import { toTsv } from "./results";
import { quoteIdent, tableName, type TableRef } from "./sql";
import { cellText, quoteField } from "./values";

export type ResultExportFormat = DbTableExportFormat | "tsv" | "json" | "markdown";

interface FormatInfo { label: string; ext: string }

export const EXPORT_FORMAT: Record<ResultExportFormat, FormatInfo> = {
  csv: { label: "CSV", ext: "csv" },
  tsv: { label: "TSV", ext: "tsv" },
  json: { label: "JSON", ext: "json" },
  ndjson: { label: "NDJSON", ext: "ndjson" },
  sql: { label: "SQL INSERT", ext: "sql" },
  markdown: { label: "Markdown", ext: "md" },
  xlsx: { label: "Excel", ext: "xlsx" },
  html: { label: "HTML", ext: "html" },
};

/** Written by the backend: the rows travel to it instead of being formatted here. */
export const BACKEND_RESULT_FORMATS = ["xlsx", "html"] as const satisfies readonly ResultExportFormat[];
export type BackendResultFormat = (typeof BACKEND_RESULT_FORMATS)[number];
export type TextResultFormat = Exclude<ResultExportFormat, BackendResultFormat>;
export const isBackendResultFormat = (format: ResultExportFormat): format is BackendResultFormat =>
  (BACKEND_RESULT_FORMATS as readonly ResultExportFormat[]).includes(format);

export const AGENT_EXPORT_FORMATS = ["csv", "tsv", "json", "ndjson", "sql", "markdown"] as const satisfies readonly TextResultFormat[];
export const RESULT_EXPORT_FORMATS = [...AGENT_EXPORT_FORMATS, ...BACKEND_RESULT_FORMATS] as const satisfies readonly ResultExportFormat[];
export const TABLE_EXPORT_FORMATS: readonly DbTableExportFormat[] = ["csv", "ndjson", "sql", "xlsx", "html"];

export const exportFileName = (base: string, format: ResultExportFormat) => `${base}.${EXPORT_FORMAT[format].ext}`;

export const RESULTS_TABLE = "results";

/** The INSERT target: the source table when there is one, else a placeholder. */
export const insertTarget = (engine: DatabaseEngine, ref: TableRef | null) =>
  ref ? tableName(engine, ref) : quoteIdent(engine, RESULTS_TABLE);

export interface ExportSource {
  engine: DatabaseEngine;
  /** Quoted target of the SQL INSERT statements. */
  table: string;
  columns: readonly DbColumn[];
  rows: readonly DbValue[][];
}

// Cells stay exact, formula-looking text included, so exports round-trip into databases.
const csvField = (s: string) => quoteField(s, /^$|[",\r\n]/);
const csvCell = (v: DbValue) => (v.t === "null" ? "" : csvField(cellText(v)));

function sqlString(engine: DatabaseEngine, s: string): string {
  const quoted = s.replace(/'/g, "''");
  if (engine === "mysql" || engine === "mariadb") return `'${quoted.replace(/\\/g, "\\\\")}'`;
  return engine === "mssql" ? `N'${quoted}'` : `'${quoted}'`;
}

export function sqlLiteral(engine: DatabaseEngine, v: DbValue): string {
  const numericBool = engine === "mssql" || engine === "sqlite";
  switch (v.t) {
    case "null": return "NULL";
    case "bool": return numericBool ? (v.v ? "1" : "0") : (v.v ? "TRUE" : "FALSE");
    case "int": return String(v.v);
    case "float": return Number.isFinite(v.v) ? String(v.v) : sqlString(engine, String(v.v));
    case "text": return sqlString(engine, v.v);
    case "text_preview": return sqlString(engine, v.v.text);
    case "bytes":
      if (engine === "postgres") return `'\\x${v.v.hex}'::bytea`;
      return engine === "mssql" ? `0x${v.v.hex}` : `X'${v.v.hex}'`;
  }
}

/** NaN and the infinities become their names, as the backend's streamed export writes them. */
export function jsonValue(v: DbValue): unknown {
  if (v.t === "null") return null;
  if (v.t === "text_preview") return v.v.text;
  if (v.t === "bytes" || (v.t === "float" && !Number.isFinite(v.v))) return cellText(v);
  return v.v;
}

/** Repeated column names (a join's two `id`s) get a numeric suffix so no value is lost. */
export function uniqueKeys(columns: readonly DbColumn[]): string[] {
  const seen = new Map<string, number>();
  return columns.map(({ name }) => {
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return n === 1 ? name : `${name}_${n}`;
  });
}

const markdownCell = (s: string) => s.replace(/[\\|]/g, "\\$&").replace(/\r?\n|\r/g, "<br>");

export const hasTextPreviews = (rows: readonly DbValue[][]): boolean => rows.some((r) => r.some((v) => v.t === "text_preview"));

export function hasBytePreviews(rows: readonly DbValue[][]): boolean {
  return rows.some((r) => r.some((v) => v.t === "bytes" && v.v.hex.length < v.v.len * 2));
}

export function formatResults(format: TextResultFormat, { engine, table, columns, rows }: ExportSource): string {
  const objects = () => {
    const keys = uniqueKeys(columns);
    return rows.map((r) => Object.fromEntries(keys.map((k, i) => [k, jsonValue(r[i])])));
  };
  switch (format) {
    case "csv":
      return [columns.map((c) => csvField(c.name)), ...rows.map((r) => r.map(csvCell))].map((cells) => `${cells.join(",")}\r\n`).join("");
    case "tsv":
      return `${toTsv(columns, rows)}\n`;
    case "json":
      return `${JSON.stringify(objects(), null, 2)}\n`;
    case "ndjson":
      return objects().map((o) => `${JSON.stringify(o)}\n`).join("");
    case "sql": {
      const names = columns.map((c) => quoteIdent(engine, c.name)).join(", ");
      return rows.map((r) => `INSERT INTO ${table} (${names}) VALUES (${r.map((v) => sqlLiteral(engine, v)).join(", ")});\n`).join("");
    }
    case "markdown": {
      const line = (cells: string[]) => `| ${cells.join(" | ")} |\n`;
      const body = rows.map((r) => line(r.map((v) => markdownCell(v.t === "null" ? "NULL" : cellText(v)))));
      return [line(columns.map((c) => markdownCell(c.name))), line(columns.map(() => "---")), ...body].join("");
    }
  }
}
