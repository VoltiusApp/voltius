import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalSession } from "@/types";

type Target = Pick<TerminalSession, "id" | "type" | "connectionId" | "connectionName">;
const t = (id: string, type: TerminalSession["type"]): Target => ({ id, type, connectionId: `c-${id}`, connectionName: id });

const h = vi.hoisted(() => ({
  broadcasting: new Set<string>(),
  controlledElsewhere: new Set<string>(),
  targets: [] as Target[],
  paste: vi.fn(async (_id: string, _text: string) => true),
  send: vi.fn(async (_id: string, _type: string, _data: Uint8Array) => {}),
  settled: vi.fn(async (_id: string) => true),
  sessions: [] as Pick<TerminalSession, "id" | "encoding">[],
  notify: vi.fn(),
}));
vi.mock("@/services/snippetNotify", () => ({ notifySnippets: h.notify }));
vi.mock("@/i18n", () => ({ default: { t: (k: string, o?: Record<string, string>) => `${k} ${JSON.stringify(o)}` } }));
vi.mock("@/stores/layoutStore", () => ({ broadcastActiveForSession: (id: string) => h.broadcasting.has(id) }));
vi.mock("@/services/broadcast", () => ({
  broadcastTargets: () => h.targets,
  hasInputControl: (id: string) => !h.controlledElsewhere.has(id),
}));
vi.mock("@/services/terminalPaste", () => ({ pasteToSession: h.paste }));
vi.mock("@/services/local", () => ({ localStartupSettled: h.settled }));
vi.mock("@/services/sessionInput", () => ({ sendSessionInput: h.send }));
vi.mock("@/stores/sessionStore", () => ({
  encodeSessionText: (id: string, text: string) => encodeTerminalInput(text, h.sessions.find((s) => s.id === id)?.encoding),
}));

import { encodeTerminalInput } from "@/utils/terminalEncoding";
import { broadcastSnippetInject, snippetInject } from "./snippetInject";

const sent = () => h.send.mock.calls.map(([id, type, data]) => [id, type, new TextDecoder().decode(data)]);

describe("snippetInject", () => {
  beforeEach(() => {
    h.broadcasting = new Set();
    h.controlledElsewhere = new Set();
    h.targets = [];
    h.sessions = [];
    h.paste.mockClear();
    h.send.mockClear();
    h.notify.mockClear();
  });

  it.each([true, false])("a local session gets nothing before its startup command settled (execute: %s)", async (execute) => {
    let settle = () => {};
    h.settled.mockImplementationOnce(() => new Promise<boolean>((resolve) => { settle = () => resolve(true); }));
    const run = snippetInject("l1", "local", "ls", execute);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.send).not.toHaveBeenCalled();
    expect(h.paste).not.toHaveBeenCalled();
    settle();
    await run;
    expect(h.send.mock.calls.length + h.paste.mock.calls.length).toBe(1);
  });

  it.each([true, false])("a dropped startup command drops the waiting text too (execute: %s)", async (execute) => {
    h.settled.mockResolvedValueOnce(false);
    await expect(snippetInject("l1", "local", "ls", execute)).rejects.toThrow("snippets.local.startupNotRun");
    expect(h.send).not.toHaveBeenCalled();
    expect(h.paste).not.toHaveBeenCalled();
  });

  it("execute encodes the command in the session's terminal encoding", async () => {
    h.sessions = [{ id: "s1", encoding: "gbk" }];
    await snippetInject("s1", "ssh", "echo 中", true);
    expect(Array.from(h.send.mock.calls[0][2])).toEqual([...new TextEncoder().encode("echo "), 0xd6, 0xd0, 0x0a]);
  });

  it("insert pastes a multi-line snippet instead of writing raw bytes", async () => {
    await snippetInject("s1", "ssh", "echo one\necho two", false);
    expect(h.paste).toHaveBeenCalledWith("s1", "echo one\necho two");
    expect(h.send).not.toHaveBeenCalled();
  });

  it("insert works on serial sessions", async () => {
    await snippetInject("tty", "serial", "AT\r\nATI", false);
    expect(h.paste).toHaveBeenCalledWith("tty", "AT\r\nATI");
  });

  it.each(["ssh", "local", "serial"] as const)("execute on %s writes the command plus one newline", async (type) => {
    await snippetInject("s1", type, "ls -la", true);
    expect(sent()).toEqual([["s1", type, "ls -la\n"]]);
    expect(h.paste).not.toHaveBeenCalled();
  });

  it("execute keeps multi-line text verbatim", async () => {
    await snippetInject("s1", "ssh", "cd /tmp\nls", true);
    expect(sent()).toEqual([["s1", "ssh", "cd /tmp\nls\n"]]);
  });

  it("execute writes nothing while another participant holds control", async () => {
    h.controlledElsewhere.add("s1");
    await snippetInject("s1", "ssh", "rm -rf build", true);
    expect(h.send).not.toHaveBeenCalled();
  });
});

