import { useRef, useState } from "react";
import { reorder } from "@/utils/reorderList";

/** Grip-handle drag reorder for an id-keyed list, by mouse or touch (pointer events).
 *  Spread containerProps on the list, handleProps on each grip, rowProps and rowStyle on each row. */
export function useListReorder<T extends { id: string }>(
  items: T[],
  onChange: (next: T[]) => void,
) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; pos: "before" | "after" } | null>(null);
  const dragRef = useRef<string | null>(null);

  const cancel = () => {
    dragRef.current = null;
    setDraggingId(null);
    setOver(null);
  };

  const drop = () => {
    const fromId = dragRef.current;
    if (!fromId || !over || fromId === over.id) return cancel();
    onChange(reorder(items, fromId, over.id, over.pos));
    cancel();
  };

  // The grip captures the pointer, so the row under the finger comes from the point, not the event target.
  const track = (e: React.PointerEvent<HTMLElement>) => {
    if (!dragRef.current) return;
    const hit = document.elementFromPoint?.(e.clientX, e.clientY) ?? (e.target as Element);
    const row = hit?.closest<HTMLElement>("[data-reorder-id]");
    const id = row?.dataset.reorderId;
    if (!row || !id || id === dragRef.current) return;
    const rect = row.getBoundingClientRect();
    setOver({ id, pos: e.clientY < rect.top + rect.height / 2 ? "before" : "after" });
  };

  return {
    dragging: draggingId !== null,
    containerProps: { onPointerMove: track, onPointerUp: drop, onPointerCancel: cancel },
    handleProps: (id: string) => ({
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        e.currentTarget.setPointerCapture?.(e.pointerId);
        dragRef.current = id;
        setDraggingId(id);
      },
      style: { touchAction: "none" } as React.CSSProperties,
    }),
    rowProps: (id: string): React.HTMLAttributes<HTMLElement> & { "data-reorder-id": string } => ({ "data-reorder-id": id }),
    rowStyle: (id: string): React.CSSProperties => {
      const isOver = over?.id === id && draggingId !== id;
      return {
        opacity: draggingId === id ? 0.4 : 1,
        cursor: draggingId !== null ? "grabbing" : undefined,
        userSelect: "none",
        ...(isOver && over.pos === "before" ? { borderTopColor: "var(--t-accent)" } : {}),
        ...(isOver && over.pos === "after" ? { borderBottomColor: "var(--t-accent)" } : {}),
      };
    },
  };
}
