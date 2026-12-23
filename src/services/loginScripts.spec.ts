import { describe, it, expect, vi } from "vitest";
import type { LoginScript } from "@/types";
import {
  createLoginScriptEngine,
  hasUsableLoginScripts,
  isValidLoginScriptExpect,
} from "./loginScripts";

const script = (expect: string, send: string, id = send): LoginScript => ({ id, expect, send });

describe("isValidLoginScriptExpect", () => {
  it("accepts an empty Expect and valid regexes", () => {
    expect(isValidLoginScriptExpect("")).toBe(true);
    expect(isValidLoginScriptExpect("[$#] $")).toBe(true);
  });

  it("rejects an unbalanced pattern", () => {
    expect(isValidLoginScriptExpect("[")).toBe(false);
  });
});

describe("hasUsableLoginScripts", () => {
  it("needs at least one non-empty command with a valid regex", () => {
    expect(hasUsableLoginScripts([])).toBe(false);
    expect(hasUsableLoginScripts([script("$ ", "   ")])).toBe(false);
    expect(hasUsableLoginScripts([script("[", "uptime")])).toBe(false);
    expect(hasUsableLoginScripts([script("", "tmux -u attach || tmux -u")])).toBe(true);
  });
});

describe("createLoginScriptEngine", () => {
  it("sends scripts with an empty Expect immediately on start", () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([script("", "tmux -u attach || tmux -u")], (t) => sent.push(t));
    expect(sent).toEqual([]);
    engine.start();
    expect(sent).toEqual(["tmux -u attach || tmux -u"]);
  });

  it("buffers output before start and matches it once started", () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([script("\\$ ", "export PS1='$ '")], (t) => sent.push(t));
    engine.feed("motd\r\nuser@host:~$ ");
    expect(sent).toEqual([]);
    engine.start();
    expect(sent).toEqual(["export PS1='$ '"]);
  });

  it("waits for an Expect regex split across chunks", () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([script("ready\\s*>", "run")], (t) => sent.push(t));
    engine.start();
    engine.feed("not yet ");
    expect(sent).toEqual([]);
    engine.feed("rea");
    expect(sent).toEqual([]);
    engine.feed("dy >");
    expect(sent).toEqual(["run"]);
  });

  it("is case-sensitive", () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([script("READY", "run")], (t) => sent.push(t));
    engine.start();
    engine.feed("ready");
    expect(sent).toEqual([]);
  });

  it("runs scripts in order and consumes matched output", () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([
      script("one", "first"),
      script("", "second"),
      script("one", "third"),
    ], (t) => sent.push(t));
    engine.start();
    engine.feed("one");
    expect(sent).toEqual(["first", "second"]);
    engine.feed("one again");
    expect(sent).toEqual(["first", "second", "third"]);
  });

  it("strips ANSI sequences, including ones split across chunks", () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([script("PROMPT>", "go")], (t) => sent.push(t));
    engine.start();
    engine.feed("\x1b[32mPRO");
    engine.feed("MPT\x1b[0m> ");
    expect(sent).toEqual(["go"]);
  });

  it("strips OSC sequences and carriage returns", () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([script("hello", "go")], (t) => sent.push(t));
    engine.start();
    engine.feed("\x1b]0;title\x07hel");
    engine.feed("lo\r\n");
    expect(sent).toEqual(["go"]);
  });

  it("skips invalid regexes and empty commands", () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([
      script("[", "never"),
      script("", ""),
      script("\\$ ", "uptime"),
    ], (t) => sent.push(t));
    engine.start();
    engine.feed("$ ");
    expect(sent).toEqual(["uptime"]);
  });

  it("does not send twice when start is called again", () => {
    const onSend = vi.fn();
    const engine = createLoginScriptEngine([script("", "go")], onSend);
    engine.start();
    engine.start();
    expect(onSend).toHaveBeenCalledTimes(1);
  });
});
