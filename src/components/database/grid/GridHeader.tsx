// Sticky header row: column name, type subtitle, key icons, sort indicator,
// options menu and a resize handle per column.
import { memo, useRef } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { SortKey } from "@/lib/database/types";
import { HEADER_HEIGHT } from "./columnLayout";
import { sortOf } from "./gridSort";
import { PINNED_EDGE, type RowView } from "./GridRow";

export interface GridHeaderProps {
  view: RowView;
  colStart: number;
  colEnd: number;
  padLeft: number;
  sort?: SortKey[];
  sortable: boolean;
  focusCol: number;
  onSort: (column: number, additive: boolean) => void;
  onResize: (column: number, width: number) => void;
  onAutoFit: (column: number) => void;
  /** Opens the column menu; `slot` is the view column. */
  onMenu: (slot: number, at: { x: number; y: number }) => void;
  onColumnsMenu: (at: { x: number; y: number }) => void;
  onSelectAll: () => void;
}

function ResizeHandle({ width, onResize, onAutoFit, label }: {
  width: number;
  onResize: (width: number) => void;
  onAutoFit: () => void;
  label: string;
}) {
  const start = useRef<{ x: number; width: number } | null>(null);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title={label}
      className="absolute top-0 -right-[3px] z-[1] w-[6px] h-full cursor-col-resize hover:bg-(--t-accent) active:bg-(--t-accent) opacity-60"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => { e.stopPropagation(); onAutoFit(); }}
      onPointerDown={(e) => {
        e.stopPropagation();
        e.preventDefault();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        start.current = { x: e.clientX, width };
      }}
      onPointerMove={(e) => {
        if (start.current) onResize(start.current.width + e.clientX - start.current.x);
      }}
      onPointerUp={(e) => {
        start.current = null;
        e.currentTarget.releasePointerCapture?.(e.pointerId);
      }}
    />
  );
}

function SortIndicator({ descending, position, multi }: { descending: boolean; position: number; multi: boolean }) {
  return (
    <span className="flex items-center text-(--t-accent)">
      <Icon icon={descending ? "lucide:arrow-down" : "lucide:arrow-up"} width={12} />
      {multi && <span className="text-[9px] font-bold tabular-nums">{position}</span>}
    </span>
  );
}

function GridHeaderImpl(props: GridHeaderProps) {
  const { view, colStart, colEnd, padLeft, sort, sortable, focusCol } = props;
  const { t } = useTranslation();
  const multi = (sort?.length ?? 0) > 1;

  const headerCell = (col: number) => {
    const column = view.order[col];
    const meta = view.columns[column];
    const sorted = sortOf(sort, column);
    const pinned = col < view.pinnedCount;
    const pk = meta.primaryKeyOrdinal ?? 0;
    const fk = meta.foreignKey;
    const tooltip = [meta.name + " · " + meta.type, meta.comment, sortable ? t("database.grid.header.sortHint") : ""]
      .filter(Boolean)
      .join("\n");
    return (
      <div
        key={col}
        role="columnheader"
        aria-colindex={col + 2}
        aria-sort={sorted ? (sorted.descending ? "descending" : "ascending") : "none"}
        data-hc={col}
        title={tooltip}
        className={[
          "group/head relative shrink-0 h-full flex flex-col justify-center gap-px pl-2 pr-1 min-w-0 select-none",
          "border-r border-b border-(--g-line) bg-(--g-header)",
          sortable ? "cursor-pointer hover:bg-(--g-hover)" : "",
          focusCol === col ? "shadow-[inset_0_-2px_0_var(--t-accent)]" : "",
          pinned ? "sticky z-[4]" : "",
          pinned && col === view.pinnedCount - 1 ? PINNED_EDGE : "",
        ].join(" ")}
        style={{ width: view.widths[column], left: pinned ? view.pinnedLefts[col] : undefined }}
        onClick={(e) => sortable && props.onSort(column, e.shiftKey)}
        onContextMenu={(e) => {
          e.preventDefault();
          props.onMenu(col, { x: e.clientX, y: e.clientY });
        }}
      >
        <div className="flex items-center gap-1 min-w-0">
          {pk > 0 && (
            <span title={t("database.grid.header.primaryKey", { position: pk })} className="shrink-0 flex text-(--t-status-warning)">
              <Icon icon="lucide:key-round" width={11} />
            </span>
          )}
          {fk && (
            <span title={t("database.grid.header.foreignKey", { target: `${fk.schema}.${fk.table}.${fk.column}` })} className="shrink-0 flex text-(--t-accent)">
              <Icon icon="lucide:link-2" width={11} />
            </span>
          )}
          <span className="truncate text-[12px] font-semibold text-(--t-text-primary)">{meta.name}</span>
          <span className="ml-auto shrink-0 flex items-center gap-0.5">
            {sorted && <SortIndicator descending={sorted.descending} position={sorted.position} multi={multi} />}
            <button
              type="button"
              tabIndex={-1}
              aria-label={t("database.grid.header.menu")}
              title={t("database.grid.header.menu")}
              className="w-4 h-4 grid place-items-center rounded-sm text-(--t-text-dim) opacity-0 group-hover/head:opacity-100 focus-visible:opacity-100 hover:bg-(--g-badge) hover:text-(--t-text-primary)"
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                props.onMenu(col, { x: rect.left, y: rect.bottom + 4 });
              }}
            >
              <Icon icon="lucide:chevron-down" width={12} />
            </button>
          </span>
        </div>
        <span className="truncate text-[10.5px] leading-tight font-mono text-(--t-text-dim)">{meta.type}</span>
        <ResizeHandle
          width={view.widths[column]}
          label={t("database.grid.header.resize")}
          onResize={(width) => props.onResize(column, width)}
          onAutoFit={() => props.onAutoFit(column)}
        />
      </div>
    );
  };

  const cells = [];
  for (let col = 0; col < view.pinnedCount; col++) cells.push(headerCell(col));
  if (padLeft > 0) cells.push(<div key="pad" aria-hidden className="shrink-0 border-b border-(--g-line) bg-(--g-header)" style={{ width: padLeft }} />);
  for (let col = Math.max(colStart, view.pinnedCount); col <= colEnd; col++) cells.push(headerCell(col));

  return (
    <div role="row" aria-rowindex={1} className="sticky top-0 z-[3] flex" style={{ height: HEADER_HEIGHT, width: view.totalWidth }}>
      <div
        role="columnheader"
        aria-colindex={1}
        className="sticky left-0 z-[5] shrink-0 h-full flex items-center justify-between px-1 border-r border-b border-(--g-line) bg-(--g-header)"
        style={{ width: view.gutter }}
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label={t("database.grid.header.selectAll")}
          title={t("database.grid.header.selectAll") + " (Ctrl+A)"}
          className="w-5 h-5 grid place-items-center rounded-sm text-(--t-text-dim) hover:bg-(--g-badge) hover:text-(--t-text-primary)"
          onClick={props.onSelectAll}
        >
          <Icon icon="lucide:square-dashed-mouse-pointer" width={12} />
        </button>
        <button
          type="button"
          tabIndex={-1}
          aria-label={t("database.grid.header.columns")}
          title={t("database.grid.header.columns")}
          className="w-5 h-5 grid place-items-center rounded-sm text-(--t-text-dim) hover:bg-(--g-badge) hover:text-(--t-text-primary)"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            props.onColumnsMenu({ x: rect.left, y: rect.bottom + 4 });
          }}
        >
          <Icon icon="lucide:columns-3" width={12} />
        </button>
      </div>
      {cells}
    </div>
  );
}

export const GridHeader = memo(GridHeaderImpl);
