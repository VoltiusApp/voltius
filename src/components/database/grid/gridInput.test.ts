// Pure input handling: sort cycling, key mapping and selection helpers.
import { describe, expect, it } from "vitest";
import { nextSort, sortOf } from "./gridSort";
import { keyCommand, type KeyLike } from "./useGridKeyboard";
import {
  clampSelection,
  isCellSelected,
  parseRowSelection,
  rowSelectionKey,
  selectedCols,
  selectedRows,
  type SelectionState,
} from "./useGridSelection";

const key = (k: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe("nextSort", () => {
  it("cycles ascending → descending → none for a single column", () => {
    const asc = nextSort([], 2, false);
    expect(asc).toEqual([{ column: 2, descending: false }]);
    const desc = nextSort(asc, 2, false);
    expect(desc).toEqual([{ column: 2, descending: true }]);
    expect(nextSort(desc, 2, false)).toEqual([]);
  });

  it("replaces other keys without Shift and adds them with Shift", () => {
    const first = [{ column: 0, descending: false }];
    expect(nextSort(first, 1, false)).toEqual([{ column: 1, descending: false }]);
    const multi = nextSort(first, 1, true);
    expect(multi).toEqual([{ column: 0, descending: false }, { column: 1, descending: false }]);
    expect(nextSort(nextSort(multi, 1, true), 1, true)).toEqual(first);
    expect(sortOf(multi, 1)).toEqual({ descending: false, position: 2 });
    expect(sortOf(multi, 5)).toBeNull();
  });
});

describe("keyCommand", () => {
  it("maps navigation keys", () => {
    expect(keyCommand(key("ArrowDown"))).toEqual({ kind: "move", rows: 1, cols: 0, extend: false });
    expect(keyCommand(key("ArrowLeft", { shiftKey: true }))).toEqual({ kind: "move", rows: 0, cols: -1, extend: true });
    expect(keyCommand(key("ArrowUp", { ctrlKey: true }))).toEqual({ kind: "edge", rows: -1, cols: 0, extend: false });
    expect(keyCommand(key("End", { ctrlKey: true }))).toEqual({ kind: "edge", rows: 1, cols: 1, extend: false });
    expect(keyCommand(key("PageDown"))).toEqual({ kind: "page", direction: 1, extend: false });
    expect(keyCommand(key("Tab", { shiftKey: true }))).toEqual({ kind: "tab", back: true });
  });

  it("maps editing and row commands", () => {
    expect(keyCommand(key("Enter"))).toEqual({ kind: "edit", popup: false });
    expect(keyCommand(key("F2"))).toEqual({ kind: "edit", popup: false });
    expect(keyCommand(key("Enter", { shiftKey: true }))).toEqual({ kind: "edit", popup: true });
    expect(keyCommand(key("Delete"))).toEqual({ kind: "delete" });
    expect(keyCommand(key("Delete", { shiftKey: true }))).toEqual({ kind: "setNull" });
    expect(keyCommand(key("Delete", { altKey: true }))).toEqual({ kind: "setDefault" });
    expect(keyCommand(key("n", { ctrlKey: true }))).toEqual({ kind: "insert" });
    expect(keyCommand(key("Insert", { altKey: true }))).toEqual({ kind: "insert" });
    expect(keyCommand(key("d", { ctrlKey: true }))).toEqual({ kind: "duplicate" });
    expect(keyCommand(key("D", { ctrlKey: true, shiftKey: true }))).toEqual({ kind: "detail" });
    expect(keyCommand(key("z", { ctrlKey: true, altKey: true }))).toEqual({ kind: "revert" });
    expect(keyCommand(key("z", { metaKey: true }))).toEqual({ kind: "undo" });
    expect(keyCommand(key("y", { ctrlKey: true }))).toEqual({ kind: "redo" });
    expect(keyCommand(key("c", { ctrlKey: true }))).toEqual({ kind: "copy" });
    expect(keyCommand(key("v", { metaKey: true }))).toEqual({ kind: "paste" });
  });

  it("types printable keys, including AltGr characters, and lets app shortcuts bubble", () => {
    expect(keyCommand(key("x"))).toEqual({ kind: "type", text: "x" });
    expect(keyCommand(key("@", { ctrlKey: true, altKey: true }))).toEqual({ kind: "type", text: "@" });
    expect(keyCommand(key("s", { ctrlKey: true }))).toBeNull();
    expect(keyCommand(key("t", { ctrlKey: true }))).toBeNull();
    expect(keyCommand(key("F5"))).toBeNull();
    expect(keyCommand(key("x", { altKey: true }), false)).toBeNull();
    expect(keyCommand(key("@", { altKey: true }), true)).toEqual({ kind: "type", text: "@" });
  });
});

describe("selection helpers", () => {
  const sel: SelectionState = {
    anchor: { row: 1, col: 1 },
    focus: { row: 2, col: 3 },
    extra: [{ r0: 5, r1: 5, c0: 0, c1: 0 }],
  };

  it("lists selected rows and columns across ranges", () => {
    expect(selectedRows(sel)).toEqual([1, 2, 5]);
    expect(selectedCols(sel)).toEqual([0, 1, 2, 3]);
    expect(isCellSelected(sel, 2, 2)).toBe(true);
    expect(isCellSelected(sel, 5, 1)).toBe(false);
  });

  it("encodes per-row selection compactly", () => {
    expect(rowSelectionKey(sel, 0)).toBe("");
    expect(parseRowSelection(rowSelectionKey(sel, 2))).toEqual({ spans: [[1, 3]], focusCol: 3 });
    expect(parseRowSelection(rowSelectionKey(sel, 5))).toEqual({ spans: [[0, 0]], focusCol: -1 });
  });

  it("clamps to a shrunken grid and returns the same object when nothing changes", () => {
    expect(clampSelection(sel, 10, 10)).toBe(sel);
    const clamped = clampSelection(sel, 2, 2);
    expect(clamped.focus).toEqual({ row: 1, col: 1 });
    expect(clamped.extra[0]).toEqual({ r0: 1, r1: 1, c0: 0, c1: 0 });
  });
});
