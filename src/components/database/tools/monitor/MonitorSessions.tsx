import { Fragment, useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { DbEndMode, DbServerSession, DbSessionState } from "@/services/database";
import {
  formatDuration, isLongRunning, sessionActions, sessionDuration, type MonitorContext, type StateLabel,
} from "@/lib/database/monitorModel";
import { StatusDot } from "@/components/shared/StatusDot";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import MobileListRow from "@/components/mobile/MobileListRow";
import BottomSheet from "@/components/mobile/sheets/BottomSheet";
import { SheetActionRow } from "@/components/mobile/sheets/SheetActionRow";
import type { StatusTone } from "@/utils/statusTone";
import { formatDateTime } from "@/utils/localeFormat";
import { CODE_BLOCK } from "../shared/ToolFrame";
import { Dim, IdTile, M, MobileRows, MonitorTable, SessionLinks, textOrDim, type MonitorColumn } from "./monitorParts";

export const stateLabel = (t: TFunction): StateLabel => (state) => t(`${M}.state.${state}`);

const STATE_TONE: Record<DbSessionState, StatusTone> = {
  active: "connected", idle: "idle", idleInTransaction: "warning", waiting: "warning", background: "idle", other: "idle",
};

export function StateBadge({ row }: { row: DbServerSession }) {
  const { t } = useTranslation();
  return (
    <span
      data-monitor-state={row.state}
      title={row.stateDetail ?? undefined}
      className="inline-flex items-center gap-1.5 max-w-full px-1.5 py-0.5 rounded bg-(--t-bg-input) text-xs whitespace-nowrap text-(--t-text-primary)"
    >
      <StatusDot tone={row.blockedBy.length ? "error" : STATE_TONE[row.state]} size="sm" />
      <span className="truncate">{t(`${M}.state.${row.state}`)}</span>
    </span>
  );
}

function OwnBadge({ own }: { own: DbServerSession["own"] }) {
  const { t } = useTranslation();
  if (!own) return null;
  return (
    <span
      data-monitor-own={own}
      title={t(own === "monitor" ? `${M}.reason.ownConnection` : `${M}.own.workspaceTip`)}
      className="shrink-0 px-1 rounded text-[0.6875rem] font-semibold text-(--t-accent) bg-[color-mix(in_srgb,var(--t-accent)_14%,transparent)]"
    >
      {t(`${M}.own.${own}`)}
    </span>
  );
}

function Running({ row }: { row: DbServerSession }) {
  const { t } = useTranslation();
  const ms = sessionDuration(row);
  if (ms === null) return <Dim />;
  const long = isLongRunning(row);
  const duration = formatDuration(ms);
  const title = row.state === "idleInTransaction" && row.transactionMs !== null
    ? t(`${M}.transactionAge`, { duration })
    : long ? t(`${M}.longRunning`) : undefined;
  return (
    <span data-monitor-long={long || undefined} title={title} className={`tabular-nums whitespace-nowrap ${long ? "font-semibold text-(--t-status-warning)" : ""}`}>
      {duration}
    </span>
  );
}

function Waiting({ row, listed, onJump }: { row: DbServerSession; listed: ReadonlySet<number>; onJump: (id: number) => void }) {
  const { t } = useTranslation();
  if (!row.wait && !row.blockedBy.length) return <Dim />;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 min-w-0">
      {row.wait && <span className="text-(--t-text-secondary)" title={row.wait}>{row.wait}</span>}
      {row.blockedBy.length > 0 && (
        <span data-monitor-blocked-by className="inline-flex items-center gap-1.5 text-(--t-status-error)">
          {t(`${M}.column.blockedBy`)}
          <SessionLinks ids={row.blockedBy} listed={listed} onJump={onJump} />
        </span>
      )}
    </span>
  );
}

const startedText = (started: string | null) => (started && /(Z|[+-]\d\d:?\d\d)$/.test(started) ? formatDateTime(started) : started);

const oneLine = (query: string) => query.replace(/\s+/g, " ").trim();

