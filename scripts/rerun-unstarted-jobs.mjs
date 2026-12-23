#!/usr/bin/env node
// Reruns the failed jobs of a finished workflow run when all of them failed for want of a runner.
//
// GitHub cancels a job that no hosted runner picks up within 15 minutes. That happens to macOS
// jobs when GitHub is short of capacity (actions/runner-images#15291), and it turns the whole run
// red although nothing was tested. Called by .github/workflows/rerun-unstarted-jobs.yml.

import { execFileSync } from "node:child_process";
import { isCliEntryPoint } from "./build-plugins.mjs";

/** Attempts per run, the first one included. Each one waits up to 15 minutes for a runner. */
export const MAX_ATTEMPTS = 6;

const OK = new Set(["success", "skipped", "neutral"]);

export function neverGotRunner(job) {
  return job.conclusion === "cancelled" && !job.runner_name;
}

/**
 * Pure decision for one finished run attempt.
 *
 * @param {{run: {conclusion: string, run_attempt: number},
 *          jobs: {name: string, conclusion: string, runner_name: string | null}[],
 *          isCurrentHead: boolean}} input
 * @returns {{rerun: boolean, reason: string}}
 */
export function rerunDecision({ run, jobs, isCurrentHead }) {
  const no = (reason) => ({ rerun: false, reason });
  // A pull request can name its jobs, and the runner reads workflow commands from the log.
  const names = (list) => list.map((j) => j.name.replace(/[^\w .,()/-]/g, "_")).join(", ");

  // A run that was superseded or cancelled by hand concludes "cancelled", not "failure".
  if (run.conclusion !== "failure") return no(`the run concluded "${run.conclusion}"`);
  const notOk = jobs.filter((j) => !OK.has(j.conclusion));
  const ran = notOk.filter((j) => !neverGotRunner(j));
  if (ran.length > 0) return no(`failed for another reason: ${names(ran)}`);
  if (notOk.length === 0) return no("no job failed");
  // The rerun would join the newer run's concurrency group and cancel it.
  if (!isCurrentHead) return no("the commit is no longer the head of its branch or of an open PR");
  if (run.run_attempt >= MAX_ATTEMPTS) return no(`attempt ${run.run_attempt} was the last one`);
  return { rerun: true, reason: `no runner picked up: ${names(notOk)}` };
}

function api(path, ...args) {
  const out = execFileSync("gh", ["api", path, ...args], { encoding: "utf8" });
  return out ? JSON.parse(out) : null;
}

export function isCurrentHead(repo, run, get = api) {
  if (run.event === "pull_request") {
    // A deleted fork has no head repository left, and nobody waits for its checks.
    if (!run.head_repository) return false;
    const head = encodeURIComponent(`${run.head_repository.owner.login}:${run.head_branch}`);
    return get(`repos/${repo}/pulls?state=open&head=${head}`).some((pr) => pr.head.sha === run.head_sha);
  }
  // A prefix lookup, hence the exact comparison. A deleted branch gives an empty list, not a 404.
  const refs = get(`repos/${repo}/git/matching-refs/heads/${encodeURIComponent(run.head_branch)}`);
  return refs.some((r) => r.ref === `refs/heads/${run.head_branch}` && r.object.sha === run.head_sha);
}

function main() {
  const { GITHUB_REPOSITORY: repo, RUN_ID: id } = process.env;
  const dryRun = process.argv.includes("--dry-run");
  const run = api(`repos/${repo}/actions/runs/${id}`);
  const { jobs } = api(`repos/${repo}/actions/runs/${id}/jobs?per_page=100`);
  const { rerun, reason } = rerunDecision({ run, jobs, isCurrentHead: isCurrentHead(repo, run) });
  console.log(`${run.name} run ${id}, attempt ${run.run_attempt}: ${rerun ? "rerun" : "leave alone"}, ${reason}`);
  if (rerun && !dryRun) api(`repos/${repo}/actions/runs/${id}/rerun-failed-jobs`, "--method", "POST");
}

if (isCliEntryPoint(import.meta.filename, process.argv[1])) {
  main();
}
