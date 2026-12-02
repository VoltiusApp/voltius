// One executed statement as the result panel shows it.
import type { ResultSet, Statement } from "@/lib/database/types";

export interface ExecutedResult {
  id: string;
  /** Statement text as written by the user. */
  statement: string;
  /** What actually ran (named parameters bound). */
  bound: Statement;
  /** Offset of the statement inside the editor document. */
  from?: number;
  /** Result sets; empty when the statement failed. */
  sets: ResultSet[];
  error?: string;
  elapsedMs: number;
  /** Row limit the statement ran with. */
  maxRows: number;
  /** Only reads, so it may be re-run (e.g. "load all"). */
  readOnly: boolean;
  kind: "query" | "explain";
  at: number;
}

let counter = 0;
export function newResultId(): string {
  counter += 1;
  return "r-" + Date.now().toString(36) + "-" + counter;
}

/** Rows returned by the last result set, or affected rows, or null. */
export function rowsOfResult(result: ExecutedResult): number | null {
  const last = result.sets[result.sets.length - 1];
  if (!last) return null;
  if (last.columns.length) return last.rows.length;
  return last.affected;
}

/** Result sets that carry columns (shown as grids). */
export function gridSets(result: ExecutedResult): ResultSet[] {
  return result.sets.filter((set) => set.columns.length > 0);
}
