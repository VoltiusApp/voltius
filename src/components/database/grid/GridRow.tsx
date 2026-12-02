// One virtualized grid row. This is the hot path: cells are plain divs with
// static class strings, no per-cell components or handlers (events are
// delegated to the body), and the row is memoized on primitive props.
import { memo, type ReactNode } from "react";
import { cellText } from "@/lib/database/exporters";
import type { Cell } from "@/lib/database/gridEdits";
import { booleanOf, isNumericKind, type ValueKind } from "./cellValues";
import { ROW_HEIGHT } from "./columnLayout";
import { DEFAULT_VALUE, type PendingValue, type RowStatus } from "./pendingChanges";
import { parseRowSelection } from "./useGridSelection";
import type { GridColumn } from "./types";

/** Layout shared by every row and the header; memoized by the grid. */
export interface RowView {
  columns: readonly GridColumn[];
  kinds: readonly ValueKind[];
  /** View column → column index. */
  order: readonly number[];
  /** Width per column index. */
  widths: readonly number[];
  pinnedCount: number;
  /** Sticky left offset of each pinned view column (gutter included). */
  pinnedLefts: readonly number[];
  gutter: number;
  totalWidth: number;
  showForeignKeys: boolean;
  labels: { null: string; default: string };
  /** Id of the focused cell, referenced by the grid's aria-activedescendant. */
  activeId: string;
}

const DISPLAY_LIMIT = 400;
const BINARY_PREVIEW = 34;

function byteSize(bytes: number): string {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KiB";
  return (bytes / 1024 / 1024).toFixed(1) + " MiB";
}

/** Soft shadow on the right edge of the last pinned column (header and cells). */
export const PINNED_EDGE =
  "after:content-[''] after:absolute after:inset-y-0 after:-right-[7px] after:w-[6px] after:pointer-events-none " +
  "after:bg-[linear-gradient(to_right,color-mix(in_srgb,var(--t-text-primary)_24%,transparent),transparent)]";
const TOOLTIP_MIN = 24;

const BACKGROUND = {
  clean: ["bg-(--g-bg) group-hover/row:bg-(--g-hover)", "bg-(--g-stripe) group-hover/row:bg-(--g-hover)"],
  selected: "bg-(--g-sel)",
  changed: "bg-(--g-changed)",
  changedSelected: "bg-(--g-changed-sel)",
  inserted: "bg-(--g-inserted)",
  insertedSelected: "bg-(--g-inserted-sel)",
  deleted: "bg-(--g-deleted)",
  deletedSelected: "bg-(--g-deleted-sel)",
} as const;

function background(status: RowStatus, changed: boolean, selected: boolean, odd: number): string {
  if (status === "inserted") return selected ? BACKGROUND.insertedSelected : BACKGROUND.inserted;
  if (status === "deleted") return selected ? BACKGROUND.deletedSelected : BACKGROUND.deleted;
  if (changed) return selected ? BACKGROUND.changedSelected : BACKGROUND.changed;
  return selected ? BACKGROUND.selected : BACKGROUND.clean[odd];
}

const BADGE = "px-1 rounded-[3px] text-[10px] font-semibold tracking-wide leading-4 bg-(--g-badge)";

function Badge({ text, italic }: { text: string; italic?: boolean }) {
  return <span className={`${BADGE} ${italic ? "italic text-(--t-text-muted)" : "text-(--t-text-dim)"}`}>{text}</span>;
}

function ForeignKeyArrow() {
  return (
    <span
      data-fk=""
      aria-hidden
      className="ml-1 shrink-0 w-4 h-4 rounded-sm grid place-items-center cursor-pointer text-(--t-accent) opacity-0 group-hover/cell:opacity-100 hover:bg-(--g-badge)"
    >
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 12h14M13 6l6 6-6 6" />
      </svg>
    </span>
  );
}

function renderValue(value: PendingValue, kind: ValueKind, view: RowView): { node: ReactNode; title?: string } {
  if (value === DEFAULT_VALUE) return { node: <Badge text={view.labels.default} italic /> };
  if (value === null) return { node: <Badge text={view.labels.null} /> };
  if (kind === "boolean") {
    const flag = booleanOf(value);
    if (flag !== null)
      return {
        node: flag
          ? <span className="text-(--t-status-connected) font-semibold">✓</span>
          : <span className="text-(--t-text-dim)">✗</span>,
        title: String(value),
      };
  }
  if (value instanceof Uint8Array) {
    const size = byteSize(value.length);
    return {
      node: (
        <span className="truncate">
          <span className="mr-1.5 text-(--t-text-dim)">{size}</span>
          <span className="font-mono text-[12px]">{cellText(value, BINARY_PREVIEW)}</span>
        </span>
      ),
      title: size,
    };
  }
  const text = cellText(value as Cell, DISPLAY_LIMIT);
  const long = text.length > TOOLTIP_MIN || (typeof value === "string" && value.includes("\n"));
  return { node: <span className="truncate">{text}</span>, title: long ? text : undefined };
}

