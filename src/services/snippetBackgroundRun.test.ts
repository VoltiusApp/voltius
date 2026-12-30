// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import type { Connection, Snippet } from "@/types";

const h = vi.hoisted(() => ({
  invoke: vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => 0),
  toast: vi.fn(),
}));
vi.mock("@/lib/invoke", () => ({
  invoke: h.invoke,
  Channel: class { constructor(public onmessage: (chunk: ArrayBuffer) => void) {} },
}));
vi.mock("@/services/authPrompt", () => ({
  withConnectPrompts: (_event: string, _id: string, _conn: Connection, _interactive: boolean, run: () => Promise<unknown>) => run(),
  cancelConnect: vi.fn(async () => {}),
}));
vi.mock("@/services/sftpTarget", () => ({
  dialAsLastHop: vi.fn(async (conn: Connection) => ({ jumpHosts: [{ host: conn.host }], proxy: null, knock: null, legacyAlgorithms: false })),
}));
vi.mock("@/services/snippetNotify", () => ({ notifySnippets: h.toast }));

import { cancelConnect } from "@/services/authPrompt";
import { appendOutput, useSnippetRunStore } from "@/stores/snippetRunStore";
import { backgroundRun, showIfRunning, stopHostRun } from "./snippetBackgroundRun";

const snippet = { id: "s1", name: "Update" } as Snippet;
const host = (id: string) => ({ id, name: id, host: `${id}.example` }) as Connection;
const web = host("web");
const db = host("db");
const results = () => useSnippetRunStore.getState().runs.s1.hosts;

type RunArgs = { runId: string; command: string; onOutput: { onmessage: (chunk: Uint8Array) => void } };

beforeEach(() => {
  vi.clearAllMocks();
  h.invoke.mockResolvedValue(0);
  useSnippetRunStore.setState({ runs: {}, shownId: null });
});

test("a run opens its results and keeps each host's output, also when a character is split", async () => {
  h.invoke.mockImplementation(async (_cmd, args) => {
    const { onOutput } = args as RunArgs;
    const bytes = new TextEncoder().encode("é\n");
    onOutput.onmessage(bytes.slice(0, 1));
    onOutput.onmessage(bytes.slice(1));
    return 0;
  });
  const run = backgroundRun(snippet);
  run.start([web, db]);
  expect(useSnippetRunStore.getState().shownId).toBe("s1");
  await run.script(web, "uptime");
  run.settled(web);
  expect(h.invoke).toHaveBeenCalledWith("ssh_run_command", expect.objectContaining({ command: "uptime", jumpHosts: [{ host: "web.example" }] }));
  expect(results().map((r) => [r.status, r.output])).toEqual([["done", "é\n"], ["running", ""]]);
});

test("the host's environment variables go with the command", async () => {
  const run = backgroundRun(snippet);
  const withEnv = { ...web, env_vars: [{ id: "e", key: "DIR", value: "/srv" }] } as Connection;
  run.start([withEnv, db]);
  await run.script(withEnv, "ls");
  await run.script(db, "ls");
  expect(h.invoke.mock.calls.map(([, args]) => (args as { envVars: unknown }).envVars)).toEqual([[["DIR", "/srv"]], []]);
});

test.each([1, null])("exit status %s is a failure", async (code) => {
  h.invoke.mockResolvedValue(code);
  const run = backgroundRun(snippet);
  run.start([web]);
  await expect(run.script(web, "false")).rejects.toThrow();
});

test("stopping a host ends its command, skips its later steps and stays stopped", async () => {
  const run = backgroundRun(snippet);
  run.start([web, db]);
  stopHostRun("s1", results()[0]);
  expect(cancelConnect).toHaveBeenCalledWith(results()[0].id);
  await expect(run.script(web, "uptime")).rejects.toThrow();
  expect(run.signal(web)?.aborted).toBe(true);
  expect(run.signal(db)?.aborted).toBe(false);
  expect(h.invoke).not.toHaveBeenCalled();
  run.settled(web, "Transfer cancelled");
  expect(results().map((r) => r.status)).toEqual(["stopped", "running"]);
});

test("a host stopped while it is being prepared never runs its command", async () => {
  const run = backgroundRun(snippet);
  run.start([web]);
  const script = run.script(web, "uptime").catch(() => {});
  stopHostRun("s1", results()[0]);
  await script;
  expect(h.invoke).not.toHaveBeenCalled();
});

test("a stopped run stays apart from the next one", async () => {
  const first = backgroundRun(snippet);
  first.start([web]);
  const script = first.script(web, "uptime").catch(() => {});
  stopHostRun("s1", results()[0]);
  const second = backgroundRun(snippet);
  second.start([web]);
  await script;
  expect(h.invoke).not.toHaveBeenCalled();
  first.settled(web);
  expect(results()[0].status).toBe("running");
  useSnippetRunStore.getState().show(null);
  first.report();
  expect(h.toast).not.toHaveBeenCalled();
  await second.script(web, "uptime");
  expect(h.invoke).toHaveBeenCalledTimes(1);
  second.settled(web);
  expect(results()[0].status).toBe("done");
});

test("two runs that both asked for variables start only once", () => {
  const [first, second] = [backgroundRun(snippet), backgroundRun(snippet)];
  expect(first.start([web])).toBe(true);
  const { id } = results()[0];
  expect(second.start([web])).toBe(false);
  expect(results()[0].id).toBe(id);
});

test("a run whose hosts were all stopped is not announced as finished", () => {
  const run = backgroundRun(snippet);
  run.start([web]);
  stopHostRun("s1", results()[0]);
  useSnippetRunStore.getState().show(null);
  run.report();
  expect(h.toast).not.toHaveBeenCalled();
});

test("a run still going is shown rather than started again", () => {
  const run = backgroundRun(snippet);
  run.start([web]);
  useSnippetRunStore.getState().show(null);
  expect(showIfRunning("s1")).toBe(true);
  expect(useSnippetRunStore.getState().shownId).toBe("s1");
  run.settled(web);
  expect(showIfRunning("s1")).toBe(false);
});

test("the end is announced only when the results are closed", () => {
  const run = backgroundRun(snippet);
  run.start([web]);
  run.settled(web, "no");
  run.report();
  expect(h.toast).not.toHaveBeenCalled();
  useSnippetRunStore.getState().show(null);
  run.report();
  expect(h.toast).toHaveBeenCalledWith(expect.any(String), "warning", 8000, expect.anything());
});

test("a long output keeps its end", () => {
  const kept = appendOutput("b".repeat(1_000_000))({ output: "a", cut: false } as never);
  expect(kept.cut).toBe(true);
  expect(kept.output).toBe("b".repeat(1_000_000));
});
