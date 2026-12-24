import type { LoginScript } from "@/types";

export const MAX_LOGIN_SCRIPTS = 100;
export const MAX_LOGIN_SCRIPT_FIELD_LENGTH = 4096;

/** Rebuilds a login-script list from untrusted data (peer sync, CLI, import); null when not a list. */
export function normalizeLoginScripts(raw: unknown): LoginScript[] | null {
  if (!Array.isArray(raw)) return null;
  const out: LoginScript[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_LOGIN_SCRIPTS) break;
    if (!item || typeof item !== "object") continue;
    const { id, expect, send } = item as Record<string, unknown>;
    if (typeof id !== "string" || typeof expect !== "string" || typeof send !== "string") continue;
    if (!id || id.length > MAX_LOGIN_SCRIPT_FIELD_LENGTH || expect.length > MAX_LOGIN_SCRIPT_FIELD_LENGTH || send.length > MAX_LOGIN_SCRIPT_FIELD_LENGTH) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, expect, send });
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

interface CompiledScript {
  regex: RegExp | null;
  send: string;
  invalid: boolean;
}

const isBlankRow = (script: LoginScript) => script.expect === "" && script.send === "";

/** Keeps rows in order; invalid rows stay as a barrier so later scripts never jump ahead. */
function compileLoginScripts(scripts: LoginScript[]): CompiledScript[] {
  const out: CompiledScript[] = [];
  for (const script of scripts) {
    if (isBlankRow(script)) continue;
    if (!script.expect) {
      out.push({ regex: null, send: script.send, invalid: false });
      continue;
    }
    try {
      out.push({ regex: new RegExp(script.expect), send: script.send, invalid: false });
    } catch {
      out.push({ regex: null, send: script.send, invalid: true });
    }
  }
  return out;
}

export function hasUsableLoginScripts(scripts: LoginScript[]): boolean {
  return compileLoginScripts(scripts).some((script) => !script.invalid);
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

export interface LoginScriptEngine {
  /** Begin matching against what has already been buffered. */
  start(): void;
  feed(text: string): void;
}

/** Runs scripts in order: an empty Expect sends at once; otherwise the next chunk(s) of
 *  output must match the Expect regex before its Send is emitted. An invalid row stops
 *  the sequence. `onDone` fires once when nothing more will run. */
export function createLoginScriptEngine(
  scripts: LoginScript[],
  onSend: (text: string) => void,
  onDone?: () => void,
): LoginScriptEngine {
  const compiled = compileLoginScripts(scripts);
  const filter = createTerminalTextFilter();
  let buffer = "";
  let index = 0;
  let started = false;
  let done = false;

  const finish = () => {
    if (done) return;
    done = true;
    onDone?.();
  };

  const append = (text: string) => {
    buffer += text;
    if (buffer.length > MAX_OUTPUT_BUFFER) buffer = buffer.slice(buffer.length - MAX_OUTPUT_BUFFER);
  };

  const process = () => {
    if (!started || done) return;
    while (index < compiled.length) {
      const script = compiled[index];
      if (script.invalid) {
        finish();
        return;
      }
      if (!script.regex) {
        index++;
        onSend(script.send);
        continue;
      }
      const match = script.regex.exec(buffer);
      if (!match) break;
      buffer = buffer.slice(match.index + match[0].length);
      index++;
      onSend(script.send);
    }
    if (index >= compiled.length) finish();
  };

  return {
    start() {
      if (started) return;
      started = true;
      process();
    },
    feed(text: string) {
      if (done) return;
      append(filter(text));
      process();
    },
  };
}
