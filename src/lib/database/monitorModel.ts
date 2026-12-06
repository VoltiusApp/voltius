import type { DatabaseEngine } from "@/types";
import type { DbEndMode, DbServerLock, DbServerSession, DbSessionState } from "@/services/database";
import { formatNumber } from "@/utils/localeFormat";

/** Seconds between refreshes; 0 is Off. */
export const MONITOR_INTERVALS = [0, 2, 5, 10] as const;
export type MonitorInterval = (typeof MONITOR_INTERVALS)[number];
export type MonitorView = "sessions" | "locks";

export interface MonitorPrefs {
  interval: MonitorInterval;
  view: MonitorView;
  filter: string;
  hideIdle: boolean;
}

export const MONITOR_DEFAULTS: MonitorPrefs = Object.freeze<MonitorPrefs>({ interval: 5, view: "sessions", filter: "", hideIdle: false });

export function monitorPrefs(saved: Partial<MonitorPrefs> | undefined): MonitorPrefs {
  return {
    interval: MONITOR_INTERVALS.find((n) => n === saved?.interval) ?? MONITOR_DEFAULTS.interval,
    view: saved?.view === "locks" ? "locks" : "sessions",
    filter: typeof saved?.filter === "string" ? saved.filter : "",
    hideIdle: saved?.hideIdle === true,
  };
}

export const LONG_RUNNING_MS = 60_000;

/** How long the row has been at it: an idle transaction counts from its start, since that is what holds the locks. */
export const sessionDuration = (row: DbServerSession): number | null =>
  row.state === "idleInTransaction" ? row.transactionMs ?? row.runningMs : row.runningMs;

const resting = (row: DbServerSession) => row.state === "idle" || row.state === "background";

export const isLongRunning = (row: DbServerSession) => !resting(row) && (sessionDuration(row) ?? 0) >= LONG_RUNNING_MS;

export type StateLabel = (state: DbSessionState) => string;

const searchable = (row: DbServerSession, stateLabel?: StateLabel) =>
  [String(row.id), row.user, row.database, row.client, row.application, row.state, stateLabel?.(row.state), row.stateDetail, row.query]
    .filter((part): part is string => !!part)
    .join("\n")
    .toLowerCase();

const needleOf = (filter: string) => filter.trim().toLowerCase();

export function filterSessions(
  rows: readonly DbServerSession[], { filter, hideIdle }: Pick<MonitorPrefs, "filter" | "hideIdle">, stateLabel?: StateLabel,
): DbServerSession[] {
  const needle = needleOf(filter);
  return rows.filter((row) => !(hideIdle && row.state === "idle") && (!needle || searchable(row, stateLabel).includes(needle)));
}

export function filterLocks(locks: readonly DbServerLock[], filter: string): DbServerLock[] {
  const needle = needleOf(filter);
  if (!needle) return [...locks];
  return locks.filter((lock) => [String(lock.session), lock.object, lock.mode].join("\n").toLowerCase().includes(needle));
}

export function sortSessions(rows: readonly DbServerSession[]): DbServerSession[] {
  const duration = (row: DbServerSession) => sessionDuration(row) ?? -1;
  return [...rows].sort((a, b) => Number(resting(a)) - Number(resting(b)) || duration(b) - duration(a) || a.id - b.id);
}

export interface MonitorSummary {
  total: number;
  active: number;
  /** Idle in a transaction included. */
  idle: number;
  waiting: number;
  blocked: number;
}

export function summarize(rows: readonly DbServerSession[]): MonitorSummary {
  const count = (holds: (row: DbServerSession) => boolean) => rows.filter(holds).length;
  return {
    total: rows.length,
    active: count((r) => r.state === "active"),
    idle: count((r) => r.state === "idle" || r.state === "idleInTransaction"),
    waiting: count((r) => r.state === "waiting"),
    blocked: count((r) => r.blockedBy.length > 0),
  };
}

const unit = (n: number, name: string) => formatNumber(n, { style: "unit", unit: name, unitDisplay: "narrow" });

export function formatDuration(ms: number | null): string {
  if (ms === null) return "";
  const whole = Math.max(0, Math.floor(ms));
  if (whole < 1000) return unit(whole, "millisecond");
  const s = Math.floor(whole / 1000);
  if (s < 60) return unit(s, "second");
  const pair = (big: number, bigUnit: string, small: number, smallUnit: string) => `${unit(big, bigUnit)} ${unit(small, smallUnit)}`;
  const m = Math.floor(s / 60);
  if (m < 60) return pair(m, "minute", s % 60, "second");
  const h = Math.floor(m / 60);
  if (h < 24) return pair(h, "hour", m % 60, "minute");
  return pair(Math.floor(h / 24), "day", h % 24, "hour");
}

export interface MonitorContext { engine: DatabaseEngine; readOnly: boolean; connected: boolean }

const NOT_RUNNING = new Set<DbSessionState>(["idle", "idleInTransaction"]);

export function endBlocked(row: DbServerSession, mode: DbEndMode, { engine, readOnly, connected }: MonitorContext): string | null {
  if (row.own === "monitor") return "database.tools.monitor.reason.ownConnection";
  if (!connected) return "database.tools.reason.disconnected";
  if (readOnly) return "database.tools.reason.readOnly";
  if (mode === "cancel" && engine === "mssql") return "database.tools.monitor.reason.wholeSessionOnly";
  if (row.state === "background") return "database.tools.monitor.reason.serverThread";
  if (mode === "cancel" && NOT_RUNNING.has(row.state)) return "database.tools.monitor.reason.notRunning";
  return null;
}

export interface SessionActions {
  cancel: string | null;
  terminate: string | null;
  workspace: boolean;
}

/** `ended`: the row is the last one seen of a session the list no longer holds. */
export const sessionActions = (row: DbServerSession, ctx: MonitorContext, ended = false): SessionActions => {
  const reason = (mode: DbEndMode) => (ended ? "database.tools.monitor.outcome.alreadyEnded" : endBlocked(row, mode, ctx));
  return { cancel: reason("cancel"), terminate: reason("terminate"), workspace: row.own === "workspace" };
};
