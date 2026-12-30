// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import type { Connection, Snippet, TerminalSession } from "@/types";
import type { RunTarget } from "@/services/sftpTarget";

const done = { outputLine: 1, endedAt: 2 };
const busy = { outputLine: 1, endedAt: null };
const h = vi.hoisted(() => ({
  regions: {} as Record<string, unknown[]>,
  elsewhere: new Set<string>(),
  shown: "tab-web",
  denied: new Set<string>(),
  run: vi.fn(async (..._args: unknown[]): Promise<unknown> => "prompting"),
  notify: vi.fn(),
  sudo: vi.fn(async (..._args: unknown[]) => {}),
}));
vi.mock("@/hooks/useTerminal", () => ({
  getCommandRegions: (id: string) => h.regions[id] ?? [],
  cursorAtPasswordPrompt: () => false,
  onFirstHost: (id: string) => !h.elsewhere.has(id),
  isTerminalShown: (id: string) => id === h.shown,
}));
vi.mock("@/services/snippetSequence", () => ({ runSnippetSequence: h.run, reportSequenceResult: vi.fn(), notifySnippets: h.notify }));
vi.mock("@/services/sudoPasswordRun", () => ({ runSudoPasswordSnippet: h.sudo }));
vi.mock("@/services/tabActivation", () => ({ surfaceSessions: vi.fn() }));
vi.mock("@/services/permissionsFromStores", () => ({ canConnect: async (_vault: string, id: string) => !h.denied.has(id) }));

import { useConnectionStore } from "@/stores/connectionStore";
import { useLayoutStore } from "@/stores/layoutStore";
import { useSessionStore } from "@/stores/sessionStore";
import { runOnSavedTargets } from "./snippetTargetRun";

const host = (id: string) => ({ id, name: id, host: `${id}.lan`, port: 22, username: "u", tags: ["prod"], vault_id: "personal", connection_type: "ssh" }) as Connection;
const tab = (connectionId: string) => ({ id: `tab-${connectionId}`, connectionId, connectionName: connectionId, type: "ssh", status: "connected" }) as TerminalSession;
const snippet = (connection_ids: string[], over: Partial<Snippet> = {}) =>
  ({ id: "s", name: "s", steps: [{ kind: "script", content: "uptime" }], tags: [], targets: { connection_ids, tags: [] }, ...over }) as Snippet;
const reached = (targets: RunTarget[]) => targets.map((t) => (t.kind === "session" ? t.sessionId : `new ${t.connection.id}`));
const started = () => reached(h.run.mock.calls[0][1] as RunTarget[]);

beforeEach(() => {
  vi.clearAllMocks();
  h.regions = { "tab-web": [done], "tab-db": [done] };
  h.elsewhere.clear();
  h.denied.clear();
  useConnectionStore.setState({ connections: [host("web"), host("db")], teamConnections: {} });
  useSessionStore.setState({ sessions: [tab("web"), tab("db")] });
  useLayoutStore.setState({ splitTabs: [] });
});

test("runs in the open tab of each saved host, and nowhere else", async () => {
  await runOnSavedTargets(snippet(["web"]), true);
  expect(started()).toEqual(["tab-web"]);
});

test.each([
  ["is running a command", () => { h.regions["tab-web"] = [busy]; }],
  ["may be on another host by now", () => { h.elsewhere.add("tab-web"); }],
  ["shows no prompt marks", () => { h.regions = {}; }],
  ["sits in a broadcast split, even one in the background", () => {
    const pane = (id: string) => ({ type: "leaf" as const, id, sessionId: id });
    const root = { type: "split" as const, id: "x", direction: "h" as const, ratio: 0.5, first: pane("tab-web"), second: pane("tab-db") };
    useLayoutStore.setState({ splitTabActive: false, splitTabs: [{ id: "t", root, activePaneId: null, maximizedPaneId: null, broadcastActive: true }] as never });
  }],
])("opens a new tab when the open one %s", async (_name, arrange) => {
  arrange();
  await runOnSavedTargets(snippet(["web"]), false);
  expect(started()).toEqual(["new web"]);
});

test("looks at the tabs again after the variables are filled in", async () => {
  await runOnSavedTargets(snippet(["web"]), true);
  h.regions["tab-web"] = [busy];
  const { retarget } = h.run.mock.calls[0][4] as { retarget: () => Promise<RunTarget[]> };
  expect(reached(await retarget())).toEqual(["new web"]);
});

test("a background run checks its hosts again after the variables are filled in", async () => {
  await runOnSavedTargets(snippet(["web"], { targets: { connection_ids: ["web"], tags: [], background: true } }), true);
  const { headless, retarget } = h.run.mock.calls[0][4] as { headless?: unknown; retarget: () => Promise<RunTarget[]> };
  expect(headless).toBeDefined();
  const moved = { ...host("web"), host: "new.lan" };
  useConnectionStore.setState({ connections: [moved, host("db")] });
  expect(await retarget()).toEqual([{ kind: "connection", connection: moved }]);
});

test("asks before opening many tabs, and looks again on the answer", async () => {
  const many = Array.from({ length: 11 }, (_, i) => host(`h${i}`));
  useConnectionStore.setState({ connections: [host("web"), ...many] });
  await runOnSavedTargets(snippet(["web", ...many.map((c) => c.id)]), true);
  expect(h.run).not.toHaveBeenCalled();
  h.regions["tab-web"] = [busy];
  (h.notify.mock.calls[0][3] as { onClick: () => void }).onClick();
  await vi.waitFor(() => expect(h.run).toHaveBeenCalled());
  expect(started()).toContain("new web");
});

test("skips hosts the user may not connect to, and says when none is left", async () => {
  h.denied.add("db");
  await runOnSavedTargets(snippet(["web", "db"]), true);
  expect(started()).toEqual(["tab-web"]);
  h.run.mockClear();
  await runOnSavedTargets(snippet(["db"]), true);
  await runOnSavedTargets(snippet([]), true);
  expect(h.run).not.toHaveBeenCalled();
  expect(h.notify).toHaveBeenCalledTimes(2);
});

test("the sudo password goes to the open tabs of the saved hosts, and asks for those out of sight or on another host", async () => {
  const sudo = snippet(["web", "db"], { steps: [{ kind: "script", content: "{{connection.sudo_password}}" }] });
  await runOnSavedTargets(sudo, true);
  const [, open, , mustAsk] = h.sudo.mock.calls[0] as [Snippet, TerminalSession[], boolean, (id: string) => boolean];
  expect(open.map((s) => [s.id, mustAsk(s.id)])).toEqual([["tab-web", false], ["tab-db", true]]);
  h.elsewhere.add("tab-web");
  expect(mustAsk("tab-web")).toBe(true);
});
