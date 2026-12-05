import { useCallback, useState, type CSSProperties, type ReactNode } from "react";

export type Viewport = { scrollLeft: number; gutter: number; end: boolean };

export function useListViewport(): [Viewport, (el: HTMLElement) => void] {
  const [viewport, setViewport] = useState<Viewport>({ scrollLeft: 0, gutter: 0, end: false });
  const report = useCallback((el: HTMLElement) => {
    const next = { scrollLeft: el.scrollLeft, gutter: el.offsetWidth - el.clientWidth, end: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 };
    setViewport((prev) => (prev.scrollLeft === next.scrollLeft && prev.gutter === next.gutter && prev.end === next.end ? prev : next));
  }, []);
  return [viewport, report];
}

export function useRowHover() {
  const [hovered, setHovered] = useState(false);
  return { hovered, hoverHandlers: { onMouseEnter: () => setHovered(true), onMouseLeave: () => setHovered(false) } };
}

export const LIST_ROW_CLASS = "grid items-center gap-2 px-2 py-1.5 my-px mr-1 ml-3 rounded-sm transition-colors cursor-default select-none relative";

export const COLUMN_LABEL_STYLE: CSSProperties = { fontSize: "0.6875rem", fontWeight: 600, letterSpacing: "0.055em", textTransform: "uppercase" };

export const tint = (pct: number, color = "var(--t-accent)") => `color-mix(in srgb, ${color} ${pct}%, transparent)`;

export function listRowSurface({ selected = false, hovered = false, dropTarget = false, striped = false }: {
  selected?: boolean; hovered?: boolean; dropTarget?: boolean; striped?: boolean;
}): CSSProperties {
  if (dropTarget) return { background: tint(35), border: `1px solid ${tint(70)}` };
  if (selected) return { background: tint(22), border: `1px solid ${tint(45)}` };
  if (hovered) return { background: tint(5, "var(--t-text-primary)"), border: `1px solid ${tint(6, "var(--t-text-primary)")}` };
  if (striped) return { background: tint(3, "var(--t-text-primary)"), border: "1px solid transparent" };
  return { background: "transparent", border: "1px solid transparent" };
}

/** Sits outside the rows' scroller, so it mirrors their sideways scroll and reserves the scrollbar gutter. */
export function ColumnHeaderBar({ template, minWidth, viewport, children }: { template: string; minWidth?: number; viewport: Viewport; children: ReactNode }) {
  return (
    <div className="h-7 pl-5 shrink-0 overflow-hidden" style={{ borderBottom: "1px solid var(--t-border)", paddingRight: 12 + viewport.gutter }}>
      <div className="grid items-stretch gap-2 h-full" style={{ gridTemplateColumns: template, minWidth, transform: `translateX(${-viewport.scrollLeft}px)` }}>
        {children}
      </div>
    </div>
  );
}
