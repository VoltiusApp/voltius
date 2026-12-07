import type { Connection } from "@/types";
import type { Snippet } from "@/types";
import type { ParsedVariable, DynamicContext, TargetContext } from "@/services/snippetParser";
import {
  parseVariables, needsUserInput, buildDynamicValues, buildSharedValues, buildDefaultValues, resolveTemplate, targetValues,
} from "./snippetParser.ts";
import { snippetScriptText } from "@/services/snippetSteps";
import { readClipboard } from "@/utils/clipboard";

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
  /** User defaults plus the shared dynamic values (date, clipboard); `{{connection.*}}` is resolved per target. */
  initialValues: Record<string, string>;
  missing: ParsedVariable[];
}

/** `previewCtx` only fills the modal preview; the injected text is resolved per target. Pure. */
export function resolveSnippetPayload(snippet: Snippet, previewCtx: DynamicContext): ResolvedSnippet {
  const text = snippetScriptText(snippet);
  const vars = parseVariables(text);
  const userVars = vars.filter((v) => !v.dynamic);
  const initialValues = { ...buildDefaultValues(userVars), ...buildSharedValues(vars, previewCtx.clipboard) };
  return {
    partialTemplate: resolveTemplate(text, buildDynamicValues(vars, previewCtx)),
    userVars,
    initialValues,
    missing: userVars.filter((v) => needsUserInput(v)),
  };
}

type TargetSession = { type: string; connectionId: string; connectionName: string };

/** One pass over the raw template, so a substituted value is never itself expanded;
 *  `{{connection.*}}` cannot be shadowed by a supplied value. */
export function snippetTextFor(
  template: string,
  values: Record<string, string>,
  connections: Connection[],
): (session: TargetSession) => string {
  return (session) => resolveTemplate(template, { ...values, ...targetValues(targetContext(session, connections)) });
}

export function targetContext(session: TargetSession | undefined, connections: Connection[]): TargetContext {
  if (!session || session.type === "local") {
    return { connectionHost: "localhost", connectionUsername: "local", connectionName: "Local Shell" };
  }
  const conn = connections.find((c) => c.id === session.connectionId);
  return { connectionHost: conn?.host ?? "", connectionUsername: conn?.username ?? "", connectionName: session.connectionName };
}

export function buildDynamicContext(
  session: TargetSession | undefined,
  connections: Connection[],
  clipboard = "",
): DynamicContext {
  return { ...targetContext(session, connections), clipboard };
}

/** Read only when the snippet uses {{clipboard}}: every read is a permission prompt on Android. */
export async function clipboardFor(template: string): Promise<string> {
  if (!parseVariables(template).some((v) => v.dynamic && v.name === "clipboard")) return "";
  try { return await readClipboard(); } catch { return ""; }
}
