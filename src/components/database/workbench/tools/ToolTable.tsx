// Dense, keyboard-navigable table for tool results (processes, locks, grants,
// diff rows). Sorting is client-side; long lists are virtualized.
import { useMemo, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { nextSort, sortRows, type SortState, type SortValue } from "./tableSort";

export interface ToolColumn<T> {
  key: string;
  label: string;
  /** CSS width, e.g. "6rem". The column without width takes the rest. */
  width?: string;
  align?: "left" | "right";
  render: (row: T) => ReactNode;
  /** Enables header sorting for this column. */
  sortValue?: (row: T) => SortValue;
  /** Full value tooltip for truncated cells. */
  title?: (row: T) => string | undefined;
}

export type RowTone = "current" | "added" | "removed" | "changed" | "muted";

const TONE_BG: Record<RowTone, string> = {
  current: "color-mix(in srgb, var(--t-accent) 10%, transparent)",
  added: "color-mix(in srgb, var(--t-status-connected) 10%, transparent)",
  removed: "color-mix(in srgb, var(--t-status-error) 10%, transparent)",
  changed: "color-mix(in srgb, var(--t-status-warning) 10%, transparent)",
  muted: "transparent",
};

interface Props<T> {
  columns: ToolColumn<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  ariaLabel: string;
  sort?: SortState | null;
  onSortChange?: (sort: SortState | null) => void;
  selectedKey?: string | null;
  onSelect?: (row: T) => void;
  onActivate?: (row: T) => void;
  rowTone?: (row: T) => RowTone | undefined;
  emptyText?: string;
}

const ROW_PX = 28;
const VIRTUALIZE_AT = 200;

export function ToolTable<T>({
  columns, rows, rowKey, ariaLabel, sort = null, onSortChange, selectedKey, onSelect, onActivate, rowTone, emptyText,
}: Props<T>) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const byKey = useMemo(() => new Map(columns.map((c) => [c.key, c])), [columns]);
  const sorted = useMemo(
    () => sortRows(rows, sort, (row, key) => byKey.get(key)?.sortValue?.(row)),
    [rows, sort, byKey],
  );
  const virtual = sorted.length > VIRTUALIZE_AT;
  const virtualizer = useVirtualizer({
    count: sorted.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_PX,
    overscan: 12,
  });
  const selectedIndex = selectedKey ? sorted.findIndex((r) => rowKey(r) === selectedKey) : -1;

  const move = (index: number) => {
    const row = sorted[Math.max(0, Math.min(sorted.length - 1, index))];
    if (!row) return;
    onSelect?.(row);
    const target = sorted.indexOf(row);
    if (virtual) virtualizer.scrollToIndex(target);
    else scrollRef.current?.querySelector(`[data-row-index="${target}"]`)?.scrollIntoView({ block: "nearest" });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const page = Math.max(1, Math.floor((scrollRef.current?.clientHeight ?? 280) / ROW_PX) - 1);
    const steps: Record<string, number> = {
      ArrowDown: selectedIndex + 1, ArrowUp: selectedIndex - 1, PageDown: selectedIndex + page,
      PageUp: selectedIndex - page, Home: 0, End: sorted.length - 1,
    };
    if (e.key in steps) {
      e.preventDefault();
      move(steps[e.key]);
    } else if (e.key === "Enter" && selectedIndex >= 0 && onActivate) {
      e.preventDefault();
      onActivate(sorted[selectedIndex]);
    }
  };

  const items = virtual
    ? virtualizer.getVirtualItems().map((v) => ({ index: v.index, start: v.start }))
    : sorted.map((_, index) => ({ index, start: index * ROW_PX }));
  const padTop = virtual && items.length ? items[0].start : 0;
  const padBottom = virtual && items.length
    ? virtualizer.getTotalSize() - items[items.length - 1].start - ROW_PX
    : 0;

  return (
    <div
      ref={scrollRef}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="relative flex-1 min-h-0 overflow-auto outline-hidden focus-visible:ring-1 focus-visible:ring-(--t-accent)"
    >
      <table role="grid" aria-label={ariaLabel} aria-rowcount={sorted.length} className="w-full table-fixed border-collapse text-sm">
        <colgroup>
          {columns.map((c) => <col key={c.key} style={c.width ? { width: c.width } : undefined} />)}
        </colgroup>
        <thead className="sticky top-0 z-10 bg-(--t-bg-toolbar)">
          <tr role="row">
            {columns.map((c) => (
              <HeaderCell key={c.key} column={c} sort={sort} onSortChange={onSortChange} />
            ))}
          </tr>
        </thead>
        <tbody>
          {padTop > 0 && <tr aria-hidden style={{ height: padTop }} />}
          {items.map(({ index }) => {
            const row = sorted[index];
            const key = rowKey(row);
            const selected = key === selectedKey;
            const tone = rowTone?.(row);
            return (
              <tr
                key={key}
                role="row"
                data-row-index={index}
                aria-selected={selected}
                onClick={() => onSelect?.(row)}
                onDoubleClick={() => onActivate?.(row)}
                className={`h-[1.867rem] border-b border-(--t-border) cursor-default ${selected ? "outline outline-1 -outline-offset-1 outline-(--t-accent)" : "hover:bg-(--t-bg-card-hover)"}`}
                style={tone ? { background: TONE_BG[tone], opacity: tone === "muted" ? 0.6 : undefined } : undefined}
              >
                {columns.map((c) => (
                  <td
                    key={c.key}
                    role="gridcell"
                    title={c.title?.(row)}
                    className={`px-2 truncate whitespace-nowrap ${c.align === "right" ? "text-right tabular-nums" : ""}`}
                  >
                    {c.render(row)}
                  </td>
                ))}
              </tr>
            );
          })}
          {padBottom > 0 && <tr aria-hidden style={{ height: padBottom }} />}
        </tbody>
      </table>
      {!sorted.length && emptyText && (
        <p className="px-3 py-6 text-center text-xs text-(--t-text-dim)">{emptyText}</p>
      )}
    </div>
  );
}

function HeaderCell<T>({
  column, sort, onSortChange,
}: {
  column: ToolColumn<T>;
  sort: SortState | null;
  onSortChange?: (sort: SortState | null) => void;
}) {
  const active = sort?.key === column.key;
  const ariaSort = active ? (sort?.descending ? "descending" : "ascending") : "none";
  const sortable = !!column.sortValue && !!onSortChange;
  const content = (
    <>
      <span className="truncate">{column.label}</span>
      {active && <Icon icon={sort?.descending ? "lucide:arrow-down" : "lucide:arrow-up"} width={12} className="shrink-0 text-(--t-accent)" />}
    </>
  );
  return (
    <th
      role="columnheader"
      aria-sort={sortable ? ariaSort : undefined}
      className={`h-[1.867rem] px-2 text-xs font-semibold text-(--t-text-dim) border-b border-(--t-border) ${column.align === "right" ? "text-right" : "text-left"}`}
    >
      {sortable ? (
        <button
          type="button"
          onClick={() => onSortChange?.(nextSort(sort, column.key))}
          className={`inline-flex items-center gap-1 max-w-full hover:text-(--t-text-primary) ${column.align === "right" ? "flex-row-reverse" : ""}`}
        >
          {content}
        </button>
      ) : (
        <span className="inline-flex items-center gap-1 max-w-full">{content}</span>
      )}
    </th>
  );
}
