// Two-axis virtualization: rows (fixed 28px) and the scrolling (unpinned)
// columns. Also keeps the focused cell in view and triggers infinite loading.
import { useCallback, useEffect, useRef } from "react";
import { defaultRangeExtractor, useVirtualizer, type Range } from "@tanstack/react-virtual";
import { HEADER_HEIGHT, ROW_HEIGHT } from "./columnLayout";
import type { RowView } from "./GridRow";
import type { CellPos } from "./types";

const ROW_OVERSCAN = 12;
const COLUMN_OVERSCAN = 3;
/** Ask for the next page while this many rows remain below the viewport. */
const LOAD_AHEAD = 40;

export interface ViewportOptions {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  rowCount: number;
  view: RowView;
  focus: CellPos;
  /** Cell with an open editor: always rendered (so the editor never unmounts) and scrolled into view. */
  editing: CellPos | null;
  /** First loaded row; a different one means the rows were reloaded, not extended. */
  firstRow: unknown;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
}

export function pinnedWidth(view: RowView): number {
  let width = 0;
  for (let col = 0; col < view.pinnedCount; col++) width += view.widths[view.order[col]];
  return width;
}

/** Range extractor that also keeps one index (the edited row/column) rendered. */
function keeping(index: number | undefined) {
  return (range: Range) => {
    const indexes = defaultRangeExtractor(range);
    if (index === undefined || index < 0 || index >= range.count || indexes.includes(index)) return indexes;
    return [...indexes, index].sort((a, b) => a - b);
  };
}

export function useGridViewport(options: ViewportOptions) {
  const { scrollRef, rowCount, view, focus, editing, firstRow, hasMore, loadingMore, onLoadMore } = options;
  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef]);
  const keepRow = editing?.row;
  const keepCol = editing ? editing.col - view.pinnedCount : undefined;
  const rowRange = useCallback((range: Range) => keeping(keepRow)(range), [keepRow]);
  const colRange = useCallback((range: Range) => keeping(keepCol)(range), [keepCol]);
  const rows = useVirtualizer({
    rangeExtractor: rowRange,
    count: rowCount,
    getScrollElement,
    estimateSize: () => ROW_HEIGHT,
    overscan: ROW_OVERSCAN,
    paddingStart: HEADER_HEIGHT,
    paddingEnd: loadingMore ? ROW_HEIGHT : 0,
    scrollPaddingStart: HEADER_HEIGHT,
  });

  const leading = view.gutter + pinnedWidth(view);
  const scrolling = Math.max(0, view.order.length - view.pinnedCount);
  // Keys include the width so a resize re-measures without an extra effect.
  const getItemKey = useCallback(
    (index: number) => {
      const column = view.order[view.pinnedCount + index];
      return column + ":" + view.widths[column];
    },
    [view],
  );
  const cols = useVirtualizer({
    horizontal: true,
    count: scrolling,
    getScrollElement,
    estimateSize: (index) => view.widths[view.order[view.pinnedCount + index]] ?? 0,
    getItemKey,
    rangeExtractor: colRange,
    overscan: COLUMN_OVERSCAN,
    paddingStart: leading,
    scrollPaddingStart: leading,
  });

  const rowItems = rows.getVirtualItems();
  const colItems = cols.getVirtualItems();
  const lastRow = rowItems.length ? rowItems[rowItems.length - 1].index : -1;

  // Ask once per row count: a parent that re-renders before setting
  // `loadingMore` gets no duplicate request, and a failed load is not retried
  // in a loop. A reload (new first row) or a new `hasMore` re-arms it.
  const requested = useRef(-1);
  useEffect(() => {
    requested.current = -1;
  }, [firstRow, hasMore]);
  useEffect(() => {
    if (!hasMore || loadingMore || !onLoadMore || lastRow < rowCount - LOAD_AHEAD || requested.current === rowCount) return;
    requested.current = rowCount;
    onLoadMore();
  }, [hasMore, loadingMore, onLoadMore, lastRow, rowCount]);

  useEffect(() => {
    if (focus.row < rowCount) rows.scrollToIndex(focus.row, { align: "auto" });
    if (focus.col >= view.pinnedCount && focus.col < view.order.length) cols.scrollToIndex(focus.col - view.pinnedCount, { align: "auto" });
    // Only follow the focus; size changes must not scroll the grid.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus.row, focus.col]);

  useEffect(() => {
    if (keepRow !== undefined) rows.scrollToIndex(keepRow, { align: "auto" });
    if (keepCol !== undefined && keepCol >= 0) cols.scrollToIndex(keepCol, { align: "auto" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keepRow, keepCol]);

  const first = colItems[0];
  const last = colItems[colItems.length - 1];
  return {
    rowItems,
    totalHeight: rows.getTotalSize(),
    totalWidth: view.totalWidth,
    colStart: first ? view.pinnedCount + first.index : view.pinnedCount,
    colEnd: last ? view.pinnedCount + last.index : view.pinnedCount - 1,
    padLeft: first ? Math.max(0, first.start - leading) : 0,
    pageRows: () => Math.max(1, Math.floor(((scrollRef.current?.clientHeight ?? 0) - HEADER_HEIGHT) / ROW_HEIGHT) - 1),
  };
}
