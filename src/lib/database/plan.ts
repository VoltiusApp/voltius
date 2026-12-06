import type { DbColumn, DbEvent, DbValue } from "@/services/database";
import type { DatabaseEngine } from "@/types";
import { cellText } from "./values";

export interface PlanSet { columns: DbColumn[]; rows: DbValue[][] }
export interface DbPlan { text: string; elapsedMs: number | null }

const shown = (v: DbValue | undefined) => (v === undefined ? "" : v.t === "null" ? "NULL" : cellText(v));

/** SQLite's EXPLAIN QUERY PLAN rows (id, parent, notused, detail), drawn as its shell draws them. */
function sqliteTree(rows: readonly DbValue[][]): string[] {
  const children = new Map<string, DbValue[][]>();
  for (const row of rows) {
    const parent = shown(row[1]);
    const siblings = children.get(parent) ?? [];
    siblings.push(row);
    children.set(parent, siblings);
  }
  const lines = ["QUERY PLAN"];
  const walk = (parent: string, indent: string) => {
    const kids = children.get(parent) ?? [];
    kids.forEach((row, i) => {
      const last = i === kids.length - 1;
      lines.push(`${indent}${last ? "`--" : "|--"}${shown(row[3])}`);
      walk(shown(row[0]), indent + (last ? "   " : "|  "));
    });
  };
  walk("0", "");
  return lines;
}

function textTable(set: PlanSet): string[] {
  const cells = [set.columns.map((c) => c.name), ...set.rows.map((r) => set.columns.map((_, i) => shown(r[i])))];
  const widths = set.columns.map((_, i) => Math.max(...cells.map((row) => row[i].length)));
  const line = (row: string[]) => row.map((cell, i) => cell.padEnd(widths[i])).join(" | ").trimEnd();
  return [line(cells[0]), widths.map((w) => "-".repeat(w)).join("-+-"), ...cells.slice(1).map(line)];
}

function setLines(engine: DatabaseEngine, set: PlanSet): string[] {
  if (set.columns.length === 1) return set.rows.map((r) => shown(r[0]));
  if (engine === "sqlite" && set.columns.length === 4) return sqliteTree(set.rows);
  return textTable(set);
}

export function planText(engine: DatabaseEngine, sets: readonly PlanSet[]): string {
  return sets.map((set) => setLines(engine, set).join("\n")).join("\n\n");
}

/** Keeps every result set a plan arrives in: SQL Server sends the statement's text before its plan. */
export function planReader(engine: DatabaseEngine) {
  const sets: PlanSet[] = [];
  let elapsedMs: number | null = null;
  return {
    onEvent: (event: DbEvent) => {
      if (event.kind === "begin_result") sets.push({ columns: event.columns, rows: [] });
      else if (event.kind === "rows") sets[sets.length - 1]?.rows.push(...event.rows);
      else elapsedMs = event.summary.elapsed_ms;
    },
    plan: (): DbPlan => ({ text: planText(engine, sets), elapsedMs }),
  };
}
