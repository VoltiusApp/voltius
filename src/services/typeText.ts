import type { TerminalSession } from "@/types";
import { encodeSessionText } from "@/stores/sessionStore";
import { sendSessionInput } from "@/services/sessionInput";
import { hasInputControl } from "@/services/broadcast";

/** Typed as keystrokes, never pasted: bracketed-paste markers would become part of a password. `enter`
 *  sends what the Enter key does, a CR: over Telnet a bare LF is no line end, and consoles ignore it.
 *  False when someone else controls the terminal and nothing was sent. */
export async function typeText(target: Pick<TerminalSession, "id" | "type">, text: string, enter: boolean): Promise<boolean> {
  if (!hasInputControl(target.id)) return false;
  await sendSessionInput(target.id, target.type, encodeSessionText(target.id, enter ? `${text}\r` : text));
  return true;
}
