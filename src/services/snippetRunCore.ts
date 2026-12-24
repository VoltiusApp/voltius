import type { Connection } from "@/types";
import type { Snippet } from "@/types";
import type { ParsedVariable, DynamicContext, SharedInputs, TargetContext } from "@/services/snippetParser";
import {
  parseVariables, needsUserInput, buildDynamicValues, buildSharedValues, buildDefaultValues, resolveTemplate, targetValues,
  unknownValues,
} from "./snippetParser.ts";
import { snippetScriptText } from "@/services/snippetSteps";
import { readClipboard } from "@/utils/clipboard";
import { useTerminalCwdStore } from "@/stores/terminalCwdStore";

export interface SnippetPendingInject {
  windowId?: string | null;
  snippet: Snippet;
  userVars: ParsedVariable[];
  partialTemplate: string;
  initialValues: Record<string, string>;
  execute: boolean;
  sessionIds: string[];
}

export interface ResolvedSnippet {
  partialTemplate: string;
  userVars: ParsedVariable[];
  /** User defaults plus the shared dynamic values (time, clipboard, selection); per-target ones resolve at send time. */
  initialValues: Record<string, string>;
  missing: ParsedVariable[];
}

/** `previewCtx` only fills the modal preview; the injected text is resolved per target. Pure. */
export function resolveSnippetPayload(snippet: Snippet, previewCtx: DynamicContext): ResolvedSnippet {
  const text = snippetScriptText(snippet);
  const vars = parseVariables(text);
  const userVars = vars.filter((v) => !v.dynamic);
  const initialValues = { ...buildDefaultValues(userVars), ...buildSharedValues(vars, previewCtx) };
  return {
    partialTemplate: resolveTemplate(text, buildDynamicValues(vars, previewCtx)),
    userVars,
    initialValues,
    missing: userVars.filter((v) => needsUserInput(v)),
  };
}

type TargetSession = { id?: string; type: string; connectionId: string; connectionName: string };

/** One pass over the raw template, so a substituted value is never itself expanded;
 *  per-target variables cannot be shadowed by a supplied value. */
export function snippetTextFor(
  template: string,
  values: Record<string, string>,
  connections: Connection[],
): (session: TargetSession) => string | { unknown: string[] } {
  return (session) => {
    const all = { ...values, ...targetValues(targetContext(session, connections)) };
    const unknown = unknownValues(template, all);
    return unknown.length ? { unknown } : resolveTemplate(template, all);
  };
}

// Any program's output, or a directory's name, sets the reported directory, and a snippet puts it in a
// command unquoted: one that a shell would act on counts as unknown.
const SHELL_SYNTAX = /[\p{Cc}"'`$\\;&|<>(){}[\]*?!#^%]/u;

function reportedCwd(sessionId: string | undefined): string | undefined {
  const cwd = sessionId ? useTerminalCwdStore.getState().cwds[sessionId] : undefined;
  return cwd === undefined || SHELL_SYNTAX.test(cwd) ? undefined : cwd;
}

export function targetContext(session: TargetSession | undefined, connections: Connection[]): TargetContext {
  const terminalCwd = reportedCwd(session?.id);
  if (!session || session.type === "local") {
    return { connectionHost: "localhost", connectionUsername: "local", connectionName: "Local Shell", terminalCwd };
  }
  const conn = connections.find((c) => c.id === session.connectionId);
  return {
    connectionHost: conn?.host ?? "", connectionUsername: conn?.username ?? "", connectionName: session.connectionName,
    connectionPort: conn?.port, connectionOs: conn?.distro, terminalCwd,
  };
}

export function buildDynamicContext(
  session: TargetSession | undefined,
  connections: Connection[],
  inputs: SharedInputs = {},
): DynamicContext {
  return { ...targetContext(session, connections), ...inputs };
}

/** The clipboard is read only when used: every read is a permission prompt on Android.
 *  The selection comes from the terminal the snippet was started from. */
export async function sharedInputsFor(template: string, originSessionId?: string): Promise<SharedInputs> {
  const used = new Set(parseVariables(template).filter((v) => v.dynamic).map((v) => v.name));
  const inputs: SharedInputs = {};
  if (used.has("clipboard")) {
    try { inputs.clipboard = await readClipboard(); } catch { inputs.clipboard = ""; }
  }
  if (used.has("terminal.selection") && originSessionId) {
    const { readTerminalSelection } = await import("@/hooks/useTerminal");
    inputs.selection = readTerminalSelection(originSessionId);
  }
  return inputs;
}