function QueryLine({ row, hidden }: { row: DbServerSession; hidden: boolean }) {
  const { t } = useTranslation();
  if (row.query) return <span data-monitor-query-line className="font-mono text-xs" title={row.query}>{oneLine(row.query)}</span>;
  return hidden ? <span className="italic text-(--t-text-dim)" title={t(`${M}.note.queryTextHidden`)}>{t(`${M}.queryHidden`)}</span> : <Dim />;
}

export function QueryBlock({ row, hidden }: { row: DbServerSession; hidden: boolean }) {
  const { t } = useTranslation();
  if (!row.query) return <p className="text-sm italic text-(--t-text-dim)">{t(hidden ? `${M}.queryHidden` : `${M}.noQuery`)}</p>;
  return <pre data-monitor-query className={`${CODE_BLOCK} mx-0! max-h-48 overflow-y-auto whitespace-pre-wrap wrap-break-word`}>{row.query}</pre>;
}

export function SessionSummary({ row }: { row: DbServerSession }) {
  const { t } = useTranslation();
  return (
    <p data-monitor-confirm-session className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-(--t-text-primary)">
      <span className="font-semibold">{t(`${M}.sessionTitle`, { id: row.id })}</span>
      <OwnBadge own={row.own} />
      {[row.user, row.database].filter(Boolean).map((part) => <span key={part} className="text-(--t-text-secondary)">· {part}</span>)}
    </p>
  );
}

interface SessionField extends MonitorColumn<DbServerSession> { detail?: boolean }

/** Desktop columns, and with the `detail` ones every field of the mobile sheet. */
function sessionFields(t: TFunction, listed: ReadonlySet<number>, onJump: (id: number) => void): SessionField[] {
  const label = (key: string) => t(`${M}.column.${key}`);
  return [
    {
      key: "id",
      label: label("id"),
      cell: (r) => <span className="inline-flex items-center gap-1.5"><span className="font-mono tabular-nums">{r.id}</span><OwnBadge own={r.own} /></span>,
    },
    { key: "user", label: label("user"), cell: (r) => textOrDim(r.user) },
    { key: "database", label: label("database"), cell: (r) => textOrDim(r.database) },
    { key: "client", label: label("client"), cell: (r) => textOrDim(r.client) },
    { key: "application", label: label("application"), detail: true, cell: (r) => textOrDim(r.application) },
    { key: "state", label: label("state"), cell: (r) => <StateBadge row={r} /> },
    { key: "stateDetail", label: label("stateDetail"), detail: true, cell: (r) => textOrDim(r.stateDetail) },
    { key: "running", label: label("running"), cell: (r) => <Running row={r} /> },
    { key: "waiting", label: label("waiting"), cell: (r) => <Waiting row={r} listed={listed} onJump={onJump} /> },
    { key: "started", label: label("started"), detail: true, cell: (r) => textOrDim(startedText(r.started)) },
  ];
}

export const END_ICON: Record<DbEndMode, string> = { cancel: "lucide:square", terminate: "lucide:unplug" };

function endChoices(t: TFunction, row: DbServerSession, ctx: MonitorContext) {
  const actions = sessionActions(row, ctx);
  return (["cancel", "terminate"] as const).map((mode) => {
    const reason = actions[mode];
    return { mode, label: t(`${M}.action.${mode}`), icon: END_ICON[mode], reason: reason && t(reason) };
  });
}

export type OnEnd = (row: DbServerSession, mode: DbEndMode) => void;

function RowActions({ row, ctx, onEnd }: { row: DbServerSession; ctx: MonitorContext; onEnd: OnEnd }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-1">
      {endChoices(t, row, ctx).map((c) => (
        <ToolbarButton
          key={c.mode}
          data-monitor-action={c.mode}
          compact
          icon={c.icon}
          iconSize={14}
          label={c.label}
          aria-label={c.label}
          title={c.reason ?? c.label}
          aria-disabled={!!c.reason || undefined}
          className="h-7! w-7! px-0! justify-center"
          onClick={(e) => {
            e.stopPropagation();
            if (!c.reason) onEnd(row, c.mode);
          }}
        />
      ))}
    </span>
  );
}

