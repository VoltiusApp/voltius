import { describe, it, expect, vi } from "vitest";
import type { LoginScript } from "@/types";
import type { MatchLoginScript } from "./loginScriptMatch";
import {
  MAX_LOGIN_SCRIPTS,
  createLoginScriptEngine,
  hasUsableLoginScripts,
  isValidLoginScriptExpect,
  loginScriptIssue,
  normalizeLoginScripts,
  type LoginScriptStep,
} from "./loginScripts";

const script = (expect: string, send: string, id = `${expect}-${send}`): LoginScript => ({ id, expect, send });
const flush = () => new Promise((r) => setTimeout(r, 0));
const regexMatch: MatchLoginScript = async (source, text) => {
  const m = new RegExp(source).exec(text);
  return m ? { kind: "match", index: m.index, length: m[0].length } : { kind: "no-match" };
};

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
  it("keeps valid rows in order without extra fields", () => {
    expect(normalizeLoginScripts([{ id: "a", expect: "\\$ ", send: "tmux a", extra: 1 }]))
      .toEqual([{ id: "a", expect: "\\$ ", send: "tmux a" }]);
  });

  it("keeps what a row sends, and rejects a value it doesn't know", () => {
    const row = { id: "a", expect: "assword:", send: "", source: "secret" };
    expect(normalizeLoginScripts([row])).toEqual([row]);
    expect(normalizeLoginScripts([{ ...row, source: "token" }])).toBeNull();
  });

  it("rejects the whole list when any row is malformed, oversized or duplicated", () => {
    expect(normalizeLoginScripts("nope")).toBeNull();
    expect(normalizeLoginScripts({})).toBeNull();
    expect(normalizeLoginScripts([{ id: "a", expect: "", send: "x" }, null])).toBeNull();
    expect(normalizeLoginScripts([{ id: "a", expect: 1, send: "x" }])).toBeNull();
    expect(normalizeLoginScripts([{ id: "a", expect: "x".repeat(5000), send: "x" }])).toBeNull();
    expect(normalizeLoginScripts([{ id: "a", expect: "", send: "x" }, { id: "a", expect: "", send: "y" }])).toBeNull();
  });

  it("rejects a list longer than the limit", () => {
    const many = Array.from({ length: MAX_LOGIN_SCRIPTS + 1 }, (_, i) => ({ id: `id-${i}`, expect: "", send: "x" }));
    expect(normalizeLoginScripts(many)).toBeNull();
  });
});

describe("loginScriptIssue", () => {
  it("wants a text to wait for before a password, but not before a user name", () => {
    const row = { id: "a", expect: " ", send: "" };
    expect(loginScriptIssue({ ...row, source: "password" })).toBe("needsExpect");
    expect(loginScriptIssue({ ...row, source: "secret" })).toBe("needsExpect");
    expect(loginScriptIssue({ ...row, source: "username" })).toBeNull();
    expect(loginScriptIssue({ ...row, expect: "assword:", source: "secret" })).toBeNull();
    expect(loginScriptIssue({ ...row, expect: "[", source: "secret" })).toBe("regex");
  });
});

describe("saved values in the engine", () => {
  const run = async (steps: LoginScriptStep[]) => {
    const sent: string[] = [];
    const done = vi.fn();
    const engine = createLoginScriptEngine(steps, (text) => sent.push(text), done, regexMatch);
    engine.feed("Username: Password: ");
    engine.start();
    await flush();
    return { sent, done };
  };

  it("stops at a missing value instead of pressing Enter", async () => {
    const { sent, done } = await run([script("sername:", "admin"), { ...script("assword:", ""), source: "password", missing: true }, script("", "after")]);
    expect(sent).toEqual(["admin"]);
    expect(done).toHaveBeenCalledWith("missing");
  });

  it("can press Enter alone, without waiting for text", async () => {
    expect((await run([{ ...script("", ""), source: "enter" }])).sent).toEqual([""]);
  });

  it("never sends a password it didn't wait for", async () => {
    const { sent, done } = await run([{ ...script("", "pw"), source: "password" }]);
    expect(sent).toEqual([]);
    expect(done).toHaveBeenCalledWith("invalid");
  });
});

describe("hasUsableLoginScripts", () => {
  it("counts an Expect-only row (press Enter) as usable", () => {
    expect(hasUsableLoginScripts([script("Press Enter", "")])).toBe(true);
  });

  it("ignores blank rows and keeps an invalid row armed so it can report the error", () => {
    expect(hasUsableLoginScripts([])).toBe(false);
    expect(hasUsableLoginScripts([script("", "")])).toBe(false);
    expect(hasUsableLoginScripts([{ ...script("", ""), source: "username" }])).toBe(true);
    expect(hasUsableLoginScripts([script("[", "uptime")])).toBe(true);
    expect(hasUsableLoginScripts([script("", "tmux -u attach || tmux -u")])).toBe(true);
  });
});