export interface GridRowProps {
  view: RowView;
  row: number;
  top: number;
  label: string;
  /** Loaded values; undefined for inserted rows. */
  values: readonly Cell[] | undefined;
  /** Pending values of this row (updates of a loaded row, or an inserted row's values). */
  pending: ReadonlyMap<number, PendingValue> | undefined;
  status: RowStatus;
  /** First and last rendered view column of the scrolling (unpinned) part. */
  colStart: number;
  colEnd: number;
  padLeft: number;
  /** From rowSelectionKey. */
  selKey: string;
  editorCol: number;
  editor: ReactNode;
}

const GUTTER_MARK: Record<RowStatus, string> = {
  clean: "",
  updated: "text-(--t-accent)",
  inserted: "text-(--t-status-connected)",
  deleted: "text-(--t-status-error)",
};

function GridRowImpl(props: GridRowProps) {
  const { view, row, top, label, values, pending, status, colStart, colEnd, padLeft, selKey, editorCol, editor } = props;
  const { spans, focusCol } = parseRowSelection(selKey);
  const odd = row % 2;
  const inSelection = (col: number) => spans.some(([a, b]) => col >= a && col <= b);

  const cell = (col: number) => {
    const column = view.order[col];
    const meta = view.columns[column];
    const kind = view.kinds[column];
    const inserted = status === "inserted";
    const changed = pending?.has(column) ?? false;
    const value: PendingValue = changed ? pending!.get(column)! : inserted ? DEFAULT_VALUE : (values?.[column] ?? null);
    const selected = inSelection(col);
    const pinned = col < view.pinnedCount;
    const { node, title } = renderValue(value, kind, view);
    const numeric = isNumericKind(kind) || typeof value === "bigint" || typeof value === "number";
    const align = kind === "boolean" ? "justify-center" : numeric ? "justify-end tabular-nums" : "";
    const fk = view.showForeignKeys && meta.foreignKey && value !== null && value !== DEFAULT_VALUE;
    return (
      <div
        key={col}
        role="gridcell"
        id={focusCol === col ? view.activeId : undefined}
        data-c={col}
        aria-colindex={col + 2}
        aria-selected={selected}
        title={title}
        className={[
          "group/cell relative h-full shrink-0 flex items-center px-2 min-w-0 border-r border-b border-(--g-line)",
          background(status, changed && !inserted, selected, odd),
          align,
          status === "deleted" ? "line-through text-(--t-text-dim)" : "text-(--t-text-primary)",
          changed && !inserted ? "shadow-[inset_2px_0_0_var(--t-accent)]" : "",
          pinned ? "sticky z-[1]" : "",
          pinned && col === view.pinnedCount - 1 ? PINNED_EDGE : "",
          focusCol === col ? "outline-2 -outline-offset-2 outline-(--g-focus)" : "",
        ].join(" ")}
        style={{ width: view.widths[column], left: pinned ? view.pinnedLefts[col] : undefined }}
      >
        {node}
        {fk && <ForeignKeyArrow />}
        {editorCol === col && editor}
      </div>
    );
  };

  const cells: ReactNode[] = [];
  for (let col = 0; col < view.pinnedCount; col++) cells.push(cell(col));
  if (padLeft > 0) cells.push(<div key="pad" aria-hidden className="shrink-0" style={{ width: padLeft }} />);
  for (let col = Math.max(colStart, view.pinnedCount); col <= colEnd; col++) cells.push(cell(col));

  return (
    <div
      role="row"
      data-r={row}
      aria-rowindex={row + 2}
      className={`group/row absolute left-0 top-0 flex text-[13px] ${editorCol >= 0 ? "z-[2]" : ""}`}
      style={{ transform: `translateY(${top}px)`, height: ROW_HEIGHT, width: view.totalWidth }}
    >
      <div
        role="rowheader"
        data-gutter=""
        className={[
          "sticky left-0 z-[2] shrink-0 h-full flex items-center justify-end gap-1 pr-2 border-r border-b border-(--g-line)",
          "text-[11px] tabular-nums select-none cursor-default",
          spans.length ? "bg-(--g-gutter-sel) text-(--t-text-primary)" : "bg-(--g-gutter) text-(--t-text-dim)",
        ].join(" ")}
        style={{ width: view.gutter }}
      >
        {status !== "clean" && <span className={`text-[10px] ${GUTTER_MARK[status]}`}>●</span>}
        {label}
      </div>
      {cells}
    </div>
  );
}

export const GridRow = memo(GridRowImpl);
