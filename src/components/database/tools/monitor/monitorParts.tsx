import { Fragment, type HTMLAttributes, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CARD_PANE } from "@/components/shared/paneFrame";
import { StatusDot } from "@/components/shared/StatusDot";
import type { StatusTone } from "@/utils/statusTone";
import { EmptyNote } from "../../shared/ResultStates";
import type { DataAttributes } from "../shared/ToolFrame";

export const M = "database.tools.monitor";

export const Dim = () => <span className="text-(--t-text-dim)">—</span>;

export const textOrDim = (value: string | null) => (value ? <span title={value}>{value}</span> : <Dim />);

export const StatusBadge = ({ tone, label, title, ...data }: { tone: StatusTone; label: string; title?: string } & DataAttributes) => (
  <span
    {...data}
    title={title}
    className="inline-flex items-center gap-1.5 max-w-full px-1.5 py-0.5 rounded bg-(--t-bg-input) text-xs whitespace-nowrap text-(--t-text-primary)"
  >
    <StatusDot tone={tone} size="sm" />
    <span className="truncate">{label}</span>
  </span>
);

export const IdTile = ({ id }: { id: number }) => (
  <span className="shrink-0 flex items-center justify-center min-w-10 h-10 px-1.5 rounded-lg bg-(--t-bg-input) font-mono text-xs tabular-nums text-(--t-text-secondary)">
    {id}
  </span>
);

/** Ids of sessions the list doesn't hold are plain text: there is nothing to go to. */
export function SessionLinks({ ids, listed, onJump }: { ids: number[]; listed: ReadonlySet<number>; onJump: (id: number) => void }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5">
      {ids.map((id) => (listed.has(id) ? (
        <button
          key={id}
          type="button"
          data-monitor-jump={id}
          className="font-mono tabular-nums text-(--t-accent) underline underline-offset-2"
          onClick={(e) => {
            e.stopPropagation();
            onJump(id);
          }}
        >
          {id}
        </button>
      ) : (
        <span key={id} className="font-mono tabular-nums" title={t(`${M}.sessionNotListed`)}>{id}</span>
      )))}
    </span>
  );
}

export interface MonitorColumn<T> {
  key: string;
  label: string;
  cell: (row: T) => ReactNode;
  /** A fixed width class; the one column without it takes the rest. */
  width?: string;
  /** Wraps onto more lines instead of truncating. */
  wrap?: boolean;
  /** For a column of icon buttons: the header names it to screen readers only. */
  hideLabel?: boolean;
}

const CELL = "px-3 py-1.5 border-b border-b-(--t-border) text-left align-middle";

export function MonitorTable<T>({ columns, minWidth, rows, rowKey, rowProps, empty, ...data }: {
  columns: MonitorColumn<T>[];
  minWidth: string;
  rows: T[];
  rowKey: (row: T) => string | number;
  rowProps?: (row: T) => HTMLAttributes<HTMLTableRowElement> & DataAttributes;
  empty: string;
} & DataAttributes) {
  if (!rows.length) return <EmptyNote>{empty}</EmptyNote>;
  return (
    <div {...data} className="flex-1 min-h-0 overflow-auto">
      <table className={`w-full ${minWidth} table-fixed border-collapse text-sm text-(--t-text-primary)`}>
        <thead className="sticky top-0 z-10 bg-(--t-bg-card)">
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={`${CELL} ${c.width ?? ""} text-xs font-semibold truncate text-(--t-text-secondary)`}>
                {c.hideLabel ? <span className="sr-only">{c.label}</span> : c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)} {...rowProps?.(row)}>
              {columns.map((c) => (
                <td key={c.key} className={`${CELL} ${c.wrap ? "" : "whitespace-nowrap"}`}>
                  <div className={c.wrap ? "min-w-0" : "truncate"}>{c.cell(row)}</div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface RowsProps<T> { rows: T[]; rowKey: (row: T) => string | number; render: (row: T) => ReactNode }

export function RowCard<T>({ rows, rowKey, render, className = `mx-4 ${CARD_PANE}` }: RowsProps<T> & { className?: string }) {
  return (
    <div className={className}>
      {rows.map((row, i) => (
        <Fragment key={rowKey(row)}>
          {i > 0 && <div className="h-px mx-4 bg-(--t-border)" />}
          {render(row)}
        </Fragment>
      ))}
    </div>
  );
}

export const MOBILE_SCROLL = "flex-1 min-h-0 overflow-y-auto overflow-x-hidden pb-4";

export function MobileRows<T>({ rows, rowKey, render, empty, ...data }: RowsProps<T> & { empty: string } & DataAttributes) {
  if (!rows.length) return <EmptyNote>{empty}</EmptyNote>;
  return (
    <div {...data} className={MOBILE_SCROLL} style={{ overscrollBehavior: "contain" }}>
      <RowCard rows={rows} rowKey={rowKey} render={render} />
    </div>
  );
}
