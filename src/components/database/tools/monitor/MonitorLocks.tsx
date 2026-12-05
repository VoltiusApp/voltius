import { useTranslation } from "react-i18next";
import type { DbServerLock } from "@/services/database";
import { StatusDot } from "@/components/shared/StatusDot";
import MobileListRow from "@/components/mobile/MobileListRow";
import type { StatusTone } from "@/utils/statusTone";
import { Dim, IdTile, M, MobileRows, MonitorTable, SessionLinks, textOrDim, type MonitorColumn } from "./monitorParts";

interface LocksProps {
  locks: DbServerLock[];
  listed: ReadonlySet<number>;
  empty: string;
  onJump: (id: number) => void;
}

const lockKey = (lock: DbServerLock, i: number) => `${lock.session}:${lock.object}:${lock.mode}:${i}`;

const lockStatus = (lock: DbServerLock) => (lock.granted ? "granted" : "waiting");
const lockTone = (lock: DbServerLock): StatusTone => (lock.granted ? "connected" : "warning");

function LockStatus({ lock }: { lock: DbServerLock }) {
  const { t } = useTranslation();
  return (
    <span data-monitor-lock-status={lockStatus(lock)} className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <StatusDot tone={lockTone(lock)} size="sm" />
      {t(`${M}.lock.${lockStatus(lock)}`)}
    </span>
  );
}

interface KeyedLock { lock: DbServerLock; key: string }

const keyed = (locks: DbServerLock[]): KeyedLock[] => locks.map((lock, i) => ({ lock, key: lockKey(lock, i) }));

export function LocksTable({ locks, listed, empty, onJump }: LocksProps) {
  const { t } = useTranslation();
  const label = (key: string) => t(`${M}.column.${key}`);
  const columns: MonitorColumn<KeyedLock>[] = [
    { key: "session", label: label("session"), cell: ({ lock }) => <SessionLinks ids={[lock.session]} listed={listed} onJump={onJump} /> },
    { key: "object", label: label("object"), className: "max-w-96 whitespace-nowrap", cell: ({ lock }) => textOrDim(lock.object) },
    { key: "mode", label: label("mode"), cell: ({ lock }) => textOrDim(lock.mode) },
    { key: "status", label: label("status"), cell: ({ lock }) => <LockStatus lock={lock} /> },
    {
      key: "blockedBy",
      label: label("blockedBy"),
      className: "w-full whitespace-nowrap",
      cell: ({ lock }) => (lock.blockedBy.length ? <SessionLinks ids={lock.blockedBy} listed={listed} onJump={onJump} /> : <Dim />),
    },
  ];
  return (
    <MonitorTable
      data-monitor-locks=""
      columns={columns}
      rows={keyed(locks)}
      rowKey={(r) => r.key}
      rowProps={({ lock }) => ({ "data-monitor-lock": lock.session })}
      empty={empty}
    />
  );
}

export function LockList({ locks, listed, empty, onJump }: LocksProps) {
  const { t } = useTranslation();
  return (
    <MobileRows
      data-monitor-locks=""
      rows={keyed(locks)}
      rowKey={(r) => r.key}
      empty={empty}
      render={({ lock, key }) => (
        <MobileListRow
          attr="monitor-lock"
          id={key}
          leading={<IdTile id={lock.session} />}
          title={lock.object || lock.mode}
          subtitle={[
            lock.mode,
            t(`${M}.lock.${lockStatus(lock)}`),
            lock.blockedBy.length > 0 && t(`${M}.blockedByList`, { ids: lock.blockedBy.join(", ") }),
          ].filter(Boolean).join(" · ")}
          trailing={<StatusDot tone={lockTone(lock)} />}
          disabled={!listed.has(lock.session)}
          disabledReason={t(`${M}.sessionNotListed`)}
          onTap={() => onJump(lock.session)}
        />
      )}
    />
  );
}
