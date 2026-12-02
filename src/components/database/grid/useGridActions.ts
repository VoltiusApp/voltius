// Grid commands shared by the keyboard, context menus and the row detail panel.
// All mutations go through the change history so they can be undone.
import { useMemo, useRef } from "react";
import type { TFunction } from "i18next";
import type { Cell, DatabaseEngine } from "@/lib/database/types";
import { userFacingReason as message } from "@/services/errorReason";
import { readClipboard, writeClipboard } from "@/utils/clipboard";
import { bytesToHex, type ValueKind } from "./cellValues";
import { copyText, planPaste, type CopyFormat } from "./gridClipboard";
import {
  DEFAULT_VALUE,
  displayRowCount,
  duplicateRows,
  insertRows,
  revertRows,
  rowStatus,
  setCells,
  toggleDelete,
  valueAt,
  type CellChange,
  type PendingValue,
} from "./pendingChanges";
import type { ChangeHistory } from "./useChangeHistory";
import { primaryRange, selectedCols, selectedRows, selectionRanges, type SelectionState } from "./useGridSelection";
import type { CellPos, GridColumn } from "./types";

export type Notify = (message: string, severity: "info" | "success" | "warning" | "error") => void;

export interface GridActionContext {
  columns: readonly GridColumn[];
  kinds: readonly ValueKind[];
  rows: readonly Cell[][];
  engine: DatabaseEngine;
  editable: boolean;
  table?: { schema: string; name: string };
  /** View column → column index. */
  order: readonly number[];
  selection: SelectionState;
  history: ChangeHistory;
  notify: Notify;
  t: TFunction;
  /** Selects cells once rows added by an action have rendered. */
  focusLater: (pos: CellPos, extendTo?: CellPos) => void;
}

export interface GridActions {
  /** Null when the cell can be edited, otherwise the reason it cannot. */
  editBlock: (row: number, column: number) => string | null;
  setValue: (row: number, column: number, value: PendingValue) => void;
  /** Sets every editable selected cell to NULL or DEFAULT. */
  setSelected: (value: null | typeof DEFAULT_VALUE) => void;
  insertRow: () => void;
  duplicateSelected: () => void;
  toggleDeleteSelected: () => void;
  revertSelected: () => void;
  copy: (format: CopyFormat) => void;
  paste: (text: string) => void;
  pasteFromClipboard: () => void;
  undo: () => void;
  redo: () => void;
}

/**
 * Raw clipboard text of one value: full text, hex for binary, empty for
 * NULL/DEFAULT. Used for a single copied cell instead of TSV on purpose, so
 * multi-line or quoted values paste verbatim into editors.
 */
export function plainText(value: PendingValue): string {
  if (value === null || value === DEFAULT_VALUE) return "";
  if (value instanceof Uint8Array) return bytesToHex(value);
  return String(value);
}

