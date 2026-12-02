// Server monitor: live sessions and locks with auto refresh, filter, sort and
// cancel/terminate (confirmed). The monitor's own session is highlighted and
// cannot be killed from here.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { EmptyState } from "@/components/shared/EmptyState";
import { Pills } from "@/components/shared/Pills";
import { ToolbarDropdown } from "@/components/shared/ToolbarDropdown";
import { query } from "@/lib/database/client";
import { killProcessStatement, listLocks, listProcesses } from "@/lib/database/metadata";
import type { DatabaseEngine, LockInfo, ProcessInfo } from "@/lib/database/types";
import { ConfirmSqlModal } from "../../ConfirmSqlModal";
import { beforeExecute, track } from "../../sessionActions";
import { Badge, TextInput } from "../controls";
import { ToolButton, tooltipWithShortcut } from "../../results/ToolButton";
import { handleKeys, modKey } from "../keys";
import { ToolFrame } from "../ToolFrame";
import { ToolTable } from "../ToolTable";
import type { SortState } from "../tableSort";
import { errorMessage, notify, trackedRead } from "../toolActions";
import type { ToolProps } from "../toolParams";
import { lockColumns, processColumns, type KillMode } from "./monitorColumns";
import {
  DEFAULT_REFRESH,
  filterProcesses,
  REFRESH_INTERVALS,
  statementPreview,
  summarize,
  type RefreshInterval,
} from "./monitorModel";

interface Snapshot {
  processes: ProcessInfo[];
  locks: LockInfo[];
  locksError: string | null;
  at: number;
}

type View = "processes" | "locks";

