import { useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { toLayoutPx } from "@/utils/layoutPx";

type DragEvent = ReactPointerEvent<HTMLElement>;

interface PointerDragOptions<T> {
  cursor: string;
  begin: (e: DragEvent) => T;
  /** `dx` is the horizontal distance from the start, in layout pixels. */
  move: (e: DragEvent, origin: T, dx: number) => void;
}

export function usePointerDrag<T>({ cursor, begin, move }: PointerDragOptions<T>) {
  const originRef = useRef<{ value: T; x: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const setBodyDragStyle = (doc: Document, active: boolean) => {
    doc.body.style.cursor = active ? cursor : "";
    doc.body.style.userSelect = active ? "none" : "";
  };

  const finish = (e: DragEvent) => {
    if (!originRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    originRef.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    setBodyDragStyle(e.currentTarget.ownerDocument, false);
  };

  const handlers = {
    onPointerDown: (e: DragEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      originRef.current = { value: begin(e), x: e.clientX };
      setDragging(true);
      e.currentTarget.setPointerCapture?.(e.pointerId);
      setBodyDragStyle(e.currentTarget.ownerDocument, true);
    },
    onPointerMove: (e: DragEvent) => {
      if (!originRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      const { value, x } = originRef.current;
      move(e, value, toLayoutPx(e.clientX - x));
    },
    onPointerUp: finish,
    onPointerCancel: finish,
  };

  return { dragging, handlers };
}
