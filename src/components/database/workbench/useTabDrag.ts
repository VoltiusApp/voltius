// Pointer-driven drag reorder for the workbench tab strip. HTML5 drag and drop
// is unavailable while Tauri's file-drop handler is on, so this follows the
// pointer instead: past a small threshold the tab is "picked up", the
// insertion point follows the pointer and release calls moveTab.
import { useRef, useState, type PointerEvent, type RefObject } from "react";
import { useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import { insertionIndex, moveTarget } from "./tabModel";

const THRESHOLD_PX = 5;

export interface TabDragState {
  from: number;
  insertAt: number;
}

export function useTabDrag(
  sessionId: string,
  stripRef: RefObject<HTMLElement | null>,
  autoScroll: { near: (x: number) => void; stop: () => void },
) {
  const pending = useRef<{ from: number; x: number; active: boolean } | null>(null);
  const [drag, setDrag] = useState<TabDragState | null>(null);

  const insertAt = (x: number) => {
    const tabs = stripRef.current?.querySelectorAll<HTMLElement>("[data-tab-index]") ?? [];
    return insertionIndex(
      [...tabs].map((el) => {
        const box = el.getBoundingClientRect();
        return { left: box.left, width: box.width };
      }),
      x,
    );
  };

  const end = () => {
    pending.current = null;
    setDrag(null);
    autoScroll.stop();
  };

  const handlers = (index: number) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button === 0) pending.current = { from: index, x: e.clientX, active: false };
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const state = pending.current;
      if (!state) return;
      if (!state.active) {
        if (Math.abs(e.clientX - state.x) < THRESHOLD_PX) return;
        state.active = true;
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }
      autoScroll.near(e.clientX);
      setDrag({ from: state.from, insertAt: insertAt(e.clientX) });
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      const state = pending.current;
      if (state?.active) {
        const to = moveTarget(state.from, insertAt(e.clientX));
        if (to !== state.from) useDatabaseWorkbench.getState().moveTab(sessionId, state.from, to);
      }
      end();
    },
    onPointerCancel: end,
  });

  return { drag, handlers };
}