describe("createLoginScriptEngine", () => {
  it("sends scripts with an empty Expect immediately on start", () => {
    const onDone = vi.fn();
    const sent: string[] = [];
    const engine = createLoginScriptEngine([script("", "tmux -u attach || tmux -u")], (t) => sent.push(t), onDone, regexMatch);
    expect(sent).toEqual([]);
    engine.start();
    expect(sent).toEqual(["tmux -u attach || tmux -u"]);
    expect(onDone).toHaveBeenCalledWith("done");
  });

  it("buffers output before start and matches it once started", async () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([script("\\$ ", "export PS1='$ '")], (t) => sent.push(t), undefined, regexMatch);
    engine.feed("motd\r\nuser@host:~$ ");
    expect(sent).toEqual([]);
    engine.start();
    await flush();
    expect(sent).toEqual(["export PS1='$ '"]);
  });

  it("waits for an Expect regex split across chunks", async () => {
    const sent: string[] = [];
    const onDone = vi.fn();
    const engine = createLoginScriptEngine([script("ready\\s*>", "run")], (t) => sent.push(t), onDone, regexMatch);
    engine.start();
    await flush();
    expect(onDone).not.toHaveBeenCalled();
    engine.feed("not yet ");
    await flush();
    expect(sent).toEqual([]);
    engine.feed("rea");
    await flush();
    expect(sent).toEqual([]);
    engine.feed("dy >");
    await flush();
    expect(sent).toEqual(["run"]);
    expect(onDone).toHaveBeenCalledWith("done");
  });

  it("is case-sensitive", async () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([script("READY", "run")], (t) => sent.push(t), undefined, regexMatch);
    engine.start();
    engine.feed("ready");
    await flush();
    expect(sent).toEqual([]);
  });

  it("runs scripts in order and consumes matched output", async () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([
      script("one", "first"),
      script("", "second"),
      script("one", "third"),
    ], (t) => sent.push(t), undefined, regexMatch);
    engine.start();
    engine.feed("one");
    await flush();
    expect(sent).toEqual(["first", "second"]);
    engine.feed("one again");
    await flush();
    expect(sent).toEqual(["first", "second", "third"]);
  });

  it("sends an empty line when Send is empty", async () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([
      script("Press Enter", ""),
      script("", "enable"),
    ], (t) => sent.push(t), undefined, regexMatch);
    expect(hasUsableLoginScripts([script("Press Enter", "")])).toBe(true);
    engine.start();
    engine.feed("Press Enter");
    await flush();
    expect(sent).toEqual(["", "enable"]);
  });

  it("stops the sequence at an invalid regex instead of letting later rows run", () => {
    const onDone = vi.fn();
    const sent: string[] = [];
    const engine = createLoginScriptEngine([
      script("[Password", "a"),
      script("", "secret"),
    ], (t) => sent.push(t), onDone, regexMatch);
    engine.start();
    expect(sent).toEqual([]);
    expect(onDone).toHaveBeenCalledWith("invalid");

    const ranFirst: string[] = [];
    const second = createLoginScriptEngine([
      script("", "first"),
      script("[", "never"),
      script("", "third"),
    ], (t) => ranFirst.push(t), undefined, regexMatch);
    second.start();
    expect(ranFirst).toEqual(["first"]);
  });

  it("stops the sequence when a pattern exceeds the worker time limit", async () => {
    const onDone = vi.fn();
    const sent: string[] = [];
    const slow: MatchLoginScript = async () => ({ kind: "timeout" });
    const engine = createLoginScriptEngine([script("([\\s\\S]*password: $)", "secret")], (t) => sent.push(t), onDone, slow);
    engine.start();
    engine.feed("password: ");
    await flush();
    expect(sent).toEqual([]);
    expect(onDone).toHaveBeenCalledWith("timeout");
  });

  it("ignores a completely blank row", () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([
      script("", ""),
      script("", "uptime"),
    ], (t) => sent.push(t), undefined, regexMatch);
    engine.start();
    expect(sent).toEqual(["uptime"]);
  });

  it("strips ANSI sequences, including ones split across chunks", async () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([script("PROMPT>", "go")], (t) => sent.push(t), undefined, regexMatch);
    engine.start();
    engine.feed("\x1b[32mPRO");
    await flush();
    engine.feed("MPT\x1b[0m> ");
    await flush();
    expect(sent).toEqual(["go"]);
  });

  it("strips OSC sequences and carriage returns", async () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([script("hello", "go")], (t) => sent.push(t), undefined, regexMatch);
    engine.start();
    engine.feed("\x1b]0;title\x07hel");
    await flush();
    engine.feed("lo\r\n");
    await flush();
    expect(sent).toEqual(["go"]);
  });

  it("discards a long OSC/DCS sequence split across chunks without leaking its tail", async () => {
    const sent: string[] = [];
    const engine = createLoginScriptEngine([script("TAIL", "go")], (t) => sent.push(t), undefined, regexMatch);
    engine.start();
    engine.feed("\x1b]");
    engine.feed("x".repeat(5000));
    engine.feed("TAIL still inside");
    await flush();
    expect(sent).toEqual([]);
    engine.feed("\x1b\\TAIL");
    await flush();
    expect(sent).toEqual(["go"]);
  });

  it("keeps remaining output when the buffer is trimmed during an async match", async () => {
    const sent: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let first = true;
    const slowMatch: MatchLoginScript = async (source, text) => {
      const m = new RegExp(source).exec(text);
      if (first) {
        first = false;
        await gate;
      }
      return m ? { kind: "match", index: m.index, length: m[0].length } : { kind: "no-match" };
    };
    const engine = createLoginScriptEngine([
      script("login: $", "first"),
      script("NEXT> ", "second"),
    ], (t) => sent.push(t), undefined, slowMatch);
    engine.feed("x".repeat(60000) + "login: ");
    engine.start();
    await flush();
    engine.feed("NEXT> " + "y".repeat(30000));
    release();
    await flush();
    await flush();
    expect(sent).toEqual(["first", "second"]);
  });

  it("does not send twice when start is called again", () => {
    const onSend = vi.fn();
    const engine = createLoginScriptEngine([script("", "go")], onSend, undefined, regexMatch);
    engine.start();
    engine.start();
    expect(onSend).toHaveBeenCalledTimes(1);
  });
});
