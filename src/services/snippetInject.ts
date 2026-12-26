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

class StartupNotRunError extends Error {
  constructor() {
    super(i18n.t("snippets.local.startupNotRun"));
  }
}

/** Insert pastes through the session's terminal (bracketed paste, input gate,
 *  broadcast fan-out via onData); execute writes the command plus the run newline. */
export async function snippetInject(
  sessionId: string,
  sessionType: SessionType,
  text: string,
  execute: boolean,
): Promise<void> {
  // Input typed before a local host's startup command would cancel that command.
  // A dropped one means the shell may be asking for something else, such as a passphrase.
  if (sessionType === "local" && (await localStartupSettled(sessionId).catch(() => true)) === false) throw new StartupNotRunError();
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

/** Writes to exactly these sessions, no broadcast fan-out. Skipped targets are named in one toast per reason. */
export async function injectEach(targets: InjectTarget[], text: InjectText, execute: boolean): Promise<void> {
  const textFor = typeof text === "string" ? () => text : text;
  const skipped: { name: string; unknown: string[] }[] = [];
  const notRun: string[] = [];
  const writes = targets.map(async (t) => {
    const name = t.connectionName || t.id;
    const resolved = textFor(t);
    if (typeof resolved !== "string") {
      skipped.push({ name, unknown: resolved.unknown });
      return;
    }
    try {
      await snippetInject(t.id, t.type, resolved, execute);
    } catch (e) {
      if (!(e instanceof StartupNotRunError)) throw e;
      notRun.push(name);
    }
  });
  if (skipped.length) {
    const variables = [...new Set(skipped.flatMap((s) => s.unknown))].map((v) => `{{${v}}}`).join(", ");
    notifySnippets(i18n.t("snippets.variable.unknown", { targets: skipped.map((s) => s.name).join(", "), variables }), "warning");
  }
  // A failed write is reported at once; a snippet waiting for its startup command can take minutes.
  const noticed = Promise.allSettled(writes).then(() => {
    if (notRun.length) notifySnippets(`${notRun.join(", ")}: ${i18n.t("snippets.local.startupNotRun")}`, "warning");
  });
  await Promise.all(writes);
  await noticed;
}