describe("broadcastSnippetInject", () => {
  beforeEach(() => {
    h.paste.mockClear();
    h.send.mockClear();
    h.broadcasting = new Set(["a", "b"]);
    h.controlledElsewhere = new Set();
    h.targets = [t("a", "ssh"), t("b", "serial")];
  });

  it("execute under broadcast reaches every target", async () => {
    await broadcastSnippetInject([t("a", "ssh")], "uptime", true);
    expect(sent()).toEqual([["a", "ssh", "uptime\n"], ["b", "serial", "uptime\n"]]);
  });

  it("insert under broadcast pastes once into the origin, whose terminal fans the input out", async () => {
    await broadcastSnippetInject([t("a", "ssh")], "uptime", false);
    expect(h.paste).toHaveBeenCalledTimes(1);
    expect(h.paste).toHaveBeenCalledWith("a", "uptime");
    expect(h.send).not.toHaveBeenCalled();
  });

  it("without broadcast only the origin is written", async () => {
    h.broadcasting = new Set();
    await broadcastSnippetInject([t("a", "ssh")], "uptime", true);
    expect(sent()).toEqual([["a", "ssh", "uptime\n"]]);
  });

  const both = [t("a", "ssh"), t("b", "serial")] as const;

  it("execute into several broadcast panes writes each pane once", async () => {
    await broadcastSnippetInject([...both], "uptime", true);
    expect(sent()).toEqual([["a", "ssh", "uptime\n"], ["b", "serial", "uptime\n"]]);
  });

  it("insert into several broadcast panes pastes once", async () => {
    await broadcastSnippetInject([...both], "uptime", false);
    expect(h.paste.mock.calls).toEqual([["a", "uptime"]]);
  });

  it("a target outside the broadcast is written alongside the broadcast panes", async () => {
    await broadcastSnippetInject([t("c", "local"), ...both], "uptime", true);
    expect(sent()).toHaveLength(3);
    expect(sent()).toEqual(expect.arrayContaining([["c", "local", "uptime\n"], ["a", "ssh", "uptime\n"], ["b", "serial", "uptime\n"]]));
  });

  it("a per-target text gives each broadcast pane its own", async () => {
    await broadcastSnippetInject([t("a", "ssh")], (x) => `echo ${x.connectionName}`, true);
    expect(sent()).toEqual([["a", "ssh", "echo a\n"], ["b", "serial", "echo b\n"]]);
  });

  it("a target someone else controls neither receives the snippet nor starts a broadcast", async () => {
    h.broadcasting = new Set(["a"]);
    h.controlledElsewhere = new Set(["a", "c"]);
    h.targets = [];
    await broadcastSnippetInject([t("a", "ssh"), t("c", "local")], "uptime", true);
    await broadcastSnippetInject([t("a", "ssh")], "uptime", false);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.paste).not.toHaveBeenCalled();
  });

  it("names a target whose startup command was dropped, while the others still get the command", async () => {
    h.notify.mockClear();
    h.settled.mockResolvedValueOnce(false);
    await broadcastSnippetInject([t("l", "local"), t("c", "ssh")], "make", true);
    expect(sent()).toEqual([["c", "ssh", "make\n"]]);
    expect(h.notify.mock.calls).toEqual([[expect.stringMatching(/^l: snippets\.local\.startupNotRun/), "warning"]]);
  });

  it("a failing target is reported at once and does not hide what else was skipped", async () => {
    let drop = () => {};
    h.settled.mockImplementationOnce(() => new Promise<boolean>((resolve) => { drop = () => resolve(false); }));
    h.send.mockRejectedValueOnce(new Error("Session not found"));
    const text = (x: Target) => (x.id === "u" ? { unknown: ["terminal.cwd"] } : "make");
    await expect(broadcastSnippetInject([t("l", "local"), t("c", "ssh"), t("u", "ssh")], text, true)).rejects.toThrow("Session not found");
    expect(h.notify.mock.calls).toEqual([[expect.stringContaining("{{terminal.cwd}}"), "warning"]]);
    drop();
    await vi.waitFor(() => expect(h.notify).toHaveBeenLastCalledWith(expect.stringMatching(/^l: snippets\.local\.startupNotRun/), "warning"));
  });

  it("skips a target missing a required value and names it, while the others still get the command", async () => {
    await broadcastSnippetInject([t("a", "ssh"), t("b", "ssh")], (x) => (x.id === "b" ? { unknown: ["terminal.cwd"] } : "make"), true);
    expect(sent()).toEqual([["a", "ssh", "make\n"]]);
    expect(h.notify).toHaveBeenCalledWith(expect.stringContaining("{{terminal.cwd}}"), "warning");
    expect(h.notify.mock.calls[0][0]).toContain('"targets":"b"');
  });
});
