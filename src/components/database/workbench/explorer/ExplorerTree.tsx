// Keyboard-navigable tree for the explorer rows. One focusable container with
// aria-activedescendant (arrows move, Right/Left expand/collapse or step
// in/out, Enter opens, Space toggles, Shift+F10 opens the menu). Large trees
// render through @tanstack/react-virtual; small ones render plainly.
import { useId, useRef, type KeyboardEvent, type Ref } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ExplorerRow, type RowEvents } from "./ExplorerRow";
import { parentIndex, type TreeRow } from "./treeModel";

/** Above this many rows only the visible window is rendered. */
export const VIRTUALIZE_AFTER = 250;
const ROW_PX = 24;
const PAGE = 10;

export interface ExplorerTreeProps {
  rows: TreeRow[];
  selectedId: string | null;
  focused: boolean;
  label: string;
  events: RowEvents;
  treeRef?: Ref<HTMLDivElement>;
  onFocusChange: (focused: boolean) => void;
}

function useKeyboard(
  rows: TreeRow[],
  selectedId: string | null,
  events: RowEvents,
  reveal: (index: number) => void,
  rowElement: (index: number) => HTMLElement | null,
) {
  return (e: KeyboardEvent<HTMLDivElement>) => {
    if (!rows.length) return;
    const index = rows.findIndex((r) => r.id === selectedId);
    const row = rows[index] as TreeRow | undefined;
    const move = (to: number) => {
      const next = Math.max(0, Math.min(rows.length - 1, to));
      events.onSelect(rows[next]);
      reveal(next);
    };
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    const jumps: Record<string, number> = {
      ArrowDown: index < 0 ? 0 : index + 1,
      ArrowUp: index < 0 ? 0 : index - 1,
      Home: 0,
      End: rows.length - 1,
      PageDown: index + PAGE,
      PageUp: index - PAGE,
    };
    if (e.key in jumps) {
      handled();
      move(jumps[e.key]);
      return;
    }
    if (!row) return;
    if (e.key === "ArrowRight") {
      handled();
      if (row.expandable && !row.expanded) events.onToggle(row);
      else if (row.expanded) move(index + 1);
    } else if (e.key === "ArrowLeft") {
      handled();
      if (row.expandable && row.expanded) events.onToggle(row);
      else if (parentIndex(rows, index) >= 0) move(parentIndex(rows, index));
    } else if (e.key === "Enter") {
      handled();
      events.onActivate(row);
    } else if (e.key === " ") {
      handled();
      if (row.expandable) events.onToggle(row);
    } else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      handled();
      const box = rowElement(index)?.getBoundingClientRect();
      events.onMenu(row, { x: (box?.left ?? 0) + 24, y: box?.bottom ?? 0 });
    }
  };
}

export function ExplorerTree({
  rows, selectedId, focused, label, events, treeRef, onFocusChange,
}: ExplorerTreeProps) {
  const baseId = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtual = rows.length > VIRTUALIZE_AFTER;
  const virtualizer = useVirtualizer({
    count: virtual ? rows.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_PX,
    overscan: 16,
  });
  const domId = (index: number) => baseId + "-row-" + index;
  const rowElement = (index: number) => document.getElementById(domId(index));
  const reveal = (index: number) => {
    if (virtual) virtualizer.scrollToIndex(index, { align: "auto" });
    else rowElement(index)?.scrollIntoView({ block: "nearest" });
  };
  const onKeyDown = useKeyboard(rows, selectedId, events, reveal, rowElement);
  const selectedIndex = rows.findIndex((r) => r.id === selectedId);
  const row = (index: number, extra?: { style: React.CSSProperties; measure: (el: HTMLDivElement | null) => void }) => (
    <ExplorerRow
      key={rows[index].id}
      row={rows[index]}
      index={index}
      domId={domId(index)}
      selected={index === selectedIndex}
      focused={focused}
      events={events}
      style={extra?.style}
      measureRef={extra?.measure}
    />
  );
  return (
    <div
      ref={(el) => {
        scrollRef.current = el;
        if (typeof treeRef === "function") treeRef(el);
        else if (treeRef) (treeRef as { current: HTMLDivElement | null }).current = el;
      }}
      role="tree"
      aria-label={label}
      tabIndex={0}
      aria-activedescendant={selectedIndex >= 0 ? domId(selectedIndex) : undefined}
      onKeyDown={onKeyDown}
      onFocus={() => onFocusChange(true)}
      onBlur={() => onFocusChange(false)}
      className="flex-1 min-h-0 overflow-auto py-1 outline-hidden"
    >
      {virtual ? (
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) =>
            row(item.index, {
              style: { position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${item.start}px)` },
              measure: virtualizer.measureElement,
            }),
          )}
        </div>
      ) : (
        rows.map((_, index) => row(index))
      )}
    </div>
  );
}
