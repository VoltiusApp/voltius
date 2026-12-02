// Copy and paste between the grid and spreadsheets. Text (de)serialization is
// delegated to exporters.ts; this module maps it onto grid coordinates.
import { clipboardText, parseClipboardTable } from "@/lib/database/exporters";
import type { Cell, DatabaseEngine, ExportInput } from "@/lib/database/types";
import { parseInput, type ValueKind } from "./cellValues";
import { DEFAULT_VALUE, type CellChange, type PendingValue } from "./pendingChanges";
import type { GridColumn, GridRange } from "./types";

export type CopyFormat = "tsv" | "csv" | "json" | "sql" | "markdown";

export interface CopySource {
  columns: readonly GridColumn[];
  /** Column indexes to copy, in display order. */
  columnIndexes: readonly number[];
  /** Display rows to copy, in order. */
  rowIndexes: readonly number[];
  value: (row: number, column: number) => PendingValue;
  engine: DatabaseEngine;
  table?: { schema: string; name: string };
}

/** Current values (pending edits included) as export input; DEFAULT cells become NULL. */
export function exportInputFor(source: CopySource): ExportInput {
  const rows: Cell[][] = source.rowIndexes.map((row) =>
    source.columnIndexes.map((column) => {
      const value = source.value(row, column);
      return value === DEFAULT_VALUE ? null : value;
    }),
  );
  return {
    columns: source.columnIndexes.map((column) => source.columns[column].name),
    rows,
    engine: source.engine,
    table: source.table,
  };
}

export function copyText(format: CopyFormat, source: CopySource): string {
  return clipboardText(format, exportInputFor(source));
}

export interface PasteTarget {
  /** Selection rectangle in view coordinates; its top-left cell is the paste anchor. */
  range: GridRange;
  /** View column → column index. */
  order: readonly number[];
  columns: readonly GridColumn[];
  kinds: readonly ValueKind[];
  engine: DatabaseEngine;
  /** Display rows (loaded + inserted). Pasting beyond them appends new rows. */
  rowCount: number;
  isDeleted: (row: number) => boolean;
  /** Current value of an existing cell, used to keep its representation. */
  current: (row: number, column: number) => PendingValue | undefined;
}

export interface PastePlan {
  cells: CellChange[];
  /** Values of rows to append (column index → value). */
  newRows: Map<number, PendingValue>[];
  /** Cells not pasted: read-only columns, deleted rows, outside the grid. */
  skipped: number;
  /** Cells whose text does not fit the column type. */
  invalid: number;
}

function emptyPlan(): PastePlan {
  return { cells: [], newRows: [], skipped: 0, invalid: 0 };
}

/** Cells covered by the paste: the whole range for a single value, else the clipboard block. */
function pasteCells(matrix: string[][], range: GridRange): { row: number; col: number; text: string }[] {
  const single = matrix.length === 1 && matrix[0].length === 1;
  const multi = range.r1 > range.r0 || range.c1 > range.c0;
  const out: { row: number; col: number; text: string }[] = [];
  if (single && multi) {
    for (let row = range.r0; row <= range.r1; row++)
      for (let col = range.c0; col <= range.c1; col++) out.push({ row, col, text: matrix[0][0] });
    return out;
  }
  matrix.forEach((line, i) => line.forEach((text, j) => out.push({ row: range.r0 + i, col: range.c0 + j, text })));
  return out;
}

/** Plans a paste of spreadsheet text into the grid. */
export function planPaste(text: string, target: PasteTarget): PastePlan {
  const matrix = parseClipboardTable(text);
  if (!matrix.length || !matrix.some((line) => line.length)) return emptyPlan();
  const plan = emptyPlan();
  for (const { row, col, text: cellText } of pasteCells(matrix, target.range)) {
    const column = target.order[col];
    const appended = row >= target.rowCount;
    if (column === undefined || !target.columns[column].writable || (!appended && target.isDeleted(row))) {
      plan.skipped++;
      continue;
    }
    const original = appended ? undefined : target.current(row, column);
    const parsed = parseInput(cellText, target.kinds[column], target.engine, original, target.columns[column].nullable !== false);
    if (!parsed.ok) {
      plan.invalid++;
      continue;
    }
    if (!appended) {
      plan.cells.push({ row, column, value: parsed.value });
      continue;
    }
    const index = row - target.rowCount;
    while (plan.newRows.length <= index) plan.newRows.push(new Map());
    plan.newRows[index].set(column, parsed.value);
  }
  return plan;
}
