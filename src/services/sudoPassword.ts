import i18n from "@/i18n";
import type { CommandRegion } from "@/components/terminal/commandMarks";
import type { Connection, Snippet, TerminalSession } from "@/types";
import { parseVariables } from "@/services/snippetParser";
import { snippetScriptText } from "@/services/snippetSteps";

export const SUDO_PASSWORD_VAR = "connection.sudo_password";
export const SUDO_PASSWORD_TOKEN = `{{${SUDO_PASSWORD_VAR}}}`;

export interface StoredSudoPassword {
  password: string;
  useLogin: boolean;
}

export function encodeSudoPassword(s: StoredSudoPassword): string {
  return JSON.stringify(s.useLogin ? { v: 1, login: true } : { v: 1, password: s.password });
}

export function decodeSudoPassword(value: string | null | undefined): StoredSudoPassword | null {
  if (!value) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const { v, password, login } = raw as { v?: unknown; password?: unknown; login?: unknown };
  if (v !== 1) return null;
  if (login === true) return { password: "", useLogin: true };
  return typeof password === "string" && password ? { password, useLogin: false } : null;
}

/** What the host form's sudo field saves: null leaves the stored value alone, "" removes it. */
export function editedSudoPassword(dirty: boolean, teamVault: boolean, password: string, useLogin: boolean): string | null {
  if (!dirty || teamVault) return null;
  if (useLogin) return encodeSudoPassword({ password: "", useLogin: true });
  return password ? encodeSudoPassword({ password, useLogin: false }) : "";
}

/** "alone" when the snippet is exactly the token; "mixed" when the token sits among other text or steps. */
export function sudoPasswordUse(snippet: Pick<Snippet, "steps">): "alone" | "mixed" | null {
  if (!parseVariables(snippetScriptText(snippet)).some((v) => v.name === SUDO_PASSWORD_VAR)) return null;
  const [only, ...rest] = snippet.steps;
  return rest.length === 0 && only?.kind === "script" && only.content.trim() === SUDO_PASSWORD_TOKEN ? "alone" : "mixed";
}

export type ShellState = "asking" | "prompt" | "unknown";

/** "asking" takes both a command running by the shell's OSC 133 marks and a password prompt under the cursor:
 *  a shell started by that command, such as `sudo su`, keeps it running at a prompt of its own. */
export function shellState(regions: CommandRegion[], atPasswordPrompt: boolean): ShellState {
  const last = regions[regions.length - 1];
  if (!last) return "unknown";
  if (last.outputLine === null || last.endedAt !== null) return "prompt";
  return atPasswordPrompt ? "asking" : "unknown";
}

export type SudoTarget = Pick<TerminalSession, "id" | "type" | "connectionId" | "connectionName">;

export type SudoPlan =
  | { kind: "send"; target: SudoTarget; password: string }
  | { kind: "ask"; target: SudoTarget; password: string }
  | { kind: "skip"; target: SudoTarget; reason: "notSsh" | "noPassword" | "atPrompt" };

export interface SudoDeps {
  connectionOf: (id: string) => Connection | undefined;
  readStored: (connectionId: string) => Promise<string | null>;
  loginPassword: (connection: Connection) => Promise<string | null>;
  shellStateOf: (sessionId: string) => ShellState;
}

export async function planSudoPassword(target: SudoTarget, deps: SudoDeps): Promise<SudoPlan> {
  const connection = target.type === "ssh" ? deps.connectionOf(target.connectionId) : undefined;
  if (!connection) return { kind: "skip", target, reason: "notSsh" };
  const state = deps.shellStateOf(target.id);
  if (state === "prompt") return { kind: "skip", target, reason: "atPrompt" };
  const stored = decodeSudoPassword(await deps.readStored(connection.id).catch(() => null));
  const password = stored?.useLogin ? await deps.loginPassword(connection).catch(() => null) : stored?.password;
  if (!password) return { kind: "skip", target, reason: "noPassword" };
  return { kind: state === "asking" ? "send" : "ask", target, password };
}

export interface SudoSummary {
  message: string;
  severity: "success" | "warning" | "error";
  /** Terminals whose shell state is unknown: sent only on a second, explicit click. */
  ask: Extract<SudoPlan, { kind: "ask" }>[];
}

const names = (plans: SudoPlan[]) => plans.map((p) => p.target.connectionName).join(", ");

export function summarizeSudoPlans(plans: SudoPlan[]): SudoSummary {
  const sent = plans.filter((p) => p.kind === "send");
  const ask = plans.filter((p): p is Extract<SudoPlan, { kind: "ask" }> => p.kind === "ask");
  const parts: string[] = [];
  if (sent.length > 0) parts.push(i18n.t("snippets.sudo.sent", { targets: names(sent) }));
  for (const reason of ["atPrompt", "noPassword", "notSsh"] as const) {
    const skipped = plans.filter((p) => p.kind === "skip" && p.reason === reason);
    if (skipped.length > 0) parts.push(i18n.t(`snippets.sudo.skipped.${reason}`, { targets: names(skipped) }));
  }
  if (ask.length > 0) parts.push(i18n.t("terminal.passwordPicker.unknown", { targets: names(ask) }));
  const severity = sent.length === plans.length ? "success" : sent.length > 0 || ask.length > 0 ? "warning" : "error";
  return { message: parts.join(" "), severity, ask };
}
