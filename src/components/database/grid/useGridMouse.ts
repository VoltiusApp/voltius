// Delegated mouse handling for the grid body: selection (click, Shift/Ctrl,
// drag), row-number gutter, double-click editing, context menu and FK arrows.
import { useCallback, useEffect, useRef } from "react";
import { isCellSelected, type GridSelectionApi } from "./useGridSelection";
import type { CellPos } from "./types";

export interface MouseContext {
  selection: GridSelectionApi;
  startEdit: (pos: CellPos, options: { text?: string; popup?: boolean }) => void;
  openCellMenu: (pos: CellPos, at: { x: number; y: number }) => void;
  navigateForeignKey: (pos: CellPos) => void;
}

interface Hit {
  pos: CellPos;
  gutter: boolean;
}

/** Cell (or gutter) under an event target, from the data attributes on rows and cells. */
export function hitTest(target: EventTarget | null): Hit | null {
  if (!(target instanceof Element)) return null;
  const rowEl = target.closest("[data-r]");
  if (!rowEl) return null;
  const row = Number(rowEl.getAttribute("data-r"));
  if (target.closest("[data-gutter]")) return { pos: { row, col: 0 }, gutter: true };
  const cellEl = target.closest("[data-c]");
  if (!cellEl) return null;
  return { pos: { row, col: Number(cellEl.getAttribute("data-c")) }, gutter: false };
}

export function useGridMouse(ctx: MouseContext) {
  const ref = useRef(ctx);
  ref.current = ctx;
  const drag = useRef<"cells" | "rows" | null>(null);

  useEffect(() => {
    const stop = () => {
      drag.current = null;
    };
    window.addEventListener("mouseup", stop);
    return () => window.removeEventListener("mouseup", stop);
  }, []);

  const onMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0 && e.button !== 2) return;
    const hit = hitTest(e.target);
    if (!hit) return;
    const api = ref.current.selection;
    const additive = e.ctrlKey || e.metaKey;
    if (hit.gutter) {
      if (e.button === 2) return;
      api.selectRows(hit.pos.row, hit.pos.row, e.shiftKey ? "extend" : additive ? "add" : "replace");
      drag.current = "rows";
      return;
    }
    // Right-clicking inside the selection keeps it, so menu actions apply to all of it.
    if (e.button === 2) {
      if (!isCellSelected(api.selection, hit.pos.row, hit.pos.col)) api.select(hit.pos);
      return;
    }
    api.select(hit.pos, e.shiftKey ? "extend" : additive ? "add" : "replace");
    drag.current = "cells";
  }, []);

  const onMouseOver = useCallback((e: React.MouseEvent) => {
    if (!drag.current || !(e.buttons & 1)) return;
    const hit = hitTest(e.target);
    if (!hit) return;
    const api = ref.current.selection;
    if (drag.current === "rows") api.selectRows(hit.pos.row, hit.pos.row, "extend");
    else if (!hit.gutter) api.moveTo(hit.pos, true);
  }, []);

  const onDoubleClick = useCallback((e: React.MouseEvent) => {
    const hit = hitTest(e.target);
    if (hit && !hit.gutter && !(e.target as Element).closest("[data-fk]")) ref.current.startEdit(hit.pos, {});
  }, []);

  const onContextMenu = useCallback((e: React.MouseEvent) => {
    // Inside an editor the native text menu (cut/copy/paste) stays available.
    if ((e.target as Element).closest?.("input, textarea")) return;
    const hit = hitTest(e.target);
    if (!hit || hit.gutter) return;
    e.preventDefault();
    ref.current.openCellMenu(hit.pos, { x: e.clientX, y: e.clientY });
  }, []);

  const onClick = useCallback((e: React.MouseEvent) => {
    if (!(e.target as Element).closest?.("[data-fk]")) return;
    const hit = hitTest(e.target);
    if (!hit) return;
    e.stopPropagation();
    ref.current.navigateForeignKey(hit.pos);
  }, []);

  return { onMouseDown, onMouseOver, onDoubleClick, onContextMenu, onClick };
}
