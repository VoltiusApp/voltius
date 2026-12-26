import type { TerminalSession } from "@/types";
import { encodeSessionText } from "@/stores/sessionStore";
import { sendSessionInput } from "@/services/sessionInput";
import { hasInputControl } from "@/services/broadcast";

/** Typed as keystrokes, never pasted: bracketed-paste markers would become part of the password.
 *  False when someone else controls the terminal and nothing was sent. */
export async function typePassword(target: Pick<TerminalSession, "id" | "type">, password: string, execute: boolean): Promise<boolean> {
  if (!hasInputControl(target.id)) return false;
  await sendSessionInput(target.id, target.type, encodeSessionText(target.id, execute ? `${password}\r` : password));
  return true;
}
