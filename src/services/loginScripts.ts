import type { Connection, LoginScript, LoginScriptSource } from "@/types";
import { matchLoginScript, type MatchLoginScript } from "@/services/loginScriptMatch";

export const MAX_LOGIN_SCRIPTS = 100;
export const MAX_LOGIN_SCRIPT_FIELD_LENGTH = 4096;

/** A script ready to run: `send` holds the saved value, or `missing` says there is none. */
export type LoginScriptStep = LoginScript & { missing?: boolean };

/** Rebuilds a login-script list from untrusted data (peer sync, CLI, import, team hosts).
 *  Returns null when anything is wrong, rather than dropping a row and shifting later rows up. */
export function normalizeLoginScripts(raw: unknown): LoginScript[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_LOGIN_SCRIPTS) return null;
  const out: LoginScript[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") return null;
    const { id, expect, send, source } = item as Record<string, unknown>;
    if (typeof id !== "string" || typeof expect !== "string" || typeof send !== "string") return null;
    if (!id || id.length > MAX_LOGIN_SCRIPT_FIELD_LENGTH || expect.length > MAX_LOGIN_SCRIPT_FIELD_LENGTH || send.length > MAX_LOGIN_SCRIPT_FIELD_LENGTH) return null;
    // One this version doesn't know stays, so the run stops there and says so.
    if (source != null && typeof source !== "string") return null;
    if (seen.has(id)) return null;
    seen.add(id);
    out.push({ id, expect, send, ...(source ? { source: source as LoginScriptSource } : {}) });
  }
  return out;
}

/** Case-sensitive regular expression check for an Expect field (empty means "send now"). */
export function isValidLoginScriptExpect(expect: string): boolean {
  if (!expect) return true;
  try {
    new RegExp(expect);
    return true;
  } catch {
    return false;
  }
}

/** Why a script can't run. A password sent without waiting, also after a pattern that matches nothing
 *  at all such as `.*`, would show up at whatever is on screen, such as a shell prompt. */
export function loginScriptIssue({ expect, source }: LoginScript): "regex" | "needsExpect" | null {
  if (!isValidLoginScriptExpect(expect)) return "regex";
  const isPassword = source === "password" || source === "secret";
  return isPassword && (!expect.trim() || new RegExp(expect).test("")) ? "needsExpect" : null;
}

interface CompiledScript {
  expect: string;
  send: string;
  invalid: boolean;
  missing: boolean;
}

export const isBlankLoginScript = (script: LoginScript) => script.expect === "" && script.send === "" && !script.source;

/** Keeps rows in order; invalid rows stay as a barrier so later scripts never jump ahead. */
function compileLoginScripts(scripts: LoginScriptStep[]): CompiledScript[] {
  const out: CompiledScript[] = [];
  for (const script of scripts) {
    if (isBlankLoginScript(script)) continue;
    out.push({
      expect: script.expect,
      send: script.send,
      invalid: loginScriptIssue(script) !== null,
      missing: !!script.missing,
    });
  }
  return out;
}

export function hasUsableLoginScripts(scripts: LoginScript[]): boolean {
  return compileLoginScripts(scripts).length > 0;
}

type LoginScriptFields = Pick<Connection, "login_scripts" | "login_steps">;

/** The answers saved on a host, as they are. With both fields set, by edits on two devices, `login_steps`
 *  wins: an answer that sends a saved value is never replaced by a list written without knowing of it. */
export const savedLoginScripts = (connection: LoginScriptFields | undefined): LoginScript[] =>
  connection?.login_steps ?? connection?.login_scripts ?? [];

/** The fields to save answers in. One with a `source` moves the whole list to `login_steps`: 0.100 and older
 *  keep that field without running it, while in `login_scripts` they would drop the source, press Enter at
 *  the password prompt and sync the list back without it. */
export function loginScriptFields(scripts: LoginScript[]): LoginScriptFields {
  const filled = scripts.filter((s) => !isBlankLoginScript(s));
  if (filled.length === 0) return { login_scripts: undefined, login_steps: undefined };
  return filled.some((s) => s.source)
    ? { login_scripts: undefined, login_steps: filled }
    : { login_scripts: filled, login_steps: undefined };
}

