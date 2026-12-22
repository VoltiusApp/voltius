import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findRanges } from "@/utils/keywordPatterns";
import { PATTERN_TIME_LIMIT_MS, createPatternRunner, useSlowPatterns, type PatternWorker } from "./patternRunner";

/** A worker that never answers a request holding a pattern in `stuck`, like one caught in backtracking. */
function fakeWorkers({ stuck = [] as string[], fails = false } = {}) {
  const spawned: { terminated: boolean; requests: string[][] }[] = [];
  const spawn = (): PatternWorker => {
    const state = { terminated: false, requests: [] as string[][] };
    spawned.push(state);
    const worker: PatternWorker = {
      onmessage: null,
      onerror: null,
      terminate: () => { state.terminated = true; },
      postMessage: ({ sources, texts }) => {
        state.requests.push(sources);
        if (sources.some((source) => stuck.includes(source))) return;
        queueMicrotask(() => worker.onmessage?.({ data: findRanges(sources, texts) }));
      },
    };
    queueMicrotask(() => (fails ? worker.onerror?.(new Event("error")) : worker.onmessage?.({ data: "ready" })));
    return worker;
  };
  return { spawn, spawned };
}

beforeEach(() => {
  vi.useFakeTimers();
  useSlowPatterns.setState({ slow: new Set() });
});
afterEach(() => vi.useRealTimers());

const A = [[[0, 1]]];
const NONE = [[]];

describe("createPatternRunner", () => {
  it("answers from one worker, however many callers there are", async () => {
    const { spawn, spawned } = fakeWorkers();
    const run = createPatternRunner(spawn);
    expect(await Promise.all([run(["a"], ["ab"]), run(["b", "a"], ["ab"])])).toEqual([[A], [[[[1, 2]]], A]]);
    expect(spawned).toHaveLength(1);
  });

  it("ends a pattern that hangs, names it and still answers the others", async () => {
    const { spawn, spawned } = fakeWorkers({ stuck: ["(a+)+$"] });
    const run = createPatternRunner(spawn);
    const answer = run(["a", "(a+)+$"], ["ab"]);
    await vi.advanceTimersByTimeAsync(PATTERN_TIME_LIMIT_MS * 4);
    expect(await answer).toEqual([A, NONE]);
    expect([...useSlowPatterns.getState().slow]).toEqual(["(a+)+$"]);
    expect(spawned.every((worker) => worker.terminated)).toBe(true);

    const before = spawned.flatMap((worker) => worker.requests).length;
    expect(await run(["(a+)+$", "a"], ["ab"])).toEqual([NONE, A]);
    expect(spawned.flatMap((worker) => worker.requests).slice(before)).toEqual([["a"]]);
  });

  it("does not blame a pattern for one slow answer", async () => {
    let calls = 0;
    const { spawn } = fakeWorkers();
    const run = createPatternRunner(() => {
      const worker = spawn();
      const post = worker.postMessage;
      worker.postMessage = (request) => { if (calls++ > 0) post(request); };
      return worker;
    });
    const answer = run(["a"], ["ab"]);
    await vi.advanceTimersByTimeAsync(PATTERN_TIME_LIMIT_MS * 2);
    expect(await answer).toEqual([A]);
    expect(useSlowPatterns.getState().slow.size).toBe(0);
  });

  it("finds nothing where workers cannot start, without trying again", async () => {
    const { spawn, spawned } = fakeWorkers({ fails: true });
    const run = createPatternRunner(spawn);
    expect(await run(["a"], ["ab"])).toEqual([NONE]);
    expect(await run(["a"], ["ab"])).toEqual([NONE]);
    expect(spawned).toHaveLength(1);
    expect(useSlowPatterns.getState().slow.size).toBe(0);
  });
});
