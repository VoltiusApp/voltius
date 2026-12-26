import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { resolveLoginSync, setLoginSyncPending, whenLoginSyncSettledWithin } from "./loginSyncGate";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  resolveLoginSync();
  vi.useRealTimers();
});

function tracked(p: Promise<void>) {
  const state = { settled: false };
  void p.then(() => { state.settled = true; });
  return state;
}

test("the capped wait ends as soon as the login sync settles", async () => {
  setLoginSyncPending();
  const wait = tracked(whenLoginSyncSettledWithin(15_000));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(wait.settled).toBe(false);
  resolveLoginSync();
  await vi.advanceTimersByTimeAsync(0);
  expect(wait.settled).toBe(true);
});

test("the capped wait gives up on a login sync that never settles", async () => {
  setLoginSyncPending();
  const wait = tracked(whenLoginSyncSettledWithin(15_000));
  await vi.advanceTimersByTimeAsync(14_999);
  expect(wait.settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(wait.settled).toBe(true);
});