/** The answers a host runs after connecting; empty when it has none, or when they are damaged. */
export function loginScriptsOf(connection: LoginScriptFields): LoginScript[] {
  const scripts = normalizeLoginScripts(savedLoginScripts(connection)) ?? [];
  return hasUsableLoginScripts(scripts) ? scripts : [];
}

const MAX_OUTPUT_BUFFER = 64 * 1024;

type EscapeState = "normal" | "esc" | "csi" | "osc" | "osc-esc" | "charset";

/** Streaming terminal-control stripper. Escape state persists across chunks, so a
 *  long OSC/DCS sequence is discarded without buffering it or leaking its tail as text. */
function createTerminalTextFilter(): (chunk: string) => string {
  let state: EscapeState = "normal";
  return (chunk: string) => {
    let out = "";
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];
      const code = chunk.charCodeAt(i);
      switch (state) {
        case "normal":
          if (code === 0x1b) state = "esc";
          else if (code === 0x0d || code === 0x07 || code === 0x08) continue;
          else out += ch;
          break;
        case "esc":
          if (ch === "[") state = "csi";
          else if (ch === "]" || ch === "P" || ch === "_" || ch === "^") state = "osc";
          else if (ch === "(" || ch === ")") state = "charset";
          else state = "normal";
          break;
        case "csi":
          if (code >= 0x40 && code <= 0x7e) state = "normal";
          break;
        case "osc":
          if (ch === "\x07") state = "normal";
          else if (code === 0x1b) state = "osc-esc";
          break;
        case "osc-esc":
          state = ch === "\\" ? "normal" : "osc";
          break;
        case "charset":
          state = "normal";
          break;
      }
    }
    return out;
  };
}

export type LoginScriptStopReason = "done" | "invalid" | "missing" | "timeout";

export interface LoginScriptEngine {
  /** Begin matching against what has already been buffered. */
  start(): void;
  feed(text: string): void;
  /** Stop without reporting a reason (used when the session goes away). */
  stop(): void;
}

/** Runs scripts in order: an empty Expect sends at once; otherwise the next chunk(s) of
 *  output must match the Expect regex (off the UI thread) before its Send is emitted.
 *  An invalid row, a saved value that is missing or a regex that exceeds the time limit stops the sequence. */
export function createLoginScriptEngine(
  scripts: LoginScriptStep[],
  onSend: (text: string) => void,
  onDone?: (reason: LoginScriptStopReason) => void,
  match: MatchLoginScript = matchLoginScript,
): LoginScriptEngine {
  const compiled = compileLoginScripts(scripts);
  const filter = createTerminalTextFilter();
  let buffer = "";
  let trimmed = 0;
  let index = 0;
  let started = false;
  let done = false;
  let processing = false;
  let queued = false;

  const finish = (reason: LoginScriptStopReason) => {
    if (done) return;
    done = true;
    onDone?.(reason);
  };

  const append = (text: string) => {
    buffer += text;
    if (buffer.length > MAX_OUTPUT_BUFFER) {
      const cut = buffer.length - MAX_OUTPUT_BUFFER;
      buffer = buffer.slice(cut);
      trimmed += cut;
    }
  };

  const process = async () => {
    if (!started || done || processing) return;
    processing = true;
    queued = false;
    try {
      while (index < compiled.length && !done) {
        const script = compiled[index];
        if (script.invalid || script.missing) {
          finish(script.invalid ? "invalid" : "missing");
          return;
        }
        if (!script.expect) {
          index++;
          onSend(script.send);
          continue;
        }
        const startTrimmed = trimmed;
        const outcome = await match(script.expect, buffer);
        if (done) return;
        if (outcome.kind === "timeout") {
          finish("timeout");
          return;
        }
        if (outcome.kind === "no-match") break;
        // A match answered against a buffer that was trimmed during the await still
        // refers to that older text; shift it, or retry if the match was trimmed away.
        const offset = outcome.index - (trimmed - startTrimmed);
        if (offset < 0) {
          queued = true;
          break;
        }
        buffer = buffer.slice(offset + outcome.length);
        index++;
        onSend(script.send);
      }
      if (index >= compiled.length) finish("done");
    } finally {
      processing = false;
      if (!done && queued) void process();
    }
  };

  return {
    start() {
      if (started) return;
      started = true;
      queued = true;
      void process();
    },
    feed(text: string) {
      if (done) return;
      append(filter(text));
      queued = true;
      if (started) void process();
    },
    stop() {
      done = true;
    },
  };
}