export function ServerMonitor({ session, active }: ToolProps) {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [interval, setIntervalSeconds] = useState<RefreshInterval>(DEFAULT_REFRESH);
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<SortState | null>({ key: "duration", descending: true });
  const [lockSort, setLockSort] = useState<SortState | null>({ key: "granted", descending: false });
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<View>("processes");
  const [confirm, setConfirm] = useState<{ process: ProcessInfo; mode: KillMode } | null>(null);
  const [killing, setKilling] = useState(false);
  const [killError, setKillError] = useState<string | null>(null);
  /** Time of the last finished load (success or failure); null before the first. */
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const supported = session.engine !== "sqlite";
  // The session object changes with every status update; polling only cares about these.
  const { id, engine, database } = session;
  const target = useMemo(() => ({ id, engine, database }), [id, engine, database]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await trackedRead(target, t("database.tools.monitor.title"), async (ctx) => {
        const processes = await listProcesses(ctx);
        let locks: LockInfo[] = [];
        let locksError: string | null = null;
        try {
          locks = await listLocks(ctx);
        } catch (e) {
          locksError = errorMessage(e);
        }
        return { processes, locks, locksError, at: Date.now() };
      });
      setSnapshot(next);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
      setLoadedAt(Date.now());
    }
  }, [target, t]);

  // First load, then one timer per finished load so refreshes never pile up
  // in the session queue (a failing server is retried at the same pace).
  // Hidden tabs do not poll.
  useEffect(() => {
    if (!supported || !active || loading) return;
    if (loadedAt === null) {
      void load();
      return;
    }
    if (interval === 0) return;
    const timer = window.setTimeout(() => void load(), interval * 1000);
    return () => window.clearTimeout(timer);
  }, [supported, active, loading, loadedAt, interval, load]);

  const processes = useMemo(
    () => filterProcesses(snapshot?.processes ?? [], filter),
    [snapshot, filter],
  );
  const summary = useMemo(
    () => summarize(snapshot?.processes ?? [], snapshot?.locks ?? []),
    [snapshot],
  );
  const selectedProcess = snapshot?.processes.find((p) => p.id === selected) ?? null;

  const requestKill = (process: ProcessInfo, mode: KillMode) => {
    if (process.isCurrentSession || !session.writable) return;
    setConfirm({ process, mode });
  };

  const kill = async () => {
    if (!confirm) return;
    const { process, mode } = confirm;
    setKilling(true);
    setKillError(null);
    try {
      await track(session, t(`database.tools.monitor.${mode === "cancel" ? "cancelQuery" : "terminate"}`), async () => {
        const statement = killProcessStatement(session.engine, process.id, mode);
        await beforeExecute(session.id, statement.sql);
        await query(session.id, statement);
      });
      void notify(t(`database.tools.monitor.${mode === "cancel" ? "cancelled" : "terminated"}`, { id: process.id }));
      setConfirm(null);
      void load();
    } catch (e) {
      // Stays in the dialog, next to the statement that failed.
      setKillError(errorMessage(e));
    } finally {
      setKilling(false);
    }
  };

  const showProcess = (id: string) => {
    setFilter("");
    setSelected(id);
    setView("processes");
  };

  const canCancel = session.engine !== "sqlserver";
  // pg_terminate_backend is a SELECT, so the read-only guard would let it through.
  const canKill = !killing && session.writable;
  const columns = processColumns(t, requestKill, canKill, canCancel);
  const locksColumns = lockColumns(t, showProcess);

  if (!supported)
    return (
      <EmptyState
        icon="lucide:activity"
        title={t("database.tools.monitor.notAvailableTitle")}
        body={t("database.tools.monitor.notAvailableBody")}
      />
    );

  const intervalOptions = REFRESH_INTERVALS.map((s) => ({
    value: String(s),
    label: s === 0 ? t("database.tools.monitor.intervalOff") : t("database.tools.monitor.intervalSeconds", { seconds: s }),
  }));

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) =>
    handleKeys(e, [
      { spec: { key: "F5" }, run: () => void load() },
      { spec: { key: "r", mod: true }, run: () => void load() },
      { spec: { key: "f", mod: true }, run: () => filterRef.current?.focus() },
      { spec: { key: "Delete" }, plain: true, when: !!selectedProcess, run: () => selectedProcess && requestKill(selectedProcess, "terminate") },
      { spec: { key: ".", mod: true }, when: !!selectedProcess && session.engine !== "sqlserver", run: () => selectedProcess && requestKill(selectedProcess, "cancel") },
    ]);

  return (
    <ToolFrame
      icon="lucide:activity"
      title={t("database.tools.monitor.title")}
      subtitle={session.serverVersion}
      error={error}
      onDismissError={() => setError(null)}
      onKeyDown={onKeyDown}
      scroll={false}
      actions={
        <>
          {snapshot && (
            <span className="text-xs text-(--t-text-dim) tabular-nums mr-1">
              {t("database.tools.monitor.updated", { time: new Date(snapshot.at).toLocaleTimeString() })}
            </span>
          )}
          <ToolbarDropdown
            icon="lucide:timer"
            label={intervalOptions.find((o) => o.value === String(interval))?.label}
            options={intervalOptions}
            value={String(interval)}
            onChange={(v) => setIntervalSeconds(Number(v) as RefreshInterval)}
          />
          <ToolButton
            icon={loading ? "lucide:loader-circle" : "lucide:refresh-cw"}
            label={t("database.shared.refresh")}
            shortcut="F5"
            onClick={() => void load()}
            disabled={loading}
          />
        </>
      }
      toolbar={
        <>
          <Pills<View>
            value={view}
            onChange={setView}
            options={[
              { value: "processes", label: t("database.tools.monitor.processes", { n: summary.total }) },
              { value: "locks", label: t("database.tools.monitor.locks", { n: snapshot?.locks.length ?? 0 }) },
            ]}
          />
          {view === "processes" && (
            <TextInput
              ref={filterRef}
              icon="lucide:search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t("database.tools.monitor.filter")}
              aria-label={t("database.tools.monitor.filter")}
              title={tooltipWithShortcut(t("database.tools.monitor.filter"), modKey("F"))}
              className="w-64"
            />
          )}
          <div className="flex-1" />
          <Badge tone="ok">{t("database.tools.monitor.active", { n: summary.active })}</Badge>
          <Badge>{t("database.tools.monitor.idle", { n: summary.idle })}</Badge>
          {summary.waiting > 0 && <Badge tone="warning">{t("database.tools.monitor.waiting", { n: summary.waiting })}</Badge>}
          {summary.blockedLocks > 0 && <Badge tone="error">{t("database.tools.monitor.blocked", { n: summary.blockedLocks })}</Badge>}
        </>
      }
    >
      {view === "processes" ? (
        <ToolTable
          ariaLabel={t("database.tools.monitor.processesLabel")}
          columns={columns}
          rows={processes}
          rowKey={(p) => p.id}
          sort={sort}
          onSortChange={setSort}
          selectedKey={selected}
          onSelect={(p) => setSelected(p.id)}
          rowTone={(p) => (p.isCurrentSession ? "current" : undefined)}
          emptyText={snapshot ? t("database.tools.monitor.empty") : t("database.shared.loading")}
        />
      ) : (
        <div className="flex-1 min-h-0 flex flex-col">
          {snapshot?.locksError && (
            <p className="px-3 py-2 text-xs text-(--t-status-warning)">
              {t("database.tools.monitor.locksUnavailable", { error: snapshot.locksError })}
            </p>
          )}
          <ToolTable
            ariaLabel={t("database.tools.monitor.locksLabel")}
            columns={locksColumns}
            rows={snapshot?.locks ?? []}
            rowKey={(l) => `${l.processId}\u0000${l.objectName}\u0000${l.mode}\u0000${l.granted}`}
            sort={lockSort}
            onSortChange={setLockSort}
            rowTone={(l) => (l.granted ? undefined : "changed")}
            onActivate={(l) => showProcess(l.processId)}
            emptyText={t("database.tools.monitor.noLocks")}
          />
        </div>
      )}
      {confirm && (
        <KillConfirm
          engine={session.engine}
          process={confirm.process}
          mode={confirm.mode}
          busy={killing}
          error={killError}
          onConfirm={() => void kill()}
          onCancel={() => {
            setConfirm(null);
            setKillError(null);
          }}
        />
      )}
    </ToolFrame>
  );
}

function KillConfirm({
  engine, process, mode, busy, error, onConfirm, onCancel,
}: {
  engine: DatabaseEngine;
  process: ProcessInfo;
  mode: KillMode;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const prefix = mode === "cancel" ? "confirmCancel" : "confirmTerminate";
  const statements = useMemo(() => {
    try {
      return [statementPreview(killProcessStatement(engine, process.id, mode))];
    } catch {
      return [];
    }
  }, [engine, process.id, mode]);
  return (
    <ConfirmSqlModal
      tone={mode === "cancel" ? "warning" : "danger"}
      title={t(`database.tools.monitor.${prefix}Title`, { id: process.id })}
      message={t(`database.tools.monitor.${prefix}Message`, { id: process.id, user: process.user || "—" })}
      statements={statements}
      confirmLabel={t(`database.tools.monitor.${mode === "cancel" ? "cancelQuery" : "terminate"}`)}
      busy={busy}
      error={error}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      {process.query && (
        <pre className="m-0 max-h-32 overflow-auto rounded-md border border-(--t-border) bg-(--t-bg-base) p-2 font-mono text-xs whitespace-pre-wrap text-(--t-text-secondary)">
          {process.query}
        </pre>
      )}
    </ConfirmSqlModal>
  );
}
