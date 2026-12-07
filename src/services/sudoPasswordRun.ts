import i18n from "@/i18n";
import type { Snippet } from "@/types";
import { findAnyConnection } from "@/stores/connectionStore";
import { encodeSessionText } from "@/stores/sessionStore";
import { sendSessionInput } from "@/services/sessionInput";
import { hasInputControl } from "@/services/broadcast";
import { injectTargets, type InjectTarget } from "@/services/snippetInject";
import { notifySnippets } from "@/services/snippetSequence";
import { sudoPasswordKey } from "@/services/teamVaultSecretKeys";
import {
  SUDO_PASSWORD_TOKEN, planSudoPassword, shellState, summarizeSudoPlans, sudoPasswordUse, type SudoDeps, type SudoPlan,
} from "@/services/sudoPassword";

// Lazy: these modules import the session store, which imports the snippet runners.
async function liveDeps(): Promise<SudoDeps> {
  const [{ getSecret }, { resolveConnectionCredentials }, { getCommandRegions }] = await Promise.all([
    import("@/services/vault"), import("@/services/credentials"), import("@/hooks/useTerminal"),
  ]);
  return {
    connectionOf: findAnyConnection,
    readStored: (id) => getSecret(sudoPasswordKey(id)),
    loginPassword: async (connection) => (await resolveConnectionCredentials(connection, { skipPick: true })).password ?? null,
    shellStateOf: (id) => shellState(getCommandRegions(id)),
  };
}

/** Typed as keystrokes, never pasted: bracketed-paste markers would become part of the password. */
function typePassword(plan: Extract<SudoPlan, { kind: "send" | "ask" }>, execute: boolean): Promise<void> {
  if (!hasInputControl(plan.target.id)) return Promise.resolve();
  const keys = execute ? `${plan.password}\r` : plan.password;
  return sendSessionInput(plan.target.id, plan.target.type, encodeSessionText(plan.target.id, keys));
}

/** Runs a snippet that uses {{connection.sudo_password}}: each terminal gets its own host's password. */
export async function runSudoPasswordSnippet(snippet: Snippet, targets: InjectTarget[], execute: boolean): Promise<void> {
  if (sudoPasswordUse(snippet) === "mixed") {
    notifySnippets(i18n.t("snippets.sudo.mixed", { name: snippet.name, variable: SUDO_PASSWORD_TOKEN }), "error");
    return;
  }
  const live = await liveDeps();
  const plans = await Promise.all(injectTargets(targets, true).map((t) => planSudoPassword(t, live)));
  await Promise.all(plans.map((p) => (p.kind === "send" ? typePassword(p, execute) : undefined)));

  const { message, severity, ask } = summarizeSudoPlans(plans);
  const sendAnyway = ask.length === 0 ? undefined : {
    label: i18n.t("snippets.sudo.sendAnyway"),
    onClick: () => void sendAfterConfirm(ask.map((p) => p.target), execute),
  };
  notifySnippets(message, severity, sendAnyway ? 15000 : 8000, sendAnyway);
}

/** Plans again on click: the password is not held by the toast, and a shell that has since reported its prompt is skipped. */
async function sendAfterConfirm(targets: SudoPlan["target"][], execute: boolean): Promise<void> {
  const live = await liveDeps();
  const plans = await Promise.all(targets.map((t) => planSudoPassword(t, live)));
  await Promise.all(plans.map((p) => (p.kind === "skip" ? undefined : typePassword(p, execute))));
}
