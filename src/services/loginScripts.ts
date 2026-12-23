import type { LoginScript } from "@/types";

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
}

/** Drops rows with no command or an invalid regex; order is preserved. */
function compileLoginScripts(scripts: LoginScript[]): CompiledScript[] {
  const out: CompiledScript[] = [];
  for (const script of scripts) {
    if (!script.send.trim()) continue;
    if (!script.expect) {
      out.push({ regex: null, send: script.send });
      continue;
    }
    try {
      out.push({ regex: new RegExp(script.expect), send: script.send });
    } catch {
      // Invalid regexes are flagged in the form; at run time they simply do nothing.
    }
  }
  return out;
}

export function hasUsableLoginScripts(scripts: LoginScript[]): boolean {
  return compileLoginScripts(scripts).length > 0;
}

const MAX_OUTPUT_BUFFER = 64 * 1024;

/** Removes terminal control sequences from a chunked output stream, holding an incomplete
 *  escape sequence until its tail arrives in the next chunk. */
function createTerminalTextFilter(): (chunk: string) => string {
  let carry = "";
  return (chunk: string) => {
    const text = carry + chunk;
    carry = "";
    let out = "";
    let i = 0;
    while (i < text.length) {
      const code = text.charCodeAt(i);
      if (code === 0x1b) {
        if (i + 1 >= text.length) {
          carry = text.slice(i);
          break;
        }
        const next = text[i + 1];
        if (next === "[") {
          let j = i + 2;
          while (j < text.length && !(text.charCodeAt(j) >= 0x40 && text.charCodeAt(j) <= 0x7e)) j++;
          if (j >= text.length) {
            carry = text.slice(i);
            break;
          }
          i = j + 1;
          continue;
        }
        if (next === "]" || next === "P" || next === "_" || next === "^") {
          let j = i + 2;
          let end = -1;
          while (j < text.length) {
            if (text[j] === "\x07") {
              end = j + 1;
              break;
            }
            if (text[j] === "\x1b" && text[j + 1] === "\\") {
              end = j + 2;
              break;
            }
            j++;
          }
          if (end < 0) {
            carry = text.slice(i);
            break;
          }
          i = end;
          continue;
        }
        if ((next === "(" || next === ")") && i + 2 >= text.length) {
          carry = text.slice(i);
          break;
        }
        i += next === "(" || next === ")" ? 3 : 2;
        continue;
      }
      if (code === 0x0d || code === 0x07 || code === 0x08) {
        i++;
        continue;
      }
      out += text[i++];
    }
    if (carry.length > 1024) carry = "";
    return out;
  };
}

export interface LoginScriptEngine {
  /** Begin matching against what has already been buffered. */
  start(): void;
  feed(text: string): void;
}

/** Runs scripts in order: an empty Expect sends at once; otherwise the next chunk(s) of
 *  output must match the Expect regex before its Send is emitted. */
export function createLoginScriptEngine(
  scripts: LoginScript[],
  onSend: (text: string) => void,
): LoginScriptEngine {
  const compiled = compileLoginScripts(scripts);
  const filter = createTerminalTextFilter();
  let buffer = "";
  let index = 0;
  let started = false;

  const append = (text: string) => {
    buffer += text;
    if (buffer.length > MAX_OUTPUT_BUFFER) buffer = buffer.slice(buffer.length - MAX_OUTPUT_BUFFER);
  };

  const process = () => {
    if (!started) return;
    while (index < compiled.length) {
      const script = compiled[index];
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
  };

  return {
    start() {
      if (started) return;
      started = true;
      process();
    },
    feed(text: string) {
      append(filter(text));
      process();
    },
  };
}