interface SessionsProps {
  rows: DbServerSession[];
  listed: ReadonlySet<number>;
  ctx: MonitorContext;
  queryHidden: boolean;
  empty: string;
  onJump: (id: number) => void;
  onEnd: OnEnd;
}

export function SessionsTable({ selected, onSelect, ...p }: SessionsProps & { selected: number | null; onSelect: (id: number) => void }) {
  const { t } = useTranslation();
  useEffect(() => {
    if (selected !== null) document.querySelector(`[data-monitor-session="${selected}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);
  const columns: MonitorColumn<DbServerSession>[] = [
    ...sessionFields(t, p.listed, p.onJump).filter((f) => !f.detail),
    { key: "query", label: t(`${M}.column.query`), className: "w-full max-w-[32rem] whitespace-nowrap", cell: (r) => <QueryLine row={r} hidden={p.queryHidden} /> },
    { key: "actions", label: t(`${M}.column.actions`), className: "whitespace-nowrap", cell: (r) => <RowActions row={r} ctx={p.ctx} onEnd={p.onEnd} /> },
  ];
  return (
    <MonitorTable
      data-monitor-sessions=""
      columns={columns}
      rows={p.rows}
      rowKey={(r) => r.id}
      empty={p.empty}
      rowProps={(r) => ({
        "data-monitor-session": r.id,
        "data-selected": r.id === selected || undefined,
        className: "hover:bg-(--t-bg-card-hover) data-selected:bg-[color-mix(in_srgb,var(--t-accent)_14%,transparent)]",
        onClick: () => onSelect(r.id),
      })}
    />
  );
}

export function SessionList({ rows, queryHidden, empty, onOpen }: Pick<SessionsProps, "rows" | "queryHidden" | "empty"> & { onOpen: (id: number) => void }) {
  const { t } = useTranslation();
  return (
    <MobileRows
      data-monitor-sessions=""
      rows={rows}
      rowKey={(r) => r.id}
      empty={empty}
      render={(r) => (
        <MobileListRow
          attr="monitor-session"
          id={String(r.id)}
          leading={<IdTile id={r.id} />}
          title={(
            <>
              <span className="truncate">{[r.user, r.database].filter(Boolean).join(" · ") || t(`${M}.sessionTitle`, { id: r.id })}</span>
              <OwnBadge own={r.own} />
            </>
          )}
          name={t(`${M}.sessionTitle`, { id: r.id })}
          subtitle={<QueryLine row={r} hidden={queryHidden} />}
          trailing={(
            <span className="shrink-0 flex flex-col items-end gap-1 max-w-[40%] min-w-0 text-sm">
              <StateBadge row={r} />
              <Running row={r} />
            </span>
          )}
          onTap={() => onOpen(r.id)}
        />
      )}
    />
  );
}

export function SessionSheet({ row, listed, ctx, queryHidden, onJump, onEnd, onClose }: Omit<SessionsProps, "rows" | "empty"> & {
  row: DbServerSession; onClose: () => void;
}) {
  const { t } = useTranslation();
  const fields: ReactNode[] = sessionFields(t, listed, onJump).map((f) => (
    <Fragment key={f.key}>
      <dt className="text-(--t-text-dim)">{f.label}</dt>
      <dd className="min-w-0 wrap-break-word text-(--t-text-primary)">{f.cell(row)}</dd>
    </Fragment>
  ));
  return (
    <BottomSheet title={t(`${M}.sessionTitle`, { id: row.id })} onClose={onClose}>
      <div data-monitor-sheet={row.id} className="flex flex-col gap-3">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 px-3 text-sm">{fields}</dl>
        <div className="px-3"><QueryBlock row={row} hidden={queryHidden} /></div>
        <div>
          {endChoices(t, row, ctx).map((c) => (
            <SheetActionRow
              key={c.mode}
              attr="monitor-sheet-action"
              it={{ icon: c.icon, label: c.label, slug: c.mode, danger: c.mode === "terminate", disabledReason: c.reason ?? undefined, onTap: () => onEnd(row, c.mode) }}
            />
          ))}
        </div>
      </div>
    </BottomSheet>
  );
}
