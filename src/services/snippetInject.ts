import { broadcastActiveForSession } from "@/stores/layoutStore";
import { broadcastTargets, hasInputControl } from "@/services/broadcast";
import { localStartupSettled } from "@/services/local";
import { sendSessionInput } from "@/services/sessionInput";
import { encodeSessionText } from "@/stores/sessionStore";
import { notifySnippets } from "@/services/snippetNotify";
import i18n from "@/i18n";
import type { TerminalSession } from "@/types";

type SessionType = TerminalSession["type"];
export type InjectTarget = Pick<TerminalSession, "id" | "type" | "connectionId" | "connectionName">;
/** `unknown`: built-in variables with no value for that target; it is skipped rather than sent a half-filled command. */
export type InjectText = string | ((target: InjectTarget) => string | { unknown: string[] });

/** Insert pastes through the session's terminal (bracketed paste, input gate,
 *  broadcast fan-out via onData); execute writes the command plus the run newline. */
export async function snippetInject(
  sessionId: string,
  sessionType: SessionType,
  text: string,
  execute: boolean,
): Promise<void> {
  // Input typed before a local host's startup command would cancel that command.
  if (sessionType === "local") await localStartupSettled(sessionId).catch(() => {});
  if (!execute) {
    // Lazy: sessionStore imports this module and useTerminal imports sessionStore.
    const { pasteToSession } = await import("@/services/terminalPaste");
    await pasteToSession(sessionId, text);
    return;
  }
  if (!hasInputControl(sessionId)) return;
  await sendSessionInput(sessionId, sessionType, encodeSessionText(sessionId, `${text}\n`));
}

/** The sessions a write reaches: each target, or every pane of a broadcast split it belongs to.
 *  An inserted paste goes into one broadcast pane only: its terminal's onData fans it out. */
export function injectTargets<T extends InjectTarget>(targets: T[], execute: boolean): (T | TerminalSession)[] {
  const writable = targets.filter((t) => hasInputControl(t.id));
  const direct = writable.filter((t) => !broadcastActiveForSession(t.id));
  const broadcasting = writable.find((t) => broadcastActiveForSession(t.id));
  const fanOut = !broadcasting ? [] : execute ? broadcastTargets() : [broadcasting];
  return [...direct, ...fanOut];
}

/** A function `text` is resolved for each target; an inserted paste under broadcast takes the origin pane's text. */
export async function broadcastSnippetInject(
  targets: InjectTarget[],
  text: InjectText,
  execute: boolean,
): Promise<void> {
  await injectEach(injectTargets(targets, execute), text, execute);
}

/** Writes to exactly these sessions, no broadcast fan-out. Targets missing a required value are skipped and named in one toast. */
export async function injectEach(targets: InjectTarget[], text: InjectText, execute: boolean): Promise<void> {
  const textFor = typeof text === "string" ? () => text : text;
  const skipped: { name: string; unknown: string[] }[] = [];
  await Promise.all(targets.map((t) => {
    const resolved = textFor(t);
    if (typeof resolved === "string") return snippetInject(t.id, t.type, resolved, execute);
    skipped.push({ name: t.connectionName || t.id, unknown: resolved.unknown });
    return undefined;
  }));
  if (skipped.length) {
    const variables = [...new Set(skipped.flatMap((s) => s.unknown))].map((v) => `{{${v}}}`).join(", ");
    notifySnippets(i18n.t("snippets.variable.unknown", { targets: skipped.map((s) => s.name).join(", "), variables }), "warning");
  }
}
