// Pure helpers behind the server monitor: filtering, sort keys, duration
// formatting and the activity summary.
import type { LockInfo, ProcessInfo, Statement } from "@/lib/database/types";
import { matchesFilter, type SortValue } from "../tableSort";

/** Auto-refresh choices in seconds; 0 turns polling off. */
export const REFRESH_INTERVALS = [0, 2, 5, 10] as const;
export type RefreshInterval = (typeof REFRESH_INTERVALS)[number];
export const DEFAULT_REFRESH: RefreshInterval = 5;

/** Statements running longer than this are flagged. */
export const LONG_RUNNING_SECONDS = 60;

export function filterProcesses(processes: readonly ProcessInfo[], filter: string): ProcessInfo[] {
  return processes.filter((p) =>
    matchesFilter([p.id, p.user, p.database, p.client, p.state, p.query, p.waiting], filter),
  );
}

export function processSortValue(process: ProcessInfo, key: string): SortValue {
  switch (key) {
    case "id": {
      const numeric = Number(process.id);
      return Number.isFinite(numeric) ? numeric : process.id;
    }
    case "duration":
      return process.durationSeconds;
    case "user":
    case "database":
    case "client":
    case "state":
    case "query":
    case "waiting":
      return process[key] || null;
    default:
      return null;
  }
}

export function lockSortValue(lock: LockInfo, key: string): SortValue {
  switch (key) {
    case "process": {
      const numeric = Number(lock.processId);
      return Number.isFinite(numeric) ? numeric : lock.processId;
    }
    case "object":
      return lock.objectName || null;
    case "mode":
      return lock.mode;
    case "granted":
      return lock.granted ? 1 : 0;
    default:
      return null;
  }
}

/** "0.4 s", "42 s", "3 m 05 s", "2 h 10 m"; empty when unknown. */
export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < 10) return `${(Math.round(seconds * 10) / 10).toFixed(1)} s`;
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours > 0) return `${hours} h ${String(minutes).padStart(2, "0")} m`;
  return `${minutes} m ${String(total % 60).padStart(2, "0")} s`;
}

const IDLE = /\b(idle|sleep|sleeping|dormant|background)\b/i;

export function isIdle(process: ProcessInfo): boolean {
  return !process.state || IDLE.test(process.state);
}

export interface ProcessSummary {
  total: number;
  active: number;
  idle: number;
  waiting: number;
  blockedLocks: number;
}

export function summarize(processes: readonly ProcessInfo[], locks: readonly LockInfo[]): ProcessSummary {
  const idle = processes.filter(isIdle).length;
  return {
    total: processes.length,
    active: processes.length - idle,
    idle,
    waiting: processes.filter((p) => p.waiting.trim() !== "").length,
    blockedLocks: locks.filter((l) => !l.granted).length,
  };
}

/** Statement text with its `?` parameters shown inline, for the confirmation preview only. */
export function statementPreview(statement: Statement): string {
  let index = 0;
  return statement.sql.replace(/\?/g, () => {
    const value = statement.parameters[index++];
    return value === undefined ? "?" : typeof value === "string" ? "'" + value.replaceAll("'", "''") + "'" : String(value);
  });
}
