// Column sizing, hiding and pinning. Pure layout math plus one hook that keeps
// the layout for the current column set and resets it when the columns change.
import { useCallback, useMemo, useState } from "react";
import type { Cell } from "@/lib/database/gridEdits";
import { isNumericKind, type ValueKind } from "./cellValues";
import type { GridColumn } from "./types";

export const ROW_HEIGHT = 28;
export const HEADER_HEIGHT = 40;
export const MIN_COLUMN_WIDTH = 56;
export const MAX_AUTO_WIDTH = 360;
export const MAX_COLUMN_WIDTH = 1600;
const SAMPLE_ROWS = 200;
const CHAR_WIDTH = 7.2;
const HEADER_CHAR_WIDTH = 7.4;
/** Padding plus room for header icons (key, sort arrow, menu). */
const HEADER_CHROME = 64;
const CELL_PADDING = 24;

export interface ColumnLayout {
  /** Width per column index. */
  widths: readonly number[];
  hidden: ReadonlySet<number>;
  /** Pinned column indexes in pin order; shown first and frozen while scrolling. */
  pinned: readonly number[];
}

function sampleLength(value: Cell): number {
  if (value === null) return 4;
  if (value instanceof Uint8Array) return 28;
  if (typeof value === "string") {
    const newline = value.indexOf("\n");
    return newline >= 0 ? Math.min(newline, 80) + 2 : Math.min(value.length, 80);
  }
  return String(value).length;
}

/** Width that fits the header and a sample of the content, clamped to a sane range. */
export function autoWidth(column: GridColumn, kind: ValueKind, rows: readonly (readonly Cell[])[], index: number): number {
  const header = Math.max(column.name.length, column.type.length * 0.85) * HEADER_CHAR_WIDTH + HEADER_CHROME;
  let longest = kind === "boolean" ? 2 : 0;
  const count = Math.min(rows.length, SAMPLE_ROWS);
  for (let r = 0; r < count; r++) longest = Math.max(longest, sampleLength(rows[r][index] ?? null));
  const content = longest * CHAR_WIDTH + CELL_PADDING + (column.foreignKey ? 18 : 0) + (isNumericKind(kind) ? 4 : 0);
  return Math.round(Math.min(MAX_AUTO_WIDTH, Math.max(MIN_COLUMN_WIDTH, header, content)));
}

export function initialLayout(
  columns: readonly GridColumn[],
  kinds: readonly ValueKind[],
  rows: readonly (readonly Cell[])[],
): ColumnLayout {
  return {
    widths: columns.map((column, i) => autoWidth(column, kinds[i], rows, i)),
    hidden: new Set(),
    pinned: [],
  };
}

/** Visible column indexes in display order: pinned first (pin order), then the rest. */
export function viewOrder(layout: ColumnLayout, count: number): number[] {
  const pinned = layout.pinned.filter((c) => c < count && !layout.hidden.has(c));
  const pinnedSet = new Set(pinned);
  const rest: number[] = [];
  for (let c = 0; c < count; c++) if (!layout.hidden.has(c) && !pinnedSet.has(c)) rest.push(c);
  return [...pinned, ...rest];
}

export function visiblePinnedCount(layout: ColumnLayout, count: number): number {
  return layout.pinned.filter((c) => c < count && !layout.hidden.has(c)).length;
}

export function withWidth(layout: ColumnLayout, column: number, width: number): ColumnLayout {
  const widths = [...layout.widths];
  widths[column] = Math.round(Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, width)));
  return { ...layout, widths };
}

/** Hides or shows a column. The last visible column cannot be hidden. */
export function withHidden(layout: ColumnLayout, column: number, hidden: boolean, count: number): ColumnLayout {
  const next = new Set(layout.hidden);
  if (hidden) next.add(column);
  else next.delete(column);
  if (next.size >= count) return layout;
  return { ...layout, hidden: next };
}

export function withPinned(layout: ColumnLayout, column: number, pinned: boolean): ColumnLayout {
  const rest = layout.pinned.filter((c) => c !== column);
  return { ...layout, pinned: pinned ? [...rest, column] : rest };
}

/** Width of the row-number gutter for the largest row number shown. */
export function gutterWidth(maxRowNumber: number): number {
  return Math.max(52, String(Math.max(1, maxRowNumber)).length * 7.5 + 26);
}

interface LayoutState {
  signature: string;
  sampled: boolean;
  touched: boolean;
  layout: ColumnLayout;
}

export interface ColumnLayoutApi {
  layout: ColumnLayout;
  /** Visible column indexes in display order. */
  order: number[];
  pinnedCount: number;
  setWidth: (column: number, width: number) => void;
  autoFit: (column: number) => void;
  setHidden: (column: number, hidden: boolean) => void;
  showAll: () => void;
  setPinned: (column: number, pinned: boolean) => void;
}

/**
 * Holds the column layout of the current column set. Auto widths are sampled
 * from the first rows; they are re-sampled when rows arrive after an empty
 * first render, unless the user already resized a column.
 */
export function useColumnLayout(
  columns: readonly GridColumn[],
  kinds: readonly ValueKind[],
  rows: readonly (readonly Cell[])[],
): ColumnLayoutApi {
  const signature = columns.map((c) => c.name + "\u0001" + c.type).join("\u0002");
  const [state, setState] = useState<LayoutState>(() => ({
    signature,
    sampled: rows.length > 0,
    touched: false,
    layout: initialLayout(columns, kinds, rows),
  }));
  const stale = state.signature !== signature || (!state.sampled && !state.touched && rows.length > 0);
  const current = stale
    ? { signature, sampled: rows.length > 0, touched: false, layout: initialLayout(columns, kinds, rows) }
    : state;
  // Adjusting state while rendering is React's documented way to reset on a prop change.
  if (stale) setState(current);

  const update = useCallback((change: (layout: ColumnLayout) => ColumnLayout, touched = true) => {
    setState((prev) => ({ ...prev, touched: prev.touched || touched, layout: change(prev.layout) }));
  }, []);
  const count = columns.length;
  const layout = current.layout;
  const order = useMemo(() => viewOrder(layout, count), [layout, count]);
  const pinnedCount = useMemo(() => visiblePinnedCount(layout, count), [layout, count]);

  return useMemo(
    () => ({
      layout,
      order,
      pinnedCount,
      setWidth: (column, width) => update((l) => withWidth(l, column, width)),
      autoFit: (column) => update((l) => withWidth(l, column, autoWidth(columns[column], kinds[column], rows, column))),
      setHidden: (column, hidden) => update((l) => withHidden(l, column, hidden, count), false),
      showAll: () => update((l) => ({ ...l, hidden: new Set() }), false),
      setPinned: (column, pinned) => update((l) => withPinned(l, column, pinned), false),
    }),
    [layout, order, pinnedCount, update, columns, kinds, rows, count],
  );
}
