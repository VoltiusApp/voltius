import { log } from "@/lib/logger";
import InlineLoginScriptWorker from "./loginScriptMatchWorker?worker&inline";

export interface LoginScriptMatchRequest {
  source: string;
  text: string;
}

export type LoginScriptMatchReply = "ready" | { index: number; length: number } | null;

export interface LoginScriptMatchWorker {
  onmessage: ((e: { data: LoginScriptMatchReply }) => void) | null;
  onerror: ((e: Event) => void) | null;
  postMessage(request: LoginScriptMatchRequest): void;
  terminate(): void;
}

export type LoginScriptMatchOutcome =
  | { kind: "match"; index: number; length: number }
  | { kind: "no-match" }
  | { kind: "timeout" };

export type MatchLoginScript = (source: string, text: string) => Promise<LoginScriptMatchOutcome>;

export const LOGIN_SCRIPT_MATCH_TIME_LIMIT_MS = 250;
export const LOGIN_SCRIPT_MATCH_START_LIMIT_MS = 10_000;
export const LOGIN_SCRIPT_MATCH_START_RETRY_MS = 60_000;

/** Runs a user's Expect regex in a worker with a hard time limit, so a slow pattern
 *  cannot freeze the UI thread. A pattern caught in backtracking is only stoppable
 *  by terminating its worker. */
export function createLoginScriptMatcher(spawn: () => LoginScriptMatchWorker): MatchLoginScript {
  let worker: Promise<LoginScriptMatchWorker | null> | null = null;
  let retryAt = 0;
  let queue: Promise<unknown> = Promise.resolve();

  const start = () =>
    new Promise<LoginScriptMatchWorker | null>((resolve) => {
      if (Date.now() < retryAt) return resolve(null);
      let next: LoginScriptMatchWorker | null = null;
      const unavailable = (reason: unknown) => {
        clearTimeout(timer);
        next?.terminate();
        retryAt = Date.now() + LOGIN_SCRIPT_MATCH_START_RETRY_MS;
        log.warn("login script matching is off for now, no worker could start", reason);
        resolve(null);
      };
      const timer = setTimeout(() => unavailable("no answer"), LOGIN_SCRIPT_MATCH_START_LIMIT_MS);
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

  const attempt = async (source: string, text: string): Promise<LoginScriptMatchOutcome> => {
    const current = await (worker ??= start());
    if (!current) {
      worker = null;
      return { kind: "timeout" };
    }
    return new Promise((resolve) => {
      const giveUp = () => {
        current.terminate();
        worker = null;
        resolve({ kind: "timeout" });
      };
      let timer = setTimeout(() => {
        timer = setTimeout(giveUp, 0);
      }, LOGIN_SCRIPT_MATCH_TIME_LIMIT_MS);
      current.onmessage = ({ data }) => {
        clearTimeout(timer);
        if (data && typeof data === "object") {
          resolve({ kind: "match", index: data.index, length: data.length });
        } else {
          resolve({ kind: "no-match" });
        }
      };
      current.onerror = () => {
        clearTimeout(timer);
        giveUp();
      };
      current.postMessage({ source, text });
    });
  };

  return (source, text) => {
    const result = queue
      .then(() => attempt(source, text))
      .catch((e) => {
        log.warn("login script matching failed", e);
        return { kind: "timeout" } as const;
      });
    queue = result.catch(() => {});
    return result;
  };
}

export const matchLoginScript = createLoginScriptMatcher(
  () => new InlineLoginScriptWorker() as unknown as LoginScriptMatchWorker,
);
