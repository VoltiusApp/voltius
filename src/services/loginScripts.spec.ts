import { describe, it, expect, vi } from "vitest";
import type { LoginScript } from "@/types";
import {
  MAX_LOGIN_SCRIPTS,
  createLoginScriptEngine,
  hasUsableLoginScripts,
  isValidLoginScriptExpect,
  normalizeLoginScripts,
} from "./loginScripts";

const script = (expect: string, send: string, id = `${expect}-${send}`): LoginScript => ({ id, expect, send });

describe("isValidLoginScriptExpect", () => {
  it("accepts an empty Expect and valid regexes", () => {
    expect(isValidLoginScriptExpect("")).toBe(true);
    expect(isValidLoginScriptExpect("\\$ ")).toBe(true);
  });

  it("rejects an unbalanced pattern", () => {
    expect(isValidLoginScriptExpect("[")).toBe(false);
  });
});

describe("normalizeLoginScripts", () => {
  it("keeps only string-shaped rows with unique ids", () => {
    expect(normalizeLoginScripts([
      { id: "a", expect: "\\$ ", send: "tmux a", extra: 1 },
      { id: "a", expect: "", send: "dup" },
      { id: "b", expect: 1, send: "x" },
      null,
    ])).toEqual([{ id: "a", expect: "\\$ ", send: "tmux a" }]);
  });

  it("caps the list length", () => {
    const many = Array.from({ length: MAX_LOGIN_SCRIPTS + 5 }, (_, i) => ({ id: `id-${i}`, expect: "", send: "x" }));
    expect(normalizeLoginScripts(many)).toHaveLength(MAX_LOGIN_SCRIPTS);
  });

  it("rejects a non-list value", () => {
    expect(normalizeLoginScripts("nope")).toBeNull();
    expect(normalizeLoginScripts({})).toBeNull();
  });
});

describe("hasUsableLoginScripts", () => {
  it("counts an Expect-only row (press Enter) as usable", () => {
    expect(hasUsableLoginScripts([script("Press Enter", "")])).toBe(true);
  });

  it("ignores blank rows and rejects invalid-only lists", () => {
    expect(hasUsableLoginScripts([])).toBe(false);
    expect(hasUsableLoginScripts([script("", "")])).toBe(false);
    expect(hasUsableLoginScripts([script("[", "uptime")])).toBe(false);
    expect(hasUsableLoginScripts([script("", "tmux -u attach || tmux -u")])).toBe(true);
  });
});

describe("createLoginScriptEngine", () => {
  it("sends scripts with an empty Expect immediately on start", () => {
    const onDone = vi.fn();
    const sent: string[] = [];
    const engine = createLoginScriptEngine([script("", "tmux -u attach || tmux -u")], (t) => sent.push(t), onDone);
    expect(sent).toEqual([]);
    engine.start();
    expect(sent).toEqual(["tmux -u attach || tmux -u"]);
    expect(onDone).toHaveBeenCalledTimes(1);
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
    const onDone = vi.fn();
    const engine = createLoginScriptEngine([script("ready\\s*>", "run")], (t) => sent.push(t), onDone);
    engine.start();
    expect(onDone).not.toHaveBeenCalled();
    engine.feed("not yet ");
    expect(sent).toEqual([]);
    engine.feed("rea");
    expect(sent).toEqual([]);
    engine.feed("dy >");
    expect(sent).toEqual(["run"]);
    expect(onDone).toHaveBeenCalledTimes(1);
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

  it("sends an empty line when Send is empty", () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([
      script("Press Enter", ""),
      script("", "enable"),
    ], (t) => sent.push(t));
    expect(hasUsableLoginScripts([script("Press Enter", "")])).toBe(true);
    engine.start();
    engine.feed("Press Enter");
    expect(sent).toEqual(["", "enable"]);
  });

  it("stops the sequence at an invalid regex instead of letting later rows run", () => {
    const onDone = vi.fn();
    const sent: string[] = [];
    const engine = createLoginScriptEngine([
      script("[Password", "a"),
      script("", "secret"),
    ], (t) => sent.push(t), onDone);
    engine.start();
    expect(sent).toEqual([]);
    expect(onDone).toHaveBeenCalledTimes(1);

    const ranFirst: string[] = [];
    const second = createLoginScriptEngine([
      script("", "first"),
      script("[", "never"),
      script("", "third"),
    ], (t) => ranFirst.push(t));
    second.start();
    expect(ranFirst).toEqual(["first"]);
  });

  it("ignores a completely blank row", () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([
      script("", ""),
      script("", "uptime"),
    ], (t) => sent.push(t));
    engine.start();
    expect(sent).toEqual(["uptime"]);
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

  it("discards a long OSC/DCS sequence split across chunks without leaking its tail", () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([script("TAIL", "go")], (t) => sent.push(t));
    engine.start();
    engine.feed("\x1b]");
    engine.feed("x".repeat(5000));
    engine.feed("TAIL still inside");
    expect(sent).toEqual([]);
    engine.feed("\x1b\\TAIL");
    expect(sent).toEqual(["go"]);
  });

  it("does not send twice when start is called again", () => {
    const onSend = vi.fn();
    const engine = createLoginScriptEngine([script("", "go")], onSend);
    engine.start();
    engine.start();
    expect(onSend).toHaveBeenCalledTimes(1);
  });
});
