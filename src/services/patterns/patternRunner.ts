import { create } from "zustand";
import { log } from "@/lib/logger";
import type { Range } from "@/utils/keywordPatterns";
import InlinePatternWorker from "./patternWorker?worker&inline";

export interface PatternRequest {
  sources: string[];
  texts: string[];
}
export type PatternReply = "ready" | Range[][][];

export interface PatternWorker {
  onmessage: ((e: { data: PatternReply }) => void) | null;
  onerror: ((e: Event) => void) | null;
  postMessage(request: PatternRequest): void;
  terminate(): void;
}

/** Null while no worker can start. */
export type RunPatterns = (sources: string[], texts: string[]) => Promise<Range[][][] | null>;

export const PATTERN_TIME_LIMIT_MS = 250;
/** Few enough that a slow phone stays well inside the limit with an ordinary pattern. */
export const TEXTS_PER_RUN = 20;
/** Many patterns take time in the square of a line's length, so long lines share a run with fewer others. */
export const CHARS_PER_RUN = 4_000;
export const START_LIMIT_MS = 10_000;
export const START_RETRY_MS = 60_000;

/** Patterns that ran into the time limit. They stay unused until the app restarts. */
export const useSlowPatterns = create<{ slow: ReadonlySet<string> }>(() => ({ slow: new Set() }));

class NoWorker extends Error {}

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
  let worker: Promise<PatternWorker | null> | null = null;
  let retryAt = 0;
  let queue: Promise<unknown> = Promise.resolve();

  const start = () =>
    new Promise<PatternWorker | null>((resolve) => {
      if (Date.now() < retryAt) return resolve(null);
      let next: PatternWorker | null = null;
      const unavailable = (reason: unknown) => {
        clearTimeout(timer);
        next?.terminate();
        retryAt = Date.now() + START_RETRY_MS;
        log.warn("keyword patterns are off for now, no worker could start", reason);
        resolve(null);
      };
      const timer = setTimeout(() => unavailable("no answer"), START_LIMIT_MS);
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

  /** Null when the time ran out. */
  const attempt = async (request: PatternRequest): Promise<Range[][][] | null> => {
    const current = await (worker ??= start());
    if (!current) {
      worker = null;
      throw new NoWorker();
    }
    return new Promise((resolve) => {
      const giveUp = () => {
        current.terminate();
        worker = null;
        resolve(null);
      };
      // A busy UI thread runs an overdue timer before the answer already waiting, so let that in first.
      let timer = setTimeout(() => { timer = setTimeout(giveUp, 0); }, PATTERN_TIME_LIMIT_MS);
      current.onmessage = ({ data }) => {
        clearTimeout(timer);
        resolve(data as Range[][][]);
      };
      current.onerror = () => {
        clearTimeout(timer);
        giveUp();
      };
      current.postMessage(request);
    });
  };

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

  return (sources, texts) => {
    const result = queue.then(() => answerAll(sources, texts)).catch((e) => {
      if (e instanceof NoWorker) return null;
      throw e;
    });
    queue = result.catch(() => {});
    return result;
  };
}

export const runPatterns = createPatternRunner(() => new InlinePatternWorker() as unknown as PatternWorker);
