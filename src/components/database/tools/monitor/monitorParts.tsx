import { Fragment, type HTMLAttributes, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CARD_PANE } from "@/components/shared/paneFrame";
import { EmptyNote } from "../../shared/ResultStates";

export const M = "database.tools.monitor";

type DataAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

export const Dim = () => <span className="text-(--t-text-dim)">—</span>;

export const textOrDim = (value: string | null) => (value ? <span title={value}>{value}</span> : <Dim />);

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
  className?: string;
}

const CELL = "px-3 py-1.5 border-b border-b-(--t-border) text-left align-middle";

export function MonitorTable<T>({ columns, rows, rowKey, rowProps, empty, ...data }: {
  columns: MonitorColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string | number;
  rowProps?: (row: T) => HTMLAttributes<HTMLTableRowElement> & DataAttributes;
  empty: string;
} & DataAttributes) {
  if (!rows.length) return <EmptyNote>{empty}</EmptyNote>;
  return (
    <div {...data} className="flex-1 min-h-0 overflow-auto">
      <table className="min-w-full border-collapse text-sm text-(--t-text-primary)">
        <thead className="sticky top-0 z-10 bg-(--t-bg-card)">
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={`${CELL} text-xs font-semibold whitespace-nowrap text-(--t-text-secondary)`}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)} {...rowProps?.(row)}>
              {columns.map((c) => (
                <td key={c.key} className={`${CELL} ${c.className ?? "max-w-48 whitespace-nowrap"}`}>
                  <div className="min-w-0 truncate">{c.cell(row)}</div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function MobileRows<T>({ rows, rowKey, render, empty, ...data }: {
  rows: T[]; rowKey: (row: T) => string | number; render: (row: T) => ReactNode; empty: string;
} & DataAttributes) {
  if (!rows.length) return <EmptyNote>{empty}</EmptyNote>;
  return (
    <div {...data} className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden pb-4" style={{ overscrollBehavior: "contain" }}>
      <div className={`mx-4 ${CARD_PANE}`}>
        {rows.map((row, i) => (
          <Fragment key={rowKey(row)}>
            {i > 0 && <div className="h-px mx-4 bg-(--t-border)" />}
            {render(row)}
          </Fragment>
        ))}
      </div>
    </div>
  );
}
