// Small DataGrid hooks: the imperative handle, selected-row reporting and
// deferred selection of rows that an action is about to add.
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { GridActions } from "./useGridActions";
import { selectedRows, selectionRanges, type GridSelectionApi, type SelectionState } from "./useGridSelection";
import type { CellPos } from "./types";

/** Imperative API for toolbars next to the grid (pass `ref` to DataGrid). */
export interface DataGridHandle {
  /** Moves keyboard focus into the grid. */
  focus: () => void;
  /** Display rows that contain a selected cell (loaded rows first, then inserted rows). */
  selectedRows: () => number[];
  /** Marks the selected rows for deletion (or restores them); removes selected inserted rows. */
  deleteSelectedRows: () => void;
  /** Appends a new row and selects it. */
  insertRow: () => void;
  /** Copies the selection as TSV. */
  copySelection: () => void;
}

export function useGridHandle(
  ref: Ref<DataGridHandle> | undefined,
  actions: GridActions,
  selection: SelectionState,
  rowCount: number,
  scrollRef: React.RefObject<HTMLDivElement | null>,
) {
  const latest = useRef({ selection, rowCount });
  latest.current = { selection, rowCount };
  useImperativeHandle(
    ref,
    () => ({
      focus: () => scrollRef.current?.focus({ preventScroll: true }),
      selectedRows: () => (latest.current.rowCount ? selectedRows(latest.current.selection) : []),
      deleteSelectedRows: actions.toggleDeleteSelected,
      insertRow: actions.insertRow,
      copySelection: () => actions.copy("tsv"),
    }),
    [actions, scrollRef],
  );
}

/** Reports the selected rows when the selected row ranges change (not on every render). */
export function useSelectedRowsReport(sel: SelectionState, rowCount: number, report?: (rows: number[]) => void) {
  const last = useRef("");
  useEffect(() => {
    if (!report) return;
    const key = rowCount + "|" + selectionRanges(sel).map((r) => r.r0 + "-" + r.r1).join(",");
    if (key === last.current) return;
    last.current = key;
    report(rowCount ? selectedRows(sel) : []);
  }, [sel, rowCount, report]);
}

/** Selects cells once rows added by an action exist. */
export function useFocusLater(selection: GridSelectionApi, rowCount: number) {
  const pending = useRef<{ pos: CellPos; extendTo?: CellPos } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const target = pending.current;
    if (!target || Math.max(target.pos.row, target.extendTo?.row ?? 0) >= rowCount) return;
    pending.current = null;
    selection.moveTo(target.pos, false);
    if (target.extendTo) selection.moveTo(target.extendTo, true);
  }, [rowCount, selection, tick]);
  return useCallback((pos: CellPos, extendTo?: CellPos) => {
    pending.current = { pos, extendTo };
    setTick((n) => n + 1);
  }, []);
}
