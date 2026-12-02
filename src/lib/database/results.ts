import type { DbColumn, DbValue } from "@/services/database";
import { cellText } from "./values";

export function filterRows(rows: readonly DbValue[][], query: string): number[] {
  const needle = query.trim().toLowerCase();
  const all = rows.map((_, i) => i);
  if (!needle) return all;
  return all.filter((i) => rows[i].some((v) => v.t !== "null" && cellText(v).toLowerCase().includes(needle)));
}

export function matchRanges(text: string, query: string): [number, number][] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const hay = text.toLowerCase();
  const ranges: [number, number][] = [];
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
    ranges.push([at, at + needle.length]);
  }
  return ranges;
}

const tsvField = (s: string) => (/[\t\n\r"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

export function toTsv(columns: readonly DbColumn[], rows: readonly (readonly DbValue[])[]): string {
  const lines = [columns.map((c) => tsvField(c.name)), ...rows.map((r) => r.map((v) => tsvField(cellText(v))))];
  return lines.map((cells) => cells.join("\t")).join("\n");
}

export const CARD_TITLE_COLUMNS = 2;

export function cardTitle(
  row: readonly DbValue[],
  labels: { null: string; default: string },
  unset: ReadonlySet<number> = new Set(),
): string {
  return row
    .slice(0, CARD_TITLE_COLUMNS)
    .map((v, i) => (unset.has(i) ? labels.default : v.t === "null" ? labels.null : cellText(v)))
    .join(" · ");
}
