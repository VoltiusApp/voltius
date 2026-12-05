import { useTranslation } from "react-i18next";
import type { DbServerLock } from "@/services/database";
import { StatusDot } from "@/components/shared/StatusDot";
import MobileListRow from "@/components/mobile/MobileListRow";
import type { StatusTone } from "@/utils/statusTone";
import { Dim, IdTile, M, MobileRows, MonitorTable, SessionLinks, StatusBadge, textOrDim, type MonitorColumn } from "./monitorParts";

interface LocksProps {
  locks: DbServerLock[];
  listed: ReadonlySet<number>;
  empty: string;
  onJump: (id: number) => void;
}

const lockKey = (lock: DbServerLock, i: number) => `${lock.session}:${lock.object}:${lock.mode}:${i}`;

const lockStatus = (lock: DbServerLock) => (lock.granted ? "granted" : "waiting");
const lockTone = (lock: DbServerLock): StatusTone => (lock.granted ? "connected" : "warning");

interface KeyedLock { lock: DbServerLock; key: string }

const keyed = (locks: DbServerLock[]): KeyedLock[] => locks.map((lock, i) => ({ lock, key: lockKey(lock, i) }));

export function LocksTable({ locks, listed, empty, onJump }: LocksProps) {
  const { t } = useTranslation();
  const label = (key: string) => t(`${M}.column.${key}`);
  const columns: MonitorColumn<KeyedLock>[] = [
    { key: "session", label: label("session"), width: "w-24", cell: ({ lock }) => <SessionLinks ids={[lock.session]} listed={listed} onJump={onJump} /> },
    { key: "object", label: label("object"), cell: ({ lock }) => textOrDim(lock.object) },
    { key: "mode", label: label("mode"), width: "w-48", cell: ({ lock }) => textOrDim(lock.mode) },
    {
      key: "status",
      label: label("status"),
      width: "w-32",
      cell: ({ lock }) => <StatusBadge data-monitor-lock-status={lockStatus(lock)} tone={lockTone(lock)} label={t(`${M}.lock.${lockStatus(lock)}`)} />,
    },
    {
      key: "blockedBy",
      label: label("blockedBy"),
      width: "w-48",
      cell: ({ lock }) => (lock.blockedBy.length ? <SessionLinks ids={lock.blockedBy} listed={listed} onJump={onJump} /> : <Dim />),
    },
  ];
  return (
    <MonitorTable
      data-monitor-locks=""
      columns={columns}
      minWidth="min-w-[48rem]"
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
