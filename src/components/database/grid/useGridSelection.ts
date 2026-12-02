// Cell/range selection in view coordinates (display rows × visible column slots).
import { useCallback, useMemo, useState } from "react";
import type { CellPos, GridRange } from "./types";

export interface SelectionState {
  anchor: CellPos;
  focus: CellPos;
  /** Further ranges added with Ctrl/Cmd-click or Ctrl/Cmd-drag. */
  extra: readonly GridRange[];
}

export type SelectMode = "replace" | "extend" | "add";

const ORIGIN: SelectionState = { anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 }, extra: [] };

export function rangeOf(a: CellPos, b: CellPos): GridRange {
  return {
    r0: Math.min(a.row, b.row),
    r1: Math.max(a.row, b.row),
    c0: Math.min(a.col, b.col),
    c1: Math.max(a.col, b.col),
  };
}

function clamp(value: number, max: number): number {
  return Math.max(0, Math.min(value, Math.max(0, max - 1)));
}

export function clampPos(pos: CellPos, rows: number, cols: number): CellPos {
  return { row: clamp(pos.row, rows), col: clamp(pos.col, cols) };
}

function clampRange(range: GridRange, rows: number, cols: number): GridRange {
  return { r0: clamp(range.r0, rows), r1: clamp(range.r1, rows), c0: clamp(range.c0, cols), c1: clamp(range.c1, cols) };
}

/** The selection limited to the current grid size. */
export function clampSelection(sel: SelectionState, rows: number, cols: number): SelectionState {
  const anchor = clampPos(sel.anchor, rows, cols);
  const focus = clampPos(sel.focus, rows, cols);
  const unchanged =
    anchor.row === sel.anchor.row && anchor.col === sel.anchor.col &&
    focus.row === sel.focus.row && focus.col === sel.focus.col &&
    sel.extra.every((r) => r.r1 < rows && r.c1 < cols);
  if (unchanged) return sel;
  return { anchor, focus, extra: sel.extra.map((r) => clampRange(r, rows, cols)) };
}

export function selectionRanges(sel: SelectionState): GridRange[] {
  return [...sel.extra, rangeOf(sel.anchor, sel.focus)];
}

export function primaryRange(sel: SelectionState): GridRange {
  return rangeOf(sel.anchor, sel.focus);
}

export function isCellSelected(sel: SelectionState, row: number, col: number): boolean {
  return selectionRanges(sel).some((r) => row >= r.r0 && row <= r.r1 && col >= r.c0 && col <= r.c1);
}

function collect(ranges: GridRange[], from: (r: GridRange) => [number, number]): number[] {
  const set = new Set<number>();
  for (const range of ranges) {
    const [a, b] = from(range);
    for (let i = a; i <= b; i++) set.add(i);
  }
  return [...set].sort((x, y) => x - y);
}

export function selectedRows(sel: SelectionState): number[] {
  return collect(selectionRanges(sel), (r) => [r.r0, r.r1]);
}

export function selectedCols(sel: SelectionState): number[] {
  return collect(selectionRanges(sel), (r) => [r.c0, r.c1]);
}

/**
 * Compact description of what is selected in one row ("c0-c1,…|focusCol"),
 * so memoized rows only re-render when their own selection changes.
 */
export function rowSelectionKey(sel: SelectionState, row: number): string {
  const spans: string[] = [];
  for (const r of selectionRanges(sel)) if (row >= r.r0 && row <= r.r1) spans.push(r.c0 + "-" + r.c1);
  const focus = sel.focus.row === row ? String(sel.focus.col) : "";
  return spans.length || focus ? spans.join(",") + "|" + focus : "";
}

/** Parses a key produced by rowSelectionKey. */
export function parseRowSelection(key: string): { spans: [number, number][]; focusCol: number } {
  if (!key) return { spans: [], focusCol: -1 };
  const [spanText, focusText] = key.split("|");
  const spans = spanText
    ? spanText.split(",").map((s) => s.split("-").map(Number) as [number, number])
    : [];
  return { spans, focusCol: focusText ? Number(focusText) : -1 };
}

export interface GridSelectionApi {
  selection: SelectionState;
  select: (pos: CellPos, mode?: SelectMode) => void;
  /** Moves the focus (and anchor unless extending), clamped to the grid. */
  move: (rowDelta: number, colDelta: number, extend: boolean) => void;
  moveTo: (pos: CellPos, extend: boolean) => void;
  selectAll: () => void;
  selectRows: (from: number, to: number, mode?: SelectMode) => void;
  selectCols: (from: number, to: number, mode?: SelectMode) => void;
  collapse: () => void;
}

export function useGridSelection(rowCount: number, colCount: number): GridSelectionApi {
  const [raw, setRaw] = useState<SelectionState>(ORIGIN);
  const selection = clampSelection(raw, rowCount, colCount);

  const apply = useCallback(
    (change: (sel: SelectionState) => SelectionState) =>
      setRaw((prev) => clampSelection(change(clampSelection(prev, rowCount, colCount)), rowCount, colCount)),
    [rowCount, colCount],
  );

  const selectRange = useCallback(
    (anchor: CellPos, focus: CellPos, mode: SelectMode) =>
      apply((sel) => {
        if (mode === "extend") return { ...sel, focus };
        if (mode === "add") return { anchor, focus, extra: [...sel.extra, rangeOf(sel.anchor, sel.focus)] };
        return { anchor, focus, extra: [] };
      }),
    [apply],
  );

  return useMemo(() => {
    const lastRow = Math.max(0, rowCount - 1);
    const lastCol = Math.max(0, colCount - 1);
    return {
      selection,
      select: (pos, mode = "replace") => selectRange(pos, pos, mode),
      move: (rowDelta, colDelta, extend) =>
        apply((sel) => {
          const focus = clampPos({ row: sel.focus.row + rowDelta, col: sel.focus.col + colDelta }, rowCount, colCount);
          return extend ? { ...sel, focus } : { anchor: focus, focus, extra: [] };
        }),
      moveTo: (pos, extend) =>
        apply((sel) => {
          const focus = clampPos(pos, rowCount, colCount);
          return extend ? { ...sel, focus } : { anchor: focus, focus, extra: [] };
        }),
      selectAll: () => setRaw({ anchor: { row: 0, col: 0 }, focus: { row: lastRow, col: lastCol }, extra: [] }),
      selectRows: (from, to, mode = "replace") =>
        mode === "extend"
          ? apply((sel) => ({ anchor: { row: sel.anchor.row, col: 0 }, focus: { row: to, col: lastCol }, extra: sel.extra }))
          : selectRange({ row: from, col: 0 }, { row: to, col: lastCol }, mode),
      selectCols: (from, to, mode = "replace") =>
        mode === "extend"
          ? apply((sel) => ({ anchor: { row: 0, col: sel.anchor.col }, focus: { row: lastRow, col: to }, extra: sel.extra }))
          : selectRange({ row: 0, col: from }, { row: lastRow, col: to }, mode),
      collapse: () => apply((sel) => ({ anchor: sel.focus, focus: sel.focus, extra: [] })),
    };
  }, [selection, selectRange, apply, rowCount, colCount]);
}
