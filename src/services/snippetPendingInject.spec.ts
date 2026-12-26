// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Snippet, TerminalSession } from "@/types";
import type { SnippetPendingInject } from "./snippetRunCore";

const { inject } = vi.hoisted(() => ({
  inject: vi.fn(async (_targets: TerminalSession[], _text: (t: TerminalSession) => string, _execute: boolean) => {}),
}));
vi.mock("@/services/snippetInject", () => ({ broadcastSnippetInject: inject }));

let sessions: TerminalSession[] = [];
vi.mock("@/stores/sessionStore", () => ({
  useSessionStore: { getState: () => ({ sessions }) },
}));

vi.mock("@/stores/connectionStore", () => ({
  allConnections: () => [
    { id: "c1", host: "10.0.0.1", username: "root" },
    { id: "c2", host: "10.0.0.2", username: "admin" },
  ],
}));

const addRecent = vi.fn();
vi.mock("@/stores/snippetRecentStore", () => ({
  useSnippetRecentStore: { getState: () => ({ add: addRecent }) },
}));

import { injectPendingSnippet } from "./snippetPendingInject";

const snippet = { id: "s1", name: "port check", steps: [{ kind: "script", content: "ss -tulpn {{port}}" }] } as Snippet;
const values = { port: "22" };

function mkSession(over: Partial<TerminalSession>): TerminalSession {
  return {
    id: "sess1", type: "ssh", status: "connected", connectionId: "c1",
    connectionName: "web01", ...over,
  } as TerminalSession;
}

function mkPending(over: Partial<SnippetPendingInject> = {}): SnippetPendingInject {
  return {
    snippet, userVars: [], partialTemplate: "", initialValues: {},
    execute: true, sessionIds: ["sess1"], ...over,
  };
}

describe("injectPendingSnippet", () => {
  beforeEach(() => {
    snippet.steps = [{ kind: "script", content: "ss -tulpn {{port}}" }];
    inject.mockClear();
    addRecent.mockClear();
    sessions = [mkSession({})];
  });

  it("injects into every target session", async () => {
    sessions = [mkSession({}), mkSession({ id: "sess2", connectionId: "c2", connectionName: "db01" })];
    await injectPendingSnippet(mkPending({ sessionIds: ["sess1", "sess2"] }), values, true);
    expect(inject.mock.calls.map(c => [c[0].map(t => t.id), c[0].map(c[1]), c[2]])).toEqual([
      [["sess1", "sess2"], ["ss -tulpn 22", "ss -tulpn 22"], true],
    ]);
  });

  it("resolves {{connection.*}} for each target, never shadowed by a supplied value", async () => {
    snippet.steps = [{ kind: "script", content: "echo {{connection.username}}@{{connection.host}} {{connection.name}}" }];
    sessions = [mkSession({}), mkSession({ id: "sess2", connectionId: "c2", connectionName: "db01" })];
    await injectPendingSnippet(mkPending({ sessionIds: ["sess1", "sess2"] }), { "connection.host": "evil" }, true);
    expect(inject.mock.calls[0][0].map(inject.mock.calls[0][1])).toEqual([
      "echo root@10.0.0.1 web01",
      "echo admin@10.0.0.2 db01",
    ]);
  });

  it("records the run in recents, so a prompted snippet is not lost from the list", async () => {
    await injectPendingSnippet(mkPending(), values, true);
    expect(addRecent).toHaveBeenCalledTimes(1);
    expect(addRecent.mock.calls[0][0]).toMatchObject({
      snippetId: "s1",
      execute: true,
      targets: [{ connectionId: "c1", connectionName: "web01", sessionType: "ssh" }],
    });
  });

  it("does not record a local command tab as a local shell target", async () => {
    sessions = [
      mkSession({ id: "sftp", type: "local", connectionId: "local", connectionName: "sftp", localCommand: "/usr/bin/sftp", localArgs: ["host"] }),
      mkSession({ id: "sess2", connectionId: "c2", connectionName: "db01" }),
    ];
    await injectPendingSnippet(mkPending({ sessionIds: ["sftp", "sess2"] }), values, true);
    expect(addRecent.mock.calls[0][0].targets).toEqual([
      { connectionId: "c2", connectionName: "db01", sessionType: "ssh", localShell: undefined },
    ]);
  });

  it("records nothing when the only target is a local command tab", async () => {
    sessions = [
      mkSession({ id: "sftp", type: "local", connectionId: "local", connectionName: "sftp", localCommand: "/usr/bin/sftp", localArgs: ["host"] }),
    ];
    await injectPendingSnippet(mkPending({ sessionIds: ["sftp"] }), values, true);
    expect(addRecent).not.toHaveBeenCalled();
  });

  // The prompt can be answered after the page that opened it navigated to the
  // terminal, by which point the picked session may be gone.
  it("does nothing when no target session survives", async () => {
    sessions = [];
    await injectPendingSnippet(mkPending(), values, true);
    expect(inject).not.toHaveBeenCalled();
    expect(addRecent).not.toHaveBeenCalled();
  });

  it("falls back to the first runnable session when the prompt carries no target", async () => {
    sessions = [
      mkSession({ id: "mirror", type: "multiplayer" }),
      mkSession({ id: "sess2", connectionName: "db01" }),
    ];
    await injectPendingSnippet(mkPending({ sessionIds: [] }), values, false);
    expect(inject.mock.calls.map(c => c[0].map(t => t.id))).toEqual([["sess2"]]);
  });
});
