import type { PingTarget } from "./pingTargets";

export const TICK_MS = 1_000;
export const STARTUP_SPREAD_MS = 5_000;
/// One failed dial (lost SYN, network still waking from sleep) is not proof a
/// host is down; retries stay under `ufw limit`'s 6 connections per 30s.
export const DOWN_CONFIRM_MS = 15_000;
export const DOWN_RETRY_MS = 7_500;

/// FNV-1a over the target key: stable across ticks and app restarts, so a
/// large host list does not fire on a single tick.
export function jitterFor(key: string, spanMs: number): number {
  if (spanMs <= 0) return 0;
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % spanMs;
}

export function intervalFor(target: PingTarget, sessionMs: number, idleMs: number): number {
  return target.sessionId ? sessionMs : idleMs;
}

export function selectDue(
  targets: PingTarget[],
  dueAt: Record<string, number>,
  now: number,
  sessionMs: number,
  idleMs: number,
): { due: PingTarget[]; dueAt: Record<string, number> } {
  const next: Record<string, number> = {};
  const due: PingTarget[] = [];

  for (const target of targets) {
    const scheduled = dueAt[target.key];

    if (scheduled === undefined) {
      if (target.sessionId) {
        due.push(target);
        const interval = intervalFor(target, sessionMs, idleMs);
        next[target.key] = now + interval + jitterFor(target.key, Math.floor(interval / 4));
      } else {
        next[target.key] = now + jitterFor(target.key, STARTUP_SPREAD_MS);
      }
      continue;
    }

    if (now >= scheduled) {
      due.push(target);
      const interval = intervalFor(target, sessionMs, idleMs);
      next[target.key] = now + interval + jitterFor(target.key, Math.floor(interval / 4));
    } else {
      next[target.key] = scheduled;
    }
  }

  return { due, dueAt: next };
}

export function confirmDown(failingSince: Map<string, number>, key: string, startedAt: number): boolean {
  const since = failingSince.get(key) ?? startedAt;
  failingSince.set(key, since);
  return startedAt - since >= DOWN_CONFIRM_MS;
}

/// Connections whose target changed since `previous` (jump route, host, port): their old status no longer applies.
export function targetChanges(
  targets: PingTarget[],
  previous: ReadonlyMap<string, string>,
): { keyOf: Map<string, string>; moved: string[]; reprobe: string[] } {
  const keyOf = new Map<string, string>();
  const moved: string[] = [];
  const reprobe = new Set<string>();
  for (const target of targets) {
    for (const id of target.connectionIds) {
      keyOf.set(id, target.key);
      const before = previous.get(id);
      if (before === undefined || before === target.key) continue;
      moved.push(id);
      reprobe.add(target.key);
    }
  }
  return { keyOf, moved, reprobe: [...reprobe] };
}
