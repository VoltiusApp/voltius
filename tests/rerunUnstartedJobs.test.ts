import { describe, test, expect } from "vitest";
import {
  MAX_ATTEMPTS,
  isCurrentHead,
  neverGotRunner,
  rerunDecision,
} from "../scripts/rerun-unstarted-jobs.mjs";

// The shapes GitHub's API returned for a job no runner picked up, and for ones that ran.
const unstarted = { name: "macos", conclusion: "cancelled", runner_name: "" };
const passed = { name: "lint", conclusion: "success", runner_name: "GitHub Actions 1" };
const skipped = { name: "coverage", conclusion: "skipped", runner_name: "" };
const failed = { name: "test", conclusion: "failure", runner_name: "GitHub Actions 2" };

function decide(over: Record<string, unknown> = {}) {
  return rerunDecision({
    run: { conclusion: "failure", run_attempt: 1 },
    jobs: [passed, skipped, unstarted],
    isCurrentHead: true,
    ...over,
  });
}

describe("jobs that never got a runner", () => {
  test("are cancelled without a runner", () => {
    expect(neverGotRunner(unstarted)).toBe(true);
    expect(neverGotRunner({ ...unstarted, runner_name: null })).toBe(true);
  });

  test("are not the ones that ran, were skipped or were cancelled halfway", () => {
    for (const job of [passed, skipped, failed, { ...failed, conclusion: "cancelled" }]) {
      expect(neverGotRunner(job)).toBe(false);
    }
  });
});

describe("rerun decision", () => {
  test("reruns when every job that did not pass never got a runner", () => {
    expect(decide()).toEqual({ rerun: true, reason: "no runner picked up: macos" });
  });

  test("leaves a run with a real failure alone", () => {
    const d = decide({ jobs: [passed, unstarted, failed] });
    expect(d.rerun).toBe(false);
    expect(d.reason).toContain("test");
  });

  test("leaves a run alone when no job is missing a runner", () => {
    expect(decide({ jobs: [passed, skipped] }).rerun).toBe(false);
    expect(decide({ jobs: [] }).rerun).toBe(false);
  });

  // A superseded run also has queued jobs without a runner, but GitHub concludes it "cancelled".
  test("leaves a superseded or manually cancelled run alone", () => {
    expect(decide({ run: { conclusion: "cancelled", run_attempt: 1 } }).rerun).toBe(false);
  });

  // The rerun would join the concurrency group of the newer run and cancel it.
  test("leaves a run alone when its commit is no longer the head", () => {
    expect(decide({ isCurrentHead: false }).rerun).toBe(false);
  });

  test("stops after the last allowed attempt", () => {
    const at = (run_attempt: number) => decide({ run: { conclusion: "failure", run_attempt } }).rerun;
    expect(at(MAX_ATTEMPTS - 1)).toBe(true);
    expect(at(MAX_ATTEMPTS)).toBe(false);
  });

  // A pull request can name its jobs, and the runner reads workflow commands from the log.
  test("keeps workflow commands in job names out of the reason", () => {
    const { reason } = decide({ jobs: [{ ...unstarted, name: "a ##[error]b\n::add-mask::c" }] });
    expect(reason).not.toMatch(/##\[|::|\n/);
  });
});

describe("current head", () => {
  const pr = { event: "pull_request", head_branch: "fix/a", head_sha: "new", head_repository: { owner: { login: "someone" } } };
  const push = { event: "push", head_branch: "feat", head_sha: "new" };

  test("a pull request run counts while an open PR has its commit as head", () => {
    const asked: string[] = [];
    const get = (sha: string) => (path: string) => (asked.push(path), [{ head: { sha } }]);
    expect(isCurrentHead("o/r", pr, get("new"))).toBe(true);
    expect(isCurrentHead("o/r", pr, get("newer"))).toBe(false);
    expect(isCurrentHead("o/r", pr, () => [])).toBe(false);
    expect(asked[0]).toBe("repos/o/r/pulls?state=open&head=someone%3Afix%2Fa");
  });

  test("a pull request run from a deleted fork does not count", () => {
    const get = () => [{ head: { sha: "new" } }];
    expect(isCurrentHead("o/r", { ...pr, head_repository: null }, get)).toBe(false);
  });

  test("a push run counts while its branch points at its commit", () => {
    const get = (ref: string, sha: string) => () => [{ ref: `refs/heads/${ref}`, object: { sha } }];
    expect(isCurrentHead("o/r", push, get("feat", "new"))).toBe(true);
    expect(isCurrentHead("o/r", push, get("feat", "newer"))).toBe(false);
    expect(isCurrentHead("o/r", push, get("feat/other", "new"))).toBe(false);
  });
});
