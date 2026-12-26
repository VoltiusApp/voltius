import { variableName } from "@/services/snippetVariables";

// Any program's output, or a directory's name, sets the reported directory: one that a shell would act on counts as unknown.
const SHELL_SYNTAX = /[\p{Cc}"'`$\\;&|<>(){}[\]*?!#^%]/u;

export const isPlainPath = (path: string): boolean => !SHELL_SYNTAX.test(path);

/** Host details that a teammate, or the server itself, can set. */
const HOST_DETAILS = new Set(["connection.host", "connection.username", "connection.name", "connection.os"]);
const MAY_HAVE_SPACES = "connection.name";

// Unsafe in quotes too. PowerShell reads curly quotes as quotes; a leading dash turns the value into an option.
const NEVER = /[\p{Cc}"'`$;&|<>\u{2018}-\u{201E}]|!\S|\\$|^-/u;
const NOT_BARE = /[(){}[\]*?!^]|(^|\s)#|\s-\S/;

const isSafe = (name: string, value: string, quoted: boolean): boolean =>
  !NEVER.test(value) && (quoted || !(NOT_BARE.test(value) || (name !== MAY_HAVE_SPACES && /\s/.test(value))));

/** Host details whose value a shell could act on where `script` puts it. */
export function unsafeValues(script: string, values: Record<string, string>): string[] {
  const unsafe = new Set<string>();
  let within: "" | '"' | "'" | "#" = "";
  for (let i = 0; i < script.length; i++) {
    const c = script[i];
    const end = script.startsWith("{{", i) ? script.indexOf("}}", i) : -1;
    if (end !== -1) {
      const name = variableName(script.slice(i + 2, end));
      const value = values[name];
      if (value && HOST_DETAILS.has(name) && !isSafe(name, value, within !== "")) unsafe.add(name);
      i = end + 1;
    } else if (within === "#") {
      if (c === "\n") within = "";
    } else if (c === "\\" && within !== "'" && /["'\\]/.test(script[i + 1] ?? "")) {
      i++;
    } else if (within) {
      if (c === within) within = "";
    } else if (c === '"' || c === "'") {
      within = c;
    } else if (c === "#" && /^\s?$/.test(script[i - 1] ?? "")) {
      within = "#";
    }
  }
  return [...unsafe];
}
