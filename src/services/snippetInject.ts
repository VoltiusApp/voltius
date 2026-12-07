import { broadcastActiveForSession } from "@/stores/layoutStore";
import { broadcastTargets, hasInputControl } from "@/services/broadcast";
import { sendSessionInput } from "@/services/sessionInput";
import { encodeSessionText } from "@/stores/sessionStore";
import type { TerminalSession } from "@/types";

type SessionType = TerminalSession["type"];
type InjectTarget = Pick<TerminalSession, "id" | "type" | "connectionId" | "connectionName">;
type InjectText = string | ((target: InjectTarget) => string);

/** Insert pastes through the session's terminal (bracketed paste, input gate,
 *  broadcast fan-out via onData); execute writes the command plus the run newline. */
export async function snippetInject(
  sessionId: string,
  sessionType: SessionType,
  text: string,
  execute: boolean,
): Promise<void> {
  if (!execute) {
    // Lazy: sessionStore imports this module and useTerminal imports sessionStore.
    const { pasteToSession } = await import("@/services/terminalPaste");
    await pasteToSession(sessionId, text);
    return;
  }
  if (!hasInputControl(sessionId)) return;
  await sendSessionInput(sessionId, sessionType, encodeSessionText(sessionId, `${text}\n`));
}

/** A function `text` is resolved for each target; an inserted paste under broadcast takes the origin pane's text. */
export async function broadcastSnippetInject(
  targets: InjectTarget[],
  text: InjectText,
  execute: boolean,
): Promise<void> {
  const writable = targets.filter((t) => hasInputControl(t.id));
  const direct = writable.filter((t) => !broadcastActiveForSession(t.id));
  const broadcasting = writable.find((t) => broadcastActiveForSession(t.id));
  // An inserted paste fans out through its terminal's onData, so it goes into one broadcast pane only.
  const fanOut = !broadcasting ? [] : execute ? broadcastTargets() : [broadcasting];

  const textFor = typeof text === "string" ? () => text : text;
  await Promise.all([...direct, ...fanOut].map((t) => snippetInject(t.id, t.type, textFor(t), execute)));
}