export function useGridActions(ctx: GridActionContext): GridActions {
  // Commands read the newest context through a ref so their identity stays stable.
  const ref = useRef(ctx);
  ref.current = ctx;

  return useMemo<GridActions>(() => {
    const changesNow = () => ref.current.history.current();
    const editBlock = (row: number, column: number) => {
      const { editable, columns, rows, t } = ref.current;
      if (!editable) return t("database.grid.disabled.readOnly");
      if (!columns[column]?.writable) return t("database.grid.disabled.readOnlyColumn");
      if (rowStatus(changesNow(), rows, row) === "deleted") return t("database.grid.disabled.deletedRow");
      return null;
    };
    const selectedCells = (): { row: number; column: number }[] => {
      const { selection, order } = ref.current;
      const seen = new Set<string>();
      const cells: { row: number; column: number }[] = [];
      for (const range of selectionRanges(selection))
        for (let row = range.r0; row <= range.r1; row++)
          for (let col = range.c0; col <= range.c1; col++) {
            const key = row + ":" + col;
            if (seen.has(key) || order[col] === undefined) continue;
            seen.add(key);
            cells.push({ row, column: order[col] });
          }
      return cells;
    };
    const apply = (entries: CellChange[]) => {
      const { history, rows } = ref.current;
      if (entries.length) history.commit(setCells(history.current(), rows, entries));
    };

    const setSelected = (value: null | typeof DEFAULT_VALUE) => {
      const { columns, rows, engine } = ref.current;
      const entries = selectedCells()
        .filter(({ row, column }) => editBlock(row, column) === null)
        .filter(({ column }) => value !== null || columns[column].nullable !== false)
        .filter(({ row }) => value === null || engine !== "sqlite" || row >= rows.length)
        .map(({ row, column }): CellChange => ({ row, column, value }));
      apply(entries);
    };

    const insertRow = () => {
      const { history, rows, editable, selection } = ref.current;
      if (!editable) return;
      const next = insertRows(history.current(), [new Map()]);
      history.commit(next);
      ref.current.focusLater({ row: displayRowCount(next, rows) - 1, col: selection.focus.col });
    };

    const duplicateSelected = () => {
      const { history, rows, editable, columns, selection } = ref.current;
      if (!editable) return;
      const targets = selectedRows(selection);
      if (!targets.length) return;
      const next = duplicateRows(history.current(), rows, targets, columns);
      history.commit(next);
      const last = displayRowCount(next, rows) - 1;
      ref.current.focusLater({ row: last - targets.length + 1, col: selection.focus.col }, { row: last, col: selection.focus.col });
    };

    const toggleDeleteSelected = () => {
      const { history, rows, editable, selection } = ref.current;
      if (!editable) return;
      history.commit(toggleDelete(history.current(), rows, selectedRows(selection)));
    };

    const revertSelected = () => {
      const { history, rows, selection } = ref.current;
      const current = history.current();
      // Deleted rows are restored as a whole; other cells return to their loaded
      // value (inserted rows: to DEFAULT). Removing inserted rows is Delete's job.
      const restored = revertRows(current, rows, selectedRows(selection).filter((row) => current.deleted.has(row)));
      const entries = selectedCells()
        .filter(({ row }) => !current.deleted.has(row))
        .map(({ row, column }): CellChange => ({
          row,
          column,
          value: row < rows.length ? (rows[row][column] as PendingValue) : DEFAULT_VALUE,
        }));
      history.commit(setCells(restored, rows, entries));
    };

    const copy = (format: CopyFormat) => {
      const { selection, order, columns, rows, engine, table, notify, t } = ref.current;
      const rowIndexes = selectedRows(selection);
      const columnIndexes = selectedCols(selection).map((col) => order[col]).filter((c) => c !== undefined);
      const current = changesNow();
      const value = (row: number, column: number) => valueAt(current, rows, row, column);
      const single = rowIndexes.length === 1 && columnIndexes.length === 1 && format === "tsv";
      let text: string;
      try {
        text = single
          ? plainText(value(rowIndexes[0], columnIndexes[0]))
          : copyText(format, { columns, columnIndexes, rowIndexes, value, engine, table });
      } catch (error) {
        notify(t("database.grid.toast.copyFailed", { message: message(error) }), "error");
        return;
      }
      writeClipboard(text).then(
        () => notify(t("database.grid.toast.copied", { count: rowIndexes.length * columnIndexes.length }), "success"),
        (error: unknown) => notify(t("database.grid.toast.copyFailed", { message: message(error) }), "error"),
      );
    };

    const paste = (text: string) => {
      const { history, rows, editable, selection, order, columns, kinds, engine, notify, t } = ref.current;
      if (!editable) return;
      const current = history.current();
      const range = primaryRange(selection);
      const rowCount = displayRowCount(current, rows);
      let plan;
      try {
        plan = planPaste(text, {
          range, order, columns, kinds, engine, rowCount,
          isDeleted: (row) => current.deleted.has(row),
          current: (row, column) => valueAt(current, rows, row, column),
        });
      } catch (error) {
        notify(t("database.grid.toast.pasteFailed", { message: message(error) }), "error");
        return;
      }
      const next = insertRows(setCells(current, rows, plan.cells), plan.newRows);
      history.commit(next);
      if (plan.skipped) notify(t("database.grid.toast.pasteSkipped", { count: plan.skipped }), "warning");
      if (plan.invalid) notify(t("database.grid.toast.pasteInvalid", { count: plan.invalid }), "warning");
      if (plan.newRows.length) {
        const last = displayRowCount(next, rows) - 1;
        ref.current.focusLater({ row: range.r0, col: range.c0 }, { row: last, col: range.c0 });
      }
    };

    return {
      editBlock,
      setValue: (row, column, value) => {
        if (editBlock(row, column) === null) apply([{ row, column, value }]);
      },
      setSelected,
      insertRow,
      duplicateSelected,
      toggleDeleteSelected,
      revertSelected,
      copy,
      paste,
      pasteFromClipboard: () => {
        if (!ref.current.editable) return;
        readClipboard().then(paste, (error: unknown) =>
          ref.current.notify(ref.current.t("database.grid.toast.pasteFailed", { message: message(error) }), "error"),
        );
      },
      undo: () => void ref.current.history.undo(),
      redo: () => void ref.current.history.redo(),
    };
  }, []);
}
