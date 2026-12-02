// Keyboard handling of the grid while no editor is open. `keyCommand` maps a
// key event to a command (pure, unit tested); the hook executes commands.
import { useCallback, useRef } from "react";
import { DEFAULT_VALUE } from "./pendingChanges";
import type { GridActions } from "./useGridActions";
import type { GridSelectionApi } from "./useGridSelection";
import type { CellPos } from "./types";

export type GridCommand =
  | { kind: "move"; rows: number; cols: number; extend: boolean }
  | { kind: "edge"; rows: -1 | 0 | 1; cols: -1 | 0 | 1; extend: boolean }
  | { kind: "page"; direction: -1 | 1; extend: boolean }
  | { kind: "tab"; back: boolean }
  | { kind: "edit"; popup: boolean }
  | { kind: "type"; text: string }
  | {
      kind:
        | "clear" | "collapse" | "selectAll" | "selectRow" | "selectColumn" | "copy" | "paste"
        | "setNull" | "setDefault" | "delete" | "insert" | "duplicate" | "revert" | "undo" | "redo"
        | "detail" | "foreignKey" | "space";
    };

export interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

const ARROWS: Record<string, [number, number]> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
};

function modifiedCommand(key: string, shift: boolean, alt: boolean): GridCommand | null {
  switch (key) {
    case "a": return { kind: "selectAll" };
    case "c": return shift || alt ? null : { kind: "copy" };
    case "v": return shift || alt ? null : { kind: "paste" };
    case "z": return alt ? { kind: "revert" } : shift ? { kind: "redo" } : { kind: "undo" };
    case "y": return { kind: "redo" };
    case "n": return shift || alt ? null : { kind: "insert" };
    case "d": return shift ? { kind: "detail" } : alt ? null : { kind: "duplicate" };
    case " ": return { kind: "selectColumn" };
    case "Home": return { kind: "edge", rows: -1, cols: -1, extend: shift };
    case "End": return { kind: "edge", rows: 1, cols: 1, extend: shift };
    default: return null;
  }
}

function plainCommand(e: KeyLike): GridCommand | null {
  const { key, shiftKey: shift, altKey: alt } = e;
  switch (key) {
    case "Enter": return { kind: "edit", popup: shift };
    case "F2": return { kind: "edit", popup: shift };
    case "F4": return { kind: "foreignKey" };
    case "Tab": return { kind: "tab", back: shift };
    case "Escape": return { kind: "collapse" };
    case "Backspace": return { kind: "clear" };
    case "Delete": return shift ? { kind: "setNull" } : alt ? { kind: "setDefault" } : { kind: "delete" };
    case "Insert": return alt ? { kind: "insert" } : null;
    case "Home": return { kind: "edge", rows: 0, cols: -1, extend: shift };
    case "End": return { kind: "edge", rows: 0, cols: 1, extend: shift };
    case "PageUp": return { kind: "page", direction: -1, extend: shift };
    case "PageDown": return { kind: "page", direction: 1, extend: shift };
    case " ": return shift ? { kind: "selectRow" } : { kind: "space" };
    default: return null;
  }
}

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * Maps a key event to a grid command, or null to let it bubble (e.g. Ctrl+S,
 * Ctrl+T, Alt mnemonics on Windows/Linux).
 */
export function keyCommand(e: KeyLike, mac = IS_MAC): GridCommand | null {
  const mod = e.ctrlKey || e.metaKey;
  const arrow = ARROWS[e.key];
  if (arrow) {
    if (e.altKey) return null;
    const [rows, cols] = arrow;
    return mod
      ? { kind: "edge", rows: rows as -1 | 0 | 1, cols: cols as -1 | 0 | 1, extend: e.shiftKey }
      : { kind: "move", rows, cols, extend: e.shiftKey };
  }
  const command = mod ? modifiedCommand(e.key.length === 1 ? e.key.toLowerCase() : e.key, e.shiftKey, e.altKey) : plainCommand(e);
  if (command) return command;
  // AltGr arrives as Ctrl+Alt on Windows; macOS Option composes characters.
  // Plain Alt+key elsewhere is an application shortcut and must bubble.
  const altGr = e.ctrlKey && e.altKey && !e.metaKey;
  const printable = e.key.length === 1 && (altGr || (!mod && (!e.altKey || mac)));
  return printable ? { kind: "type", text: e.key } : null;
}

