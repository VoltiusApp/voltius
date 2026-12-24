import { create } from "zustand";
import type { Range } from "@/utils/keywordPatterns";
import InlinePatternWorker from "./patternWorker?worker&inline";
import { createTimedWorkerPool, WorkerUnavailableError, WORKER_START_LIMIT_MS, WORKER_START_RETRY_MS, type TimedWorker } from "@/services/timedWorker";

export interface PatternRequest {
  sources: string[];
  texts: string[];
}
export type PatternReply = "ready" | Range[][][];

export type PatternWorker = TimedWorker<PatternRequest, PatternReply>;

/** Null while no worker can start. */
export type RunPatterns = (sources: string[], texts: string[]) => Promise<Range[][][] | null>;

export const PATTERN_TIME_LIMIT_MS = 250;
/** Few enough that a slow phone stays well inside the limit with an ordinary pattern. */
export const TEXTS_PER_RUN = 20;
/** Many patterns take time in the square of a line's length, so long lines share a run with fewer others. */
export const CHARS_PER_RUN = 4_000;
export const START_LIMIT_MS = WORKER_START_LIMIT_MS;
export const START_RETRY_MS = WORKER_START_RETRY_MS;

/** Patterns that ran into the time limit. They stay unused until the app restarts. */
export const useSlowPatterns = create<{ slow: ReadonlySet<string> }>(() => ({ slow: new Set() }));

function runsOf(texts: string[]): string[][] {
  const runs: string[][] = [];
  let chars = 0;
  for (const text of texts) {
    const run = runs[runs.length - 1];
    if (run && run.length < TEXTS_PER_RUN && chars + text.length <= CHARS_PER_RUN) {
      run.push(text);
      chars += text.length;
    } else {
      runs.push([text]);
      chars = text.length;
    }
  }
  return runs;
}

/**
 * Runs users' regular expressions off the UI thread. A pattern caught in
 * backtracking can't be interrupted, only ended together with its worker.
 */
export function createPatternRunner(spawn: () => PatternWorker): RunPatterns {
  const pool = createTimedWorkerPool<PatternRequest, PatternReply>({
    spawn,
    timeLimitMs: PATTERN_TIME_LIMIT_MS,
    startLimitMs: START_LIMIT_MS,
    startRetryMs: START_RETRY_MS,
    startFailureLog: "keyword patterns are off for now, no worker could start",
  });

  /** Null when the time ran out. */
  const attempt = (request: PatternRequest) => pool.ask(request) as Promise<Range[][][] | null>;

  const answer = async (sources: string[], texts: string[]): Promise<Range[][][]> => {
    const { slow } = useSlowPatterns.getState();
    const usable = sources.filter((source) => !slow.has(source));
    const found = new Map<string, Range[][]>();
    const batch = usable.length > 0 ? await attempt({ sources: usable, texts }) : [];
    if (batch) usable.forEach((source, i) => found.set(source, batch[i]));
    else {
      // One of them hangs: alone, each shows whether it is the one.
      for (const source of usable) {
        const alone = await attempt({ sources: [source], texts });
        if (alone) found.set(source, alone[0]);
        else useSlowPatterns.setState((s) => ({ slow: new Set(s.slow).add(source) }));
      }
    }
    return sources.map((source) => found.get(source) ?? texts.map(() => []));
  };

  const answerAll = async (sources: string[], texts: string[]) => {
    const parts: Range[][][][] = [];
    for (const run of runsOf(texts)) parts.push(await answer(sources, run));
    return sources.map((_, s) => parts.flatMap((part) => part[s]));
  };

  return (sources, texts) =>
    pool.serialized(() => answerAll(sources, texts)).catch((e) => {
      if (e instanceof WorkerUnavailableError) return null;
      throw e;
    });
}

export const runPatterns = createPatternRunner(() => new InlinePatternWorker() as unknown as PatternWorker);
