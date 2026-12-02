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

export function cellText(v: DbValue): string {
  switch (v.t) {
    case "null": return "";
    case "bool": return v.v ? "true" : "false";
    case "int":
    case "float": return String(v.v);
    case "text": return v.v;
    case "bytes": return `0x${v.v.hex}${v.v.hex.length / 2 < v.v.len ? "…" : ""}`;
  }
}

export function columnKind(column: DbColumn, rows: readonly DbValue[][], index: number): ColumnKind {
  const first = rows.find((r) => r[index]?.t !== "null")?.[index];
  const family = typeFamily(column.type_name);
  if (first?.t === "bytes" || MONO_FAMILIES.has(family)) return "mono";
  if (first?.t === "int" || first?.t === "float" || family === "number") return "number";
  return "text";
}

const CHAR_PX = 7.5;
const MIN_COLUMN_PX = 64;
const MAX_COLUMN_PX = 360;
const SAMPLE_ROWS = 200;

/** Fixed track widths: virtualized rows are separate grids, so `auto` tracks would not line up. */
export function columnWidths(columns: readonly DbColumn[], rows: readonly DbValue[][]): number[] {
  const sample = rows.slice(0, SAMPLE_ROWS);
  return columns.map((c, i) => {
    const header = (c.name.length + c.type_name.length * 0.8) * CHAR_PX + 12;
    const longest = sample.reduce((max, r) => Math.max(max, r[i] ? cellText(r[i]).length : 0), 0);
    return Math.round(Math.min(MAX_COLUMN_PX, Math.max(MIN_COLUMN_PX, header, longest * CHAR_PX + 16)));
  });
}
