import { describe, expect, it } from "vitest";
import type { Cell } from "@/lib/database/gridEdits";
import { copyText, exportInputFor, planPaste, type PasteTarget } from "./gridClipboard";
import { DEFAULT_VALUE, emptyChanges, insertRow, valueAt } from "./pendingChanges";
import type { GridColumn } from "./types";

// Runs against the real exporters.ts (owned and unit-tested there); these
// tests cover how the grid maps clipboard tables onto cells and rows.

const columns: GridColumn[] = [
  { name: "id", type: "integer", writable: false, primaryKeyOrdinal: 1 },
  { name: "name", type: "varchar(20)", writable: true },
  { name: "qty", type: "integer", writable: true },
  { name: "active", type: "boolean", writable: true },
];
const rows: Cell[][] = [
  [1n, "a", 10n, "t"],
  [2n, "b", 20n, "f"],
];

function target(range: PasteTarget["range"], extra: Partial<PasteTarget> = {}): PasteTarget {
  return {
    range,
    order: [0, 1, 2, 3],
    columns,
    kinds: ["integer", "text", "integer", "boolean"],
    engine: "postgresql",
    rowCount: rows.length,
    isDeleted: () => false,
    current: (row, column) => rows[row]?.[column],
    ...extra,
  };
}

describe("exportInputFor / copyText", () => {
  it("copies the selected rows and columns in display order with pending values", () => {
    const changes = insertRow(emptyChanges(), new Map([[1, "new"]]));
    const source = {
      columns,
      columnIndexes: [2, 1],
      rowIndexes: [0, 2],
      value: (row: number, column: number) => valueAt(changes, rows, row, column),
      engine: "postgresql" as const,
      table: { schema: "public", name: "items" },
    };
    const input = exportInputFor(source);
    expect(input.columns).toEqual(["qty", "name"]);
    // DEFAULT cells of the inserted row are copied as NULL.
    expect(input.rows).toEqual([[10n, "a"], [null, "new"]]);
    expect(input.table).toEqual({ schema: "public", name: "items" });
    expect(copyText("csv", source).split(/\r?\n/).slice(0, 3)).toEqual(["qty,name", "10,a", ",new"]);
    expect(copyText("tsv", source).split(/\r?\n/)[0]).toBe("10\ta");
    expect(input.rows.flat()).not.toContain(DEFAULT_VALUE);
  });
});

describe("planPaste", () => {
  it("pastes a block at the anchor with typed conversion", () => {
    const plan = planPaste("x\t11\ny\t22\n", target({ r0: 0, r1: 0, c0: 1, c1: 1 }));
    expect(plan.cells).toEqual([
      { row: 0, column: 1, value: "x" },
      { row: 0, column: 2, value: 11n },
      { row: 1, column: 1, value: "y" },
      { row: 1, column: 2, value: 22n },
    ]);
    expect(plan.newRows).toEqual([]);
  });

  it("fills a multi-cell selection with a single value", () => {
    const plan = planPaste("7", target({ r0: 0, r1: 1, c0: 2, c1: 2 }));
    expect(plan.cells).toEqual([
      { row: 0, column: 2, value: 7n },
      { row: 1, column: 2, value: 7n },
    ]);
  });

  it("appends new rows when pasting beyond the end", () => {
    const plan = planPaste("p\t1\nq\t2\nr\t3", target({ r0: 1, r1: 1, c0: 1, c1: 1 }));
    expect(plan.cells).toHaveLength(2);
    expect(plan.newRows).toEqual([
      new Map<number, unknown>([[1, "q"], [2, 2n]]),
      new Map<number, unknown>([[1, "r"], [2, 3n]]),
    ]);
  });

  it("skips read-only columns, deleted rows and cells outside the grid", () => {
    const plan = planPaste("9\tz\t1\ttrue\textra", target({ r0: 0, r1: 0, c0: 0, c1: 0 }));
    expect(plan.cells.map((c) => c.column)).toEqual([1, 2, 3]);
    expect(plan.skipped).toBe(2);
    const deleted = planPaste("z", target({ r0: 1, r1: 1, c0: 1, c1: 1 }, { isDeleted: (row) => row === 1 }));
    expect(deleted.cells).toEqual([]);
    expect(deleted.skipped).toBe(1);
  });

  it("counts values that do not fit the column type", () => {
    const plan = planPaste("many\tmaybe", target({ r0: 0, r1: 0, c0: 2, c1: 2 }));
    expect(plan.invalid).toBe(2);
    expect(plan.cells).toEqual([]);
  });

  it("keeps the boolean representation the driver returned", () => {
    const plan = planPaste("true", target({ r0: 0, r1: 0, c0: 3, c1: 3 }));
    expect(plan.cells).toEqual([{ row: 0, column: 3, value: "t" }]);
  });

  it("respects hidden and reordered columns through the view order", () => {
    const plan = planPaste("5\tn", target({ r0: 0, r1: 0, c0: 0, c1: 0 }, { order: [2, 1] }));
    expect(plan.cells).toEqual([
      { row: 0, column: 2, value: 5n },
      { row: 0, column: 1, value: "n" },
    ]);
  });

  it("ignores an empty clipboard", () => {
    expect(planPaste("", target({ r0: 0, r1: 0, c0: 1, c1: 1 })).cells).toEqual([]);
  });
});
