import { useMemo } from "react";
import type { DbValue } from "@/services/database";
import type { DbResult } from "@/stores/databaseStore";
import { filterRows } from "@/lib/database/results";
import { columnKind, type ColumnKind } from "@/lib/database/values";

const NO_ROWS: DbValue[][] = [];

export function useResultsView(result: DbResult | null, filter: string): { indices: number[]; kinds: ColumnKind[] } {
  const rows = result?.rows ?? NO_ROWS;
  const columns = result?.columns;
  const indices = useMemo(() => filterRows(rows, filter), [rows, filter]);
  const kinds = useMemo(() => columns?.map((c, i) => columnKind(c, rows, i)) ?? [], [columns, rows]);
  return { indices, kinds };
}