export interface KeyboardContext {
  selection: GridSelectionApi;
  rowCount: number;
  colCount: number;
  /** Rows that fit in the viewport, for PageUp/PageDown. */
  pageRows: () => number;
  actions: GridActions;
  startEdit: (pos: CellPos, options: { text?: string; popup?: boolean }) => void;
  /** Toggles a boolean cell in place; returns false when the cell is not a boolean. */
  toggleBoolean: (pos: CellPos) => boolean;
  toggleDetail: () => void;
  navigateForeignKey: (pos: CellPos) => void;
}

function runNavigation(command: GridCommand, ctx: KeyboardContext): boolean {
  const { selection: api, rowCount, colCount } = ctx;
  const focus = api.selection.focus;
  switch (command.kind) {
    case "move":
      api.move(command.rows, command.cols, command.extend);
      return true;
    case "edge": {
      const row = command.rows < 0 ? 0 : command.rows > 0 ? rowCount - 1 : focus.row;
      const col = command.cols < 0 ? 0 : command.cols > 0 ? colCount - 1 : focus.col;
      api.moveTo({ row, col }, command.extend);
      return true;
    }
    case "page":
      api.move(command.direction * Math.max(1, ctx.pageRows()), 0, command.extend);
      return true;
    case "tab": {
      const step = command.back ? -1 : 1;
      const col = focus.col + step;
      if (col >= 0 && col < colCount) api.moveTo({ row: focus.row, col }, false);
      else if (focus.row + step >= 0 && focus.row + step < rowCount)
        api.moveTo({ row: focus.row + step, col: command.back ? colCount - 1 : 0 }, false);
      // At the first/last cell Tab leaves the grid instead of trapping focus.
      else return false;
      return true;
    }
    case "collapse": {
      const { anchor, extra } = api.selection;
      // Nothing to collapse: let Escape reach outer handlers (e.g. cancel a running query).
      if (!extra.length && anchor.row === focus.row && anchor.col === focus.col) return false;
      api.collapse();
      return true;
    }
    case "selectAll": api.selectAll(); return true;
    case "selectRow": api.selectRows(focus.row, focus.row); return true;
    case "selectColumn": api.selectCols(focus.col, focus.col); return true;
    default:
      return false;
  }
}

function runCommand(command: GridCommand, ctx: KeyboardContext): boolean {
  if (runNavigation(command, ctx)) return true;
  const { actions } = ctx;
  const focus = ctx.selection.selection.focus;
  switch (command.kind) {
    case "edit": ctx.startEdit(focus, { popup: command.popup }); return true;
    case "type": ctx.startEdit(focus, { text: command.text }); return true;
    case "clear": ctx.startEdit(focus, { text: "" }); return true;
    case "space":
      if (ctx.toggleBoolean(focus)) return true;
      ctx.startEdit(focus, { text: " " });
      return true;
    case "copy": actions.copy("tsv"); return true;
    case "paste": actions.pasteFromClipboard(); return true;
    case "setNull": actions.setSelected(null); return true;
    case "setDefault": actions.setSelected(DEFAULT_VALUE); return true;
    case "delete": actions.toggleDeleteSelected(); return true;
    case "insert": actions.insertRow(); return true;
    case "duplicate": actions.duplicateSelected(); return true;
    case "revert": actions.revertSelected(); return true;
    case "undo": actions.undo(); return true;
    case "redo": actions.redo(); return true;
    case "detail": ctx.toggleDetail(); return true;
    case "foreignKey": ctx.navigateForeignKey(focus); return true;
    default:
      return false;
  }
}

/** Returns the grid's keydown handler; it reads the latest context through a ref. */
const WITHOUT_ROWS = new Set<GridCommand["kind"]>(["insert", "paste", "undo", "redo", "detail"]);

export function useGridKeyboard(ctx: KeyboardContext) {
  const ref = useRef(ctx);
  ref.current = ctx;
  return useCallback((e: React.KeyboardEvent) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    const command = keyCommand(e);
    if (!command) return;
    const current = ref.current;
    if (current.rowCount === 0 && !WITHOUT_ROWS.has(command.kind)) return;
    if (!runCommand(command, current)) return;
    e.preventDefault();
    e.stopPropagation();
  }, []);
}
