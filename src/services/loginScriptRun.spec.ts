// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  outputs: new Map<string, (data: Uint8Array) => void>(),
  unlisten: vi.fn(),
  listenedTo: [] as string[],
  typeText: vi.fn(async (_target: { id: string; type: string }, _text: string, _enter: boolean) => true),
  toast: vi.fn(),
  match: vi.fn(async (source: string, text: string): Promise<
    { kind: "match"; index: number; length: number } | { kind: "no-match" } | { kind: "timeout" }
  > => {
    const m = new RegExp(source).exec(text);
    return m ? { kind: "match", index: m.index, length: m[0].length } : { kind: "no-match" };
  }),
}));

vi.mock("@/services/sessionInput", () => ({
  onSessionOutput: vi.fn(async (sessionId: string, type: string, cb: (data: Uint8Array) => void) => {
    h.outputs.set(sessionId, cb);
    h.listenedTo.push(type);
    return h.unlisten;
  }),
}));
vi.mock("@/services/typeText", () => ({ typeText: h.typeText }));
vi.mock("@/services/loginScriptMatch", () => ({
  matchLoginScript: (source: string, text: string) => h.match(source, text),
}));
vi.mock("@/services/appToast", () => ({ appToast: h.toast }));

import type { TerminalSession } from "@/types";
import { LOGIN_SCRIPT_TIMEOUT_MS, armLoginScriptRun } from "./loginScriptRun";

const encoder = new TextEncoder();
const emit = (sessionId: string, text: string) => h.outputs.get(sessionId)?.(encoder.encode(text));
const arm = (id: string, scripts: Parameters<typeof armLoginScriptRun>[1], encoding?: string, type: TerminalSession["type"] = "ssh") =>
  armLoginScriptRun({ id, type }, scripts, encoding, "box");

beforeEach(() => {
  h.outputs.clear();
  h.unlisten.mockClear();
  h.typeText.mockClear();
  h.toast.mockClear();
  h.match.mockClear();
});

describe("armLoginScriptRun", () => {
  it.each(["telnet", "serial"] as const)("listens to and answers a %s session on its own transport", async (type) => {
    h.listenedTo.length = 0;
    const run = await arm("t1", [{ id: "1", expect: "Username:", send: "ops" }], undefined, type);
    run.start();
    emit("t1", "Username:");
    await vi.waitFor(() => expect(h.typeText).toHaveBeenCalledWith({ id: "t1", type }, "ops", true));
    expect(h.listenedTo).toEqual([type]);
  });

  it("subscribes before start and sends once matched", async () => {
    const run = await arm("s1", [{ id: "1", expect: "\\$ ", send: "tmux a" }]);
    emit("s1", "welcome\r\n$ ");
    expect(h.typeText).not.toHaveBeenCalled();
    run.start();
    await vi.waitFor(() => expect(h.typeText).toHaveBeenCalledWith({ id: "s1", type: "ssh" }, "tmux a", true));
  });

  it("decodes non-UTF-8 output before matching", async () => {
    const gbk = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3, 0x3e]); // "你好>"
    const run = await arm("s2", [{ id: "1", expect: "你好>", send: "go" }], "gbk");
    run.start();
    h.outputs.get("s2")?.(gbk);
    await vi.waitFor(() => expect(h.typeText).toHaveBeenCalledWith({ id: "s2", type: "ssh" }, "go", true));
  });

  it("sends empty-Expect scripts on start without waiting for output", async () => {
    const run = await arm("s3", [{ id: "1", expect: "", send: "uptime" }]);
    run.start();
    await vi.waitFor(() => expect(h.typeText).toHaveBeenCalledTimes(1));
  });

  it("cancel unsubscribes and stops further sends", async () => {
    const run = await arm("s4", [{ id: "1", expect: "\\$ ", send: "tmux a" }]);
    run.start();
    run.cancel();
    expect(h.unlisten).toHaveBeenCalledTimes(1);
    emit("s4", "$ ");
    await Promise.resolve();
    expect(h.typeText).not.toHaveBeenCalled();
  });

  it("unsubscribes as soon as the last script has run", async () => {
    const run = await arm("s6", [{ id: "1", expect: "", send: "uptime" }]);
    run.start();
    await vi.waitFor(() => expect(h.typeText).toHaveBeenCalledTimes(1));
    expect(h.unlisten).toHaveBeenCalledTimes(1);
    expect(h.toast).not.toHaveBeenCalled();
  });

  it("disarms an unmatched Expect after the timeout and warns the user", async () => {
    vi.useFakeTimers();
    try {
      const run = await arm("s7", [{ id: "1", expect: "assword:", send: "secret" }]);
      run.start();
      vi.advanceTimersByTime(LOGIN_SCRIPT_TIMEOUT_MS);
      expect(h.unlisten).toHaveBeenCalledTimes(1);
      expect(h.toast).toHaveBeenCalledWith("warning", expect.stringContaining("box"));
      emit("s7", "[sudo] password for user:");
      await Promise.resolve();
      expect(h.typeText).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops and warns the user when a pattern is invalid", async () => {
    const run = await arm("s9", [{ id: "1", expect: "[", send: "secret" }]);
    run.start();
    expect(h.toast).toHaveBeenCalledWith("error", expect.stringContaining("box"));
    expect(h.unlisten).toHaveBeenCalledTimes(1);
    expect(h.typeText).not.toHaveBeenCalled();
  });

  it("stops and warns the user when the worker times out", async () => {
    h.match.mockResolvedValueOnce({ kind: "timeout" });
    const run = await arm("s10", [{ id: "1", expect: "slow", send: "secret" }]);
    run.start();
    emit("s10", "aaaa");
    await vi.waitFor(() => expect(h.toast).toHaveBeenCalledWith("warning", expect.stringContaining("box")));
    expect(h.typeText).not.toHaveBeenCalled();
  });

  it("cancel stops sends that were already queued", async () => {
    const run = await arm("s8", [
      { id: "1", expect: "", send: "first" },
      { id: "2", expect: "", send: "second" },
    ]);
    run.start();
    run.cancel();
    await Promise.resolve();
    await Promise.resolve();
    expect(h.typeText).not.toHaveBeenCalled();
  });

  it("cancel before start prevents buffered output from triggering", async () => {
    const run = await arm("s5", [{ id: "1", expect: "\\$ ", send: "tmux a" }]);
    emit("s5", "$ ");
    run.cancel();
    run.start();
    await Promise.resolve();
    expect(h.typeText).not.toHaveBeenCalled();
  });
});
