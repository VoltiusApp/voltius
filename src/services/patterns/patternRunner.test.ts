import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findRanges } from "@/utils/keywordPatterns";
import { CHARS_PER_RUN, PATTERN_TIME_LIMIT_MS, START_LIMIT_MS, START_RETRY_MS, TEXTS_PER_RUN, createPatternRunner, useSlowPatterns, type PatternWorker } from "./patternRunner";

/** A worker that never answers a request holding a pattern in `stuck`, like one caught in backtracking. */
function fakeWorkers({ stuck = [] as string[], start = "ready" as "ready" | "error" | "silent" } = {}) {
  const spawned: { terminated: boolean; requests: string[][] }[] = [];
  const behaviour = { start };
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
    queueMicrotask(() => {
      if (behaviour.start === "ready") worker.onmessage?.({ data: "ready" });
      if (behaviour.start === "error") worker.onerror?.(new Event("error"));
    });
    return worker;
  };
  return { spawn, spawned, behaviour };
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

  it.each(["error", "silent"] as const)("has no answer while no worker starts (%s), and tries again later", async (start) => {
    const { spawn, spawned, behaviour } = fakeWorkers({ start });
    const run = createPatternRunner(spawn);
    const first = run(["a"], ["ab"]);
    await vi.advanceTimersByTimeAsync(START_LIMIT_MS);
    expect(await first).toBeNull();
    expect(await run(["a"], ["ab"])).toBeNull();
    expect(spawned.map((worker) => worker.terminated)).toEqual([true]);
    expect(useSlowPatterns.getState().slow.size).toBe(0);

    behaviour.start = "ready";
    await vi.advanceTimersByTimeAsync(START_RETRY_MS);
    expect(await run(["a"], ["ab"])).toEqual([A]);
  });

  it("measures the time over a few lines, not over a whole screen", async () => {
    const { spawn, spawned } = fakeWorkers();
    const texts = Array.from({ length: TEXTS_PER_RUN * 2 + 1 }, (_, i) => (i % 2 ? "b" : "a"));
    expect(await createPatternRunner(spawn)(["a", "b"], texts)).toEqual(findRanges(["a", "b"], texts));
    expect(spawned[0].requests).toHaveLength(3);
  });

  it("puts fewer long lines in one run, and never splits or drops a line", async () => {
    const { spawn, spawned } = fakeWorkers();
    const half = "a".repeat(CHARS_PER_RUN / 2);
    const texts = [half, half, "b", "a".repeat(CHARS_PER_RUN * 2), "a"];
    expect(await createPatternRunner(spawn)(["a"], texts)).toEqual(findRanges(["a"], texts));
    expect(spawned[0].requests).toHaveLength(4);
  });
});
