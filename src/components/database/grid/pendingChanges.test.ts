import { describe, expect, it } from "vitest";
import type { Cell } from "@/lib/database/gridEdits";
import {
  DEFAULT_VALUE,
  changeCount,
  displayRowCount,
  duplicateRow,
  emptyChanges,
  hasChanges,
  insertRow,
  isCellChanged,
  rebaseAfterReload,
  revertCell,
  revertRows,
  rowStatus,
  setCell,
  setCells,
  toGridEdits,
  toggleDelete,
  valueAt,
} from "./pendingChanges";
import type { GridColumn } from "./types";

const rows: Cell[][] = [
  [1n, "alice", "a@example.com"],
  [2n, "bob", null],
  [3n, "carol", "c@example.com"],
];
const columns: GridColumn[] = [
  { name: "id", type: "bigint", writable: true, primaryKeyOrdinal: 1 },
  { name: "name", type: "text", writable: true },
  { name: "email", type: "text", writable: true, nullable: true },
];

describe("pendingChanges", () => {
  it("starts empty and rebases to empty after a reload", () => {
    const changes = setCell(emptyChanges(), rows, 0, 1, "x");
    expect(hasChanges(emptyChanges())).toBe(false);
    expect(hasChanges(changes)).toBe(true);
    expect(hasChanges(rebaseAfterReload(changes))).toBe(false);
  });

  it("records an edited cell and exposes its current value", () => {
    const changes = setCell(emptyChanges(), rows, 1, 2, "bob@example.com");
    expect(valueAt(changes, rows, 1, 2)).toBe("bob@example.com");
    expect(valueAt(changes, rows, 1, 1)).toBe("bob");
    expect(isCellChanged(changes, rows, 1, 2)).toBe(true);
    expect(isCellChanged(changes, rows, 1, 1)).toBe(false);
    expect(rowStatus(changes, rows, 1)).toBe("updated");
    expect(changeCount(changes)).toBe(1);
  });

  it("drops an edit that restores the loaded value, including binary values", () => {
    const binaryRows: Cell[][] = [[1n, new Uint8Array([1, 2])]];
    let changes = setCell(emptyChanges(), binaryRows, 0, 1, new Uint8Array([3]));
    expect(changeCount(changes)).toBe(1);
    changes = setCell(changes, binaryRows, 0, 1, new Uint8Array([1, 2]));
    expect(changeCount(changes)).toBe(0);
    expect(changes.updates.size).toBe(0);
  });

  it("returns the same object for no-op changes so they create no undo step", () => {
    const changes = setCell(emptyChanges(), rows, 0, 1, "x");
    expect(setCell(changes, rows, 0, 1, "x")).toBe(changes);
    expect(setCell(changes, rows, 1, 1, "bob")).toBe(changes);
    expect(toggleDelete(changes, rows, [])).toBe(changes);
    expect(revertRows(changes, rows, [2])).toBe(changes);
    const withRow = insertRow(changes);
    expect(setCell(withRow, rows, 3, 1, DEFAULT_VALUE)).toBe(withRow);
  });

  it("keeps other rows' maps shared after an update (memoized rows stay valid)", () => {
    const first = setCell(emptyChanges(), rows, 0, 1, "x");
    const second = setCell(first, rows, 2, 1, "y");
    expect(second.updates.get(0)).toBe(first.updates.get(0));
    expect(first.updates.has(2)).toBe(false);
  });

  it("reverts single cells and whole rows", () => {
    let changes = setCells(emptyChanges(), rows, [
      { row: 0, column: 1, value: "x" },
      { row: 0, column: 2, value: "y" },
    ]);
    changes = revertCell(changes, rows, 0, 1);
    expect(isCellChanged(changes, rows, 0, 1)).toBe(false);
    expect(isCellChanged(changes, rows, 0, 2)).toBe(true);
    changes = toggleDelete(changes, rows, [1]);
    changes = revertRows(changes, rows, [0, 1]);
    expect(hasChanges(changes)).toBe(false);
  });

  it("inserts rows whose unset cells take the database default", () => {
    let changes = insertRow(emptyChanges());
    changes = insertRow(changes, new Map([[1, "dave"]]));
    expect(displayRowCount(changes, rows)).toBe(5);
    expect(rowStatus(changes, rows, 3)).toBe("inserted");
    expect(valueAt(changes, rows, 3, 1)).toBe(DEFAULT_VALUE);
    expect(valueAt(changes, rows, 4, 1)).toBe("dave");
    expect(changes.inserted[0].id).not.toBe(changes.inserted[1].id);
    changes = setCell(changes, rows, 3, 2, "e@example.com");
    expect(valueAt(changes, rows, 3, 2)).toBe("e@example.com");
    changes = setCell(changes, rows, 3, 2, DEFAULT_VALUE);
    expect(isCellChanged(changes, rows, 3, 2)).toBe(false);
    expect(changeCount(changes)).toBe(2);
  });

  it("duplicates a row with its pending edits but without key and read-only columns", () => {
    const readOnly: GridColumn[] = columns.map((c, i) => (i === 2 ? { ...c, writable: false } : c));
    let changes = setCell(emptyChanges(), rows, 1, 1, "bobby");
    changes = duplicateRow(changes, rows, 1, readOnly);
    const copy = changes.inserted[0];
    expect([...copy.values.entries()]).toEqual([[1, "bobby"]]);
    expect(valueAt(changes, rows, 3, 0)).toBe(DEFAULT_VALUE);
  });

  it("toggles deletion; inserted rows are removed instead", () => {
    let changes = insertRow(emptyChanges());
    changes = toggleDelete(changes, rows, [0, 2, 3]);
    expect(rowStatus(changes, rows, 0)).toBe("deleted");
    expect(rowStatus(changes, rows, 2)).toBe("deleted");
    expect(changes.inserted).toHaveLength(0);
    changes = toggleDelete(changes, rows, [0, 2]);
    expect(changes.deleted.size).toBe(0);
    // A mixed selection deletes all of it.
    changes = toggleDelete(toggleDelete(changes, rows, [0]), rows, [0, 1]);
    expect([...changes.deleted].sort()).toEqual([0, 1]);
  });

  it("counts updated rows once and does not count updates of deleted rows twice", () => {
    let changes = setCells(emptyChanges(), rows, [
      { row: 0, column: 1, value: "x" },
      { row: 0, column: 2, value: "y" },
      { row: 1, column: 1, value: "z" },
    ]);
    changes = toggleDelete(changes, rows, [1]);
    changes = insertRow(changes);
    expect(changeCount(changes)).toBe(3);
  });
});

