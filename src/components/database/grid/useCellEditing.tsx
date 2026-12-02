// Edit session of one cell: which editor opens, committing with a cursor move,
// cancelling and returning focus to the grid.
import { useCallback, useRef, useState, type ReactNode } from "react";
import type { TFunction } from "i18next";
import type { Cell, DatabaseEngine } from "@/lib/database/gridEdits";
import { BooleanEditor, InlineTextEditor, type EditMove, type EditorCommonProps } from "./CellEditor";
import { booleanCell, booleanOf, editorKind, editorText, type ValueKind } from "./cellValues";
import { PopupEditor, type PopupMode } from "./PopupEditor";
import { valueAt, type PendingChanges, type PendingValue } from "./pendingChanges";
import type { GridActions, Notify } from "./useGridActions";
import type { GridSelectionApi } from "./useGridSelection";
import type { CellPos, GridColumn } from "./types";

interface EditState {
  row: number;
  col: number;
  column: number;
  mode: "inline" | "boolean" | PopupMode;
  initialText: string;
  selectAll: boolean;
  readOnly: boolean;
  anchor: { left: number; top: number; bottom: number; width: number };
}

export interface EditingContext {
  columns: readonly GridColumn[];
  kinds: readonly ValueKind[];
  rows: readonly Cell[][];
  order: readonly number[];
  engine: DatabaseEngine;
  current: () => PendingChanges;
  actions: GridActions;
  selection: GridSelectionApi;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  notify: Notify;
  t: TFunction;
}

const MOVES: Record<EditMove, [number, number]> = { down: [1, 0], up: [-1, 0], right: [0, 1], left: [0, -1], none: [0, 0] };
const POPUP_MODES = new Set<string>(["multiline", "json", "binary", "enum"]);

function anchorOf(scroll: HTMLDivElement | null, pos: CellPos): EditState["anchor"] {
  const cell = scroll?.querySelector(`[data-r="${pos.row}"] [data-c="${pos.col}"]`);
  const rect = (cell ?? scroll)?.getBoundingClientRect();
  return rect ? { left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width } : { left: 0, top: 0, bottom: 0, width: 0 };
}

export function useCellEditing(ctx: EditingContext) {
  const [editing, setEditing] = useState<EditState | null>(null);
  // The edit that is current right now; a previous editor that commits late
  // (blur or unmount) must not close or move a newer one.
  const active = useRef<EditState | null>(null);
  const ref = useRef(ctx);
  ref.current = ctx;

  // Return focus to the grid once the editor is gone, unless the user moved it
  // elsewhere on purpose (e.g. clicked a toolbar button, which blurred the editor).
  const refocus = useCallback(() => {
    setTimeout(() => {
      const scroll = ref.current.scrollRef.current;
      const active = document.activeElement;
      if (!scroll || (active && active !== document.body && !scroll.contains(active))) return;
      scroll.focus({ preventScroll: true });
    }, 0);
  }, []);

  const valueOf = (pos: CellPos, column: number): PendingValue =>
    valueAt(ref.current.current(), ref.current.rows, pos.row, column);

  /** Toggles a boolean cell in place. False when the cell is not an editable boolean. */
  const toggleBoolean = useCallback((pos: CellPos): boolean => {
    const { order, kinds, actions, engine, rows } = ref.current;
    const column = order[pos.col];
    if (column === undefined || kinds[column] !== "boolean" || actions.editBlock(pos.row, column) !== null) return false;
    const current = booleanOf(valueOf(pos, column));
    actions.setValue(pos.row, column, booleanCell(!(current ?? false), engine, rows[pos.row]?.[column] ?? undefined));
    return true;
  }, []);

  const startEdit = useCallback((pos: CellPos, options: { text?: string; popup?: boolean }) => {
    const { order, kinds, actions, engine, rows, scrollRef } = ref.current;
    const column = order[pos.col];
    if (column === undefined) return;
    const value = valueOf(pos, column);
    const kind = kinds[column];
    const editor = editorKind(kind, value);
    const blocked = actions.editBlock(pos.row, column) !== null;
    if (editor === "boolean" && options.text !== undefined && !blocked) {
      const parsed = booleanOf(options.text);
      if (parsed !== null) actions.setValue(pos.row, column, booleanCell(parsed, engine, rows[pos.row]?.[column] ?? undefined));
      return;
    }
    const mode: EditState["mode"] = options.popup && editor === "inline" ? "multiline" : editor;
    // Read-only cells only open the viewer for values that do not fit in the cell.
    if (blocked && !POPUP_MODES.has(mode)) return;
    const next: EditState = {
      row: pos.row,
      col: pos.col,
      column,
      mode,
      initialText: options.text ?? editorText(value, kind),
      selectAll: options.text === undefined,
      readOnly: blocked,
      anchor: anchorOf(scrollRef.current, pos),
    };
    active.current = next;
    setEditing(next);
  }, []);

  const finish = useCallback(
    (state: EditState, value: Cell | undefined, move: EditMove) => {
      if (value !== undefined) ref.current.actions.setValue(state.row, state.column, value);
      if (active.current !== state) return;
      active.current = null;
      setEditing(null);
      const [rows, cols] = MOVES[move];
      if (rows || cols) ref.current.selection.move(rows, cols, false);
      refocus();
    },
    [refocus],
  );

  let inline: ReactNode = null;
  let popup: ReactNode = null;
  if (editing) {
    const { columns, kinds, engine, notify, t } = ctx;
    const original: PendingValue = valueAt(ctx.current(), ctx.rows, editing.row, editing.column);
    const meta = columns[editing.column];
    const common: EditorCommonProps = {
      engine,
      original,
      nullable: meta.nullable !== false,
      onCommit: (value: Cell, move: EditMove) => finish(editing, value, move),
      onCancel: () => finish(editing, undefined, "none"),
      onDiscardInvalid: () => {
        notify(t("database.grid.toast.invalidDiscarded"), "warning");
        if (active.current !== editing) return;
        active.current = null;
        setEditing(null);
      },
    };
    if (editing.mode === "inline")
      inline = <InlineTextEditor key={editing.row + ":" + editing.col} {...common} kind={kinds[editing.column]} initialText={editing.initialText} selectAll={editing.selectAll} />;
    else if (editing.mode === "boolean")
      inline = <BooleanEditor key={editing.row + ":" + editing.col} {...common} />;
    else
      popup = (
        <PopupEditor
          key={editing.row + ":" + editing.col}
          mode={editing.mode}
          kind={kinds[editing.column]}
          column={meta}
          original={original}
          initialText={editing.initialText}
          anchor={editing.anchor}
          engine={engine}
          readOnly={editing.readOnly}
          onCommit={(value) => finish(editing, value, "none")}
          onCancel={() => finish(editing, undefined, "none")}
          notify={notify}
        />
      );
  }

  return {
    editing,
    /** Inline editor element for the row being edited (rendered inside its cell). */
    inline: editing && inline ? { row: editing.row, col: editing.col, node: inline } : null,
    popup,
    startEdit,
    toggleBoolean,
  };
}
