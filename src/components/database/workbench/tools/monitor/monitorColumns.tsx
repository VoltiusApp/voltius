// Column definitions of the server monitor tables.
import type { TFunction } from "i18next";
import type { LockInfo, ProcessInfo } from "@/lib/database/types";
import { Badge } from "../controls";
import { ToolButton } from "../../results/ToolButton";
import type { ToolColumn } from "../ToolTable";
import { formatDuration, isIdle, lockSortValue, LONG_RUNNING_SECONDS, processSortValue } from "./monitorModel";

export type KillMode = "cancel" | "terminate";

const text = (value: string) => value || <span className="text-(--t-text-muted)">—</span>;

/**
 * `canCancel` is false where the engine cannot stop only the statement
 * (SQL Server's KILL always ends the session), so the button is hidden.
 */
export function processColumns(
  t: TFunction,
  onKill: (process: ProcessInfo, mode: KillMode) => void,
  canKill: boolean,
  canCancel: boolean,
): ToolColumn<ProcessInfo>[] {
  const sortBy = (key: string) => (p: ProcessInfo) => processSortValue(p, key);
  return [
    {
      key: "id", label: t("database.tools.monitor.columns.id"), width: "7rem", sortValue: sortBy("id"),
      render: (p) => (
        <span className="inline-flex items-center gap-1.5">
          <span className="font-mono text-xs">{p.id}</span>
          {p.isCurrentSession && <Badge tone="accent">{t("database.tools.monitor.thisSession")}</Badge>}
        </span>
      ),
    },
    { key: "user", label: t("database.tools.monitor.columns.user"), width: "8rem", sortValue: sortBy("user"), render: (p) => text(p.user), title: (p) => p.user },
    { key: "database", label: t("database.tools.monitor.columns.database"), width: "8rem", sortValue: sortBy("database"), render: (p) => text(p.database), title: (p) => p.database },
    { key: "client", label: t("database.tools.monitor.columns.client"), width: "9rem", sortValue: sortBy("client"), render: (p) => text(p.client), title: (p) => p.client },
    {
      key: "state", label: t("database.tools.monitor.columns.state"), width: "7rem", sortValue: sortBy("state"),
      render: (p) => (p.state ? <Badge tone={isIdle(p) ? "neutral" : "ok"}>{p.state}</Badge> : text("")),
      title: (p) => p.state,
    },
    {
      key: "duration", label: t("database.tools.monitor.columns.duration"), width: "6rem", align: "right", sortValue: sortBy("duration"),
      render: (p) => (
        <span className={(p.durationSeconds ?? 0) >= LONG_RUNNING_SECONDS ? "text-(--t-status-warning) font-medium" : ""}>
          {formatDuration(p.durationSeconds)}
        </span>
      ),
    },
    {
      key: "waiting", label: t("database.tools.monitor.columns.waiting"), width: "8rem", sortValue: sortBy("waiting"),
      render: (p) => (p.waiting ? <span className="text-(--t-status-warning)">{p.waiting}</span> : text("")),
      title: (p) => p.waiting,
    },
    {
      key: "query", label: t("database.tools.monitor.columns.query"), sortValue: sortBy("query"),
      render: (p) => <span className="font-mono text-xs text-(--t-text-secondary)">{p.query.replace(/\s+/g, " ")}</span>,
      title: (p) => p.query,
    },
    {
      key: "actions", label: t("database.tools.monitor.columns.actions"), width: "4.5rem",
      render: (p) => (
        <span className="inline-flex items-center -my-1">
          {canCancel && (
            <ToolButton
              icon="lucide:circle-stop"
              label={p.isCurrentSession ? t("database.tools.monitor.ownSession") : t("database.tools.monitor.cancelQuery")}
              onClick={() => onKill(p, "cancel")}
              disabled={!canKill || p.isCurrentSession}
              iconSize={14}
            />
          )}
          <ToolButton
            icon="lucide:power"
            tone="danger"
            label={p.isCurrentSession ? t("database.tools.monitor.ownSession") : t("database.tools.monitor.terminate")}
            onClick={() => onKill(p, "terminate")}
            disabled={!canKill || p.isCurrentSession}
            iconSize={14}
          />
        </span>
      ),
    },
  ];
}

export function lockColumns(t: TFunction, onShowProcess: (id: string) => void): ToolColumn<LockInfo>[] {
  const sortBy = (key: string) => (l: LockInfo) => lockSortValue(l, key);
  return [
    {
      key: "process", label: t("database.tools.monitor.columns.process"), width: "8rem", sortValue: sortBy("process"),
      render: (l) => (
        <button
          type="button"
          className="font-mono text-xs text-(--t-accent) hover:underline"
          onClick={() => onShowProcess(l.processId)}
          title={t("database.tools.monitor.showSession")}
        >
          {l.processId}
        </button>
      ),
    },
    { key: "object", label: t("database.tools.monitor.columns.object"), sortValue: sortBy("object"), render: (l) => text(l.objectName), title: (l) => l.objectName },
    { key: "mode", label: t("database.tools.monitor.columns.mode"), width: "12rem", sortValue: sortBy("mode"), render: (l) => <span className="font-mono text-xs">{l.mode}</span> },
    {
      key: "granted", label: t("database.tools.monitor.columns.granted"), width: "7rem", sortValue: sortBy("granted"),
      render: (l) => l.granted
        ? <Badge tone="ok">{t("database.tools.monitor.granted")}</Badge>
        : <Badge tone="warning">{t("database.tools.monitor.waitingLock")}</Badge>,
    },
  ];
}