describe("toGridEdits", () => {
  it("emits deletes, then updates, then inserts", () => {
    let changes = setCell(emptyChanges(), rows, 0, 1, "ally");
    changes = toggleDelete(changes, rows, [2]);
    changes = insertRow(changes, new Map([[1, "erin"]]));
    expect(toGridEdits(changes, rows)).toEqual([
      { kind: "delete", original: rows[2] },
      { kind: "update", original: rows[0], values: new Map([[1, "ally"]]) },
      { kind: "insert", values: new Map([[1, "erin"]]) },
    ]);
  });

  it("ignores edits of deleted rows", () => {
    let changes = setCell(emptyChanges(), rows, 1, 1, "robert");
    changes = toggleDelete(changes, rows, [1]);
    expect(toGridEdits(changes, rows)).toEqual([{ kind: "delete", original: rows[1] }]);
  });

  it("includes edits made to inserted rows and omits their DEFAULT cells", () => {
    let changes = insertRow(emptyChanges(), new Map([[0, 10n]]));
    changes = setCell(changes, rows, 3, 1, "frank");
    changes = setCell(changes, rows, 3, 2, null);
    expect(toGridEdits(changes, rows)).toEqual([
      { kind: "insert", values: new Map<number, Cell>([[0, 10n], [1, "frank"], [2, null]]) },
    ]);
  });

  it("turns DEFAULT on a loaded row into an update default", () => {
    const changes = setCells(emptyChanges(), rows, [
      { row: 0, column: 2, value: DEFAULT_VALUE },
      { row: 0, column: 1, value: "al" },
    ]);
    expect(toGridEdits(changes, rows)).toEqual([
      { kind: "update", original: rows[0], values: new Map([[1, "al"]]), defaults: new Set([2]) },
    ]);
  });

  it("keeps NULL distinct from the empty string", () => {
    const changes = setCells(emptyChanges(), rows, [
      { row: 0, column: 2, value: null },
      { row: 2, column: 2, value: "" },
    ]);
    const edits = toGridEdits(changes, rows);
    expect(edits.map((e) => (e.kind === "update" ? e.values.get(2) : undefined))).toEqual([null, ""]);
  });
});
