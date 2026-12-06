import type { DbColumn, DbValue } from "@/services/database";

export type TypeFamily = "number" | "time" | "bool" | "json" | "binary" | "uuid" | "network" | "text";
export type ColumnKind = "number" | "mono" | "text";

const FAMILIES: [TypeFamily, RegExp][] = [
  ["time", /date|time|interval/i],
  ["binary", /binary|blob|bytea|^image$/i],
  ["json", /json/i],
  ["uuid", /uuid|uniqueidentifier/i],
  ["network", /inet|cidr|macaddr/i],
  ["bool", /^bool|^bit$/i],
  ["number", /^(tiny|small|medium|big)?(int|integer|serial)\d*\b|^(numeric|decimal|real|double|float|money|smallmoney|number)/i],
];

const MONO_FAMILIES: ReadonlySet<TypeFamily> = new Set(["time", "binary", "json", "uuid", "network"]);

export function typeFamily(typeName: string): TypeFamily {
  return FAMILIES.find(([, re]) => re.test(typeName))?.[0] ?? "text";
}

export const quoteField = (s: string, needs: RegExp) => (needs.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

export function cellText(v: DbValue): string {
  switch (v.t) {
    case "null": return "";
    case "bool": return v.v ? "true" : "false";
    case "int":
    case "float": return String(v.v);
    case "text": return v.v;
    case "text_preview": return `${v.v.text}…`;
    case "bytes": return `0x${v.v.hex}${isPreview(v) ? "…" : ""}`;
  }
}

/** Only part of the value was loaded. */
export const isPreview = (v: DbValue): boolean =>
  v.t === "text_preview" || (v.t === "bytes" && v.v.hex.length / 2 < v.v.len);

export function columnKind(column: DbColumn, rows: readonly DbValue[][], index: number): ColumnKind {
  const first = rows.find((r) => r[index]?.t !== "null")?.[index];
  const family = typeFamily(column.type_name);
  if (first?.t === "bytes" || first?.t === "bool" || MONO_FAMILIES.has(family)) return "mono";
  if (first?.t === "int" || first?.t === "float" || family === "number") return "number";
  return "text";
}

export type TextFont = "label" | "type" | ColumnKind;
export type MeasureText = (text: string, font: TextFont) => number;

const MIN_COLUMN_PX = 64;
const MAX_COLUMN_PX = 360;
const SAMPLE_ROWS = 200;
const MEASURE_CHARS = 80;
const CELL_PAD_PX = 16;
const HEADER_GAP_PX = 4;
const SLACK_PX = 4;
/** The dot before `true` / `false`, and its gap. */
const BOOL_MARK_PX = 10;

/** Fixed track minimums: virtualized rows are separate grids, so `auto` tracks would not line up. */
export function columnWidths(columns: readonly DbColumn[], rows: readonly DbValue[][], kinds: readonly ColumnKind[], measure: MeasureText): number[] {
  const sample = rows.slice(0, SAMPLE_ROWS);
  return columns.map((c, i) => {
    const header = measure(c.name, "label") + HEADER_GAP_PX + measure(c.type_name, "type");
    const cell = sample.reduce((max, r) => {
      const v = r[i];
      if (!v || v.t === "null") return max;
      return Math.max(max, measure(cellText(v).slice(0, MEASURE_CHARS), kinds[i]) + (v.t === "bool" ? BOOL_MARK_PX : 0));
    }, 0);
    const pad = CELL_PAD_PX + SLACK_PX;
    return Math.ceil(Math.min(MAX_COLUMN_PX, Math.max(MIN_COLUMN_PX, header + pad, cell + pad)));
  });
}

export function gridTemplate(widths: readonly number[]): string {
  return widths.map((w) => `minmax(${w}px, ${w}fr)`).join(" ");
}
