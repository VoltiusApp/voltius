// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  outputs: new Map<string, (data: Uint8Array) => void>(),
  unlisten: vi.fn(),
  inject: vi.fn(async (_sessionId: string, _type: string, _text: string, _execute: boolean) => {}),
}));

vi.mock("@/services/sessionInput", () => ({
  onSessionOutput: vi.fn(async (sessionId: string, _type: string, cb: (data: Uint8Array) => void) => {
    h.outputs.set(sessionId, cb);
    return h.unlisten;
  }),
}));
vi.mock("@/services/snippetInject", () => ({ snippetInject: h.inject }));

import { LOGIN_SCRIPT_TIMEOUT_MS, armLoginScriptRun } from "./loginScriptRun";

const encoder = new TextEncoder();
const emit = (sessionId: string, text: string) => h.outputs.get(sessionId)?.(encoder.encode(text));

beforeEach(() => {
  h.outputs.clear();
  h.unlisten.mockClear();
  h.inject.mockClear();
});

describe("armLoginScriptRun", () => {
  it("subscribes before start and sends once matched", async () => {
    const run = await armLoginScriptRun("s1", [{ id: "1", expect: "\\$ ", send: "tmux a" }], undefined);
    emit("s1", "welcome\r\n$ ");
    expect(h.inject).not.toHaveBeenCalled();
    run.start();
    await vi.waitFor(() => expect(h.inject).toHaveBeenCalledWith("s1", "ssh", "tmux a", true));
  });

  it("decodes non-UTF-8 output before matching", async () => {
    const gbk = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3, 0x3e]); // "你好>"
    const run = await armLoginScriptRun("s2", [{ id: "1", expect: "你好>", send: "go" }], "gbk");
    run.start();
    h.outputs.get("s2")?.(gbk);
    await vi.waitFor(() => expect(h.inject).toHaveBeenCalledWith("s2", "ssh", "go", true));
  });

  it("sends empty-Expect scripts on start without waiting for output", async () => {
    const run = await armLoginScriptRun("s3", [{ id: "1", expect: "", send: "uptime" }], undefined);
    run.start();
    await vi.waitFor(() => expect(h.inject).toHaveBeenCalledTimes(1));
  });

  it("cancel unsubscribes and stops further sends", async () => {
    const run = await armLoginScriptRun("s4", [{ id: "1", expect: "\\$ ", send: "tmux a" }], undefined);
    run.start();
    run.cancel();
    expect(h.unlisten).toHaveBeenCalledTimes(1);
    emit("s4", "$ ");
    await Promise.resolve();
    expect(h.inject).not.toHaveBeenCalled();
  });


  it("unsubscribes as soon as the last script has run", async () => {
    const run = await armLoginScriptRun("s6", [{ id: "1", expect: "", send: "uptime" }], undefined);
    run.start();
    await vi.waitFor(() => expect(h.inject).toHaveBeenCalledTimes(1));
    expect(h.unlisten).toHaveBeenCalledTimes(1);
  });

  it("disarms an unmatched Expect after the timeout", async () => {
    vi.useFakeTimers();
    try {
      const run = await armLoginScriptRun("s7", [{ id: "1", expect: "assword:", send: "secret" }], undefined);
      run.start();
      vi.advanceTimersByTime(LOGIN_SCRIPT_TIMEOUT_MS);
      expect(h.unlisten).toHaveBeenCalledTimes(1);
      emit("s7", "[sudo] password for user:");
      await Promise.resolve();
      expect(h.inject).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancel stops sends that were already queued", async () => {
    const run = await armLoginScriptRun("s8", [
      { id: "1", expect: "", send: "first" },
      { id: "2", expect: "", send: "second" },
    ], undefined);
    run.start();
    run.cancel();
    await Promise.resolve();
    await Promise.resolve();
    expect(h.inject).not.toHaveBeenCalled();
  });

  it("cancel before start prevents buffered output from triggering", async () => {
    const run = await armLoginScriptRun("s5", [{ id: "1", expect: "\\$ ", send: "tmux a" }], undefined);
    emit("s5", "$ ");
    run.cancel();
    run.start();
    await Promise.resolve();
    expect(h.inject).not.toHaveBeenCalled();
  });
});
