import { log } from "@/lib/logger";

export interface TimedWorker<Request, Reply> {
  onmessage: ((e: { data: Reply }) => void) | null;
  onerror: ((e: Event) => void) | null;
  postMessage(request: Request): void;
  terminate(): void;
}

export class WorkerUnavailableError extends Error {}

export const WORKER_START_LIMIT_MS = 10_000;
export const WORKER_START_RETRY_MS = 60_000;

export interface TimedWorkerOptions<Request, Reply> {
  spawn: () => TimedWorker<Request, Reply>;
  timeLimitMs: number;
  startLimitMs?: number;
  startRetryMs?: number;
  startFailureLog: string;
}

export interface TimedWorkerPool<Request, Reply> {
  /** Null when the time ran out. Throws {@link WorkerUnavailableError} while no worker can start. */
  ask(request: Request): Promise<Reply | null>;
  /** Serializes tasks so calls never interleave on the shared worker. */
  serialized<T>(fn: () => Promise<T>): Promise<T>;
}

/**
 * Runs requests on a worker that can be ended when a reply takes too long.
 * A pattern caught in backtracking can't be interrupted, only ended together
 * with its worker; the whole worker is replaced on the next request.
 */
export function createTimedWorkerPool<Request, Reply>({
  spawn,
  timeLimitMs,
  startLimitMs = WORKER_START_LIMIT_MS,
  startRetryMs = WORKER_START_RETRY_MS,
  startFailureLog,
}: TimedWorkerOptions<Request, Reply>): TimedWorkerPool<Request, Reply> {
  let worker: Promise<TimedWorker<Request, Reply> | null> | null = null;
  let retryAt = 0;
  let queue: Promise<unknown> = Promise.resolve();

  const start = () =>
    new Promise<TimedWorker<Request, Reply> | null>((resolve) => {
      if (Date.now() < retryAt) return resolve(null);
      let next: TimedWorker<Request, Reply> | null = null;
      const unavailable = (reason: unknown) => {
        clearTimeout(timer);
        next?.terminate();
        retryAt = Date.now() + startRetryMs;
        log.warn(startFailureLog, reason);
        resolve(null);
      };
      const timer = setTimeout(() => unavailable("no answer"), startLimitMs);
      try {
        next = spawn();
        next.onmessage = () => {
          clearTimeout(timer);
          resolve(next);
        };
        next.onerror = unavailable;
      } catch (e) {
        unavailable(e);
      }
    });

  const ask = async (request: Request): Promise<Reply | null> => {
    const current = await (worker ??= start());
    if (!current) {
      worker = null;
      throw new WorkerUnavailableError();
    }
    return new Promise((resolve) => {
      const giveUp = () => {
        current.terminate();
        worker = null;
        resolve(null);
      };
      // A busy UI thread runs an overdue timer before the answer already waiting, so let that in first.
      let timer = setTimeout(() => {
        timer = setTimeout(giveUp, 0);
      }, timeLimitMs);
      current.onmessage = ({ data }) => {
        clearTimeout(timer);
        resolve(data as Reply);
      };
      current.onerror = () => {
        clearTimeout(timer);
        giveUp();
      };
      current.postMessage(request);
    });
  };

  return {
    ask,
    serialized<T>(fn: () => Promise<T>): Promise<T> {
      const result = queue.then(fn);
      queue = result.catch(() => {});
      return result;
    },
  };
}
