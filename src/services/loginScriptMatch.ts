import InlineLoginScriptWorker from "./loginScriptMatchWorker?worker&inline";
import { createTimedWorkerPool, WorkerUnavailableError, WORKER_START_LIMIT_MS, WORKER_START_RETRY_MS, type TimedWorker } from "./timedWorker";

export interface LoginScriptMatchRequest {
  source: string;
  text: string;
}

export type LoginScriptMatchReply =
  | "ready"
  | { kind: "match"; index: number; length: number }
  | { kind: "no-match" };

export type LoginScriptMatchWorker = TimedWorker<LoginScriptMatchRequest, LoginScriptMatchReply>;

export type LoginScriptMatchOutcome =
  | { kind: "match"; index: number; length: number }
  | { kind: "no-match" }
  | { kind: "timeout" };

export type MatchLoginScript = (source: string, text: string) => Promise<LoginScriptMatchOutcome>;

export const LOGIN_SCRIPT_MATCH_TIME_LIMIT_MS = 250;
export const LOGIN_SCRIPT_MATCH_START_LIMIT_MS = WORKER_START_LIMIT_MS;
export const LOGIN_SCRIPT_MATCH_START_RETRY_MS = WORKER_START_RETRY_MS;

/** Runs a user's Expect regex in a worker with a hard time limit, so a slow pattern
 *  cannot freeze the UI thread. A pattern caught in backtracking is only stoppable
 *  by terminating its worker. */
export function createLoginScriptMatcher(spawn: () => LoginScriptMatchWorker): MatchLoginScript {
  const pool = createTimedWorkerPool<LoginScriptMatchRequest, LoginScriptMatchReply>({
    spawn,
    timeLimitMs: LOGIN_SCRIPT_MATCH_TIME_LIMIT_MS,
    startLimitMs: LOGIN_SCRIPT_MATCH_START_LIMIT_MS,
    startRetryMs: LOGIN_SCRIPT_MATCH_START_RETRY_MS,
    startFailureLog: "login script matching is off for now, no worker could start",
  });

  return (source, text) =>
    pool.serialized(async () => {
      let reply: LoginScriptMatchReply | null;
      try {
        reply = await pool.ask({ source, text });
      } catch (e) {
        if (e instanceof WorkerUnavailableError) return { kind: "timeout" };
        throw e;
      }
      if (reply === null) return { kind: "timeout" };
      if (reply !== "ready" && reply.kind === "match") {
        return { kind: "match", index: reply.index, length: reply.length };
      }
      return { kind: "no-match" };
    });
}

export const matchLoginScript = createLoginScriptMatcher(
  () => new InlineLoginScriptWorker() as unknown as LoginScriptMatchWorker,
);
