// The backend runs one request per connection at a time and rejects overlaps
// with "Connection busy". Every tab of a session therefore funnels its work
// through this queue. Multi-statement sequences that must not interleave
// (BEGIN…COMMIT, SQL Server SHOWPLAN on/off) run inside ONE enqueued task and
// call `query` directly. Never enqueue from inside an enqueued task: the inner
// task waits for the outer one and both hang.
import { query, type DatabaseSession, type QueryOptions } from "./client";
import type { MetadataContext, Runner, Statement } from "./types";

type BusyListener = (sessionId: string, busy: boolean) => void;

const tails = new Map<string, Promise<unknown>>();
const depth = new Map<string, number>();
const listeners = new Set<BusyListener>();

function setDepth(sessionId: string, next: number) {
  const before = depth.get(sessionId) ?? 0;
  if (next <= 0) depth.delete(sessionId);
  else depth.set(sessionId, next);
  if ((before > 0) !== (next > 0))
    for (const listener of listeners) listener(sessionId, next > 0);
}

/** Runs `task` after every task queued earlier for the same session. */
export function enqueue<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
  setDepth(sessionId, (depth.get(sessionId) ?? 0) + 1);
  const previous = tails.get(sessionId) ?? Promise.resolve();
  const run = previous.then(task, task);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  tails.set(sessionId, settled);
  void settled.then(() => {
    setDepth(sessionId, (depth.get(sessionId) ?? 1) - 1);
    if (tails.get(sessionId) === settled) tails.delete(sessionId);
  });
  return run;
}

export function isBusy(sessionId: string): boolean {
  return (depth.get(sessionId) ?? 0) > 0;
}

/** Notified when a session switches between idle and busy. Returns an unsubscribe function. */
export function onBusyChange(listener: BusyListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Queued single-statement runner for a session. */
export function runnerFor(session: Pick<DatabaseSession, "id">): Runner {
  return (statement: Statement, options?: QueryOptions) =>
    enqueue(session.id, () => query(session.id, statement, options));
}

/** Metadata context whose statements go through the session queue. */
export function contextFor(
  session: Pick<DatabaseSession, "id" | "engine" | "database">,
): MetadataContext {
  return { engine: session.engine, database: session.database, run: runnerFor(session) };
}
