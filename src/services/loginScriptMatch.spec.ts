import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOGIN_SCRIPT_MATCH_START_LIMIT_MS,
  LOGIN_SCRIPT_MATCH_TIME_LIMIT_MS,
  createLoginScriptMatcher,
  type LoginScriptMatchWorker,
} from "./loginScriptMatch";

function fakeWorkers({ stuck = [] as string[], start = "ready" as "ready" | "error" } = {}) {
  const spawned: { terminated: boolean; requests: string[] }[] = [];
  const spawn = (): LoginScriptMatchWorker => {
    const state = { terminated: false, requests: [] as string[] };
    spawned.push(state);
    const worker: LoginScriptMatchWorker = {
      onmessage: null,
      onerror: null,
      terminate: () => { state.terminated = true; },
      postMessage: ({ source, text }) => {
        state.requests.push(source);
        if (stuck.includes(source)) return;
        const m = new RegExp(source).exec(text);
        queueMicrotask(() => worker.onmessage?.({ data: m ? { kind: "match", index: m.index, length: m[0].length } : { kind: "no-match" } }));
      },
    };
    queueMicrotask(() => {
      if (start === "ready") worker.onmessage?.({ data: "ready" });
      else worker.onerror?.(new Event("error"));
    });
    return worker;
  };
  return { spawn, spawned };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("createLoginScriptMatcher", () => {
  it("matches and reports the match position", async () => {
    const { spawn } = fakeWorkers();
    const match = createLoginScriptMatcher(spawn);
    expect(await match("\\$ ", "motd\r\nuser$ ")).toEqual({ kind: "match", index: 10, length: 2 });
    expect(await match("ready", "nope")).toEqual({ kind: "no-match" });
  });

  it("terminates a worker caught in backtracking and stops with a timeout", async () => {
    const { spawn, spawned } = fakeWorkers({ stuck: ["slow"] });
    const match = createLoginScriptMatcher(spawn);
    const answer = match("slow", "aaaaaaaaaaaaaaaaaaaaaaaaaa");
    await vi.advanceTimersByTimeAsync(LOGIN_SCRIPT_MATCH_TIME_LIMIT_MS * 2);
    expect(await answer).toEqual({ kind: "timeout" });
    expect(spawned.every((worker) => worker.terminated)).toBe(true);

    expect(await match("a", "ba")).toEqual({ kind: "match", index: 1, length: 1 });
  });

  it("reports a timeout while no worker can start", async () => {
    const { spawn } = fakeWorkers({ start: "error" });
    const match = createLoginScriptMatcher(spawn);
    const answer = match("a", "a");
    await vi.advanceTimersByTimeAsync(LOGIN_SCRIPT_MATCH_START_LIMIT_MS);
    expect(await answer).toEqual({ kind: "timeout" });
  });
});
