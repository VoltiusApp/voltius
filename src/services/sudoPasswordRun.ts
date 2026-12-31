import i18n from "@/i18n";
import type { Snippet } from "@/types";
import { allConnections, findAnyConnection } from "@/stores/connectionStore";
import { typeText } from "@/services/typeText";
import { injectTargets, type InjectTarget } from "@/services/snippetInject";
import { notifySnippets } from "@/services/snippetSequence";
import { targetBlock } from "@/services/snippetTargets";
import { sudoPasswordKey } from "@/services/teamVaultSecretKeys";
import {
  SUDO_PASSWORD_TOKEN, planSudoPassword, shellState, summarizeSudoPlans, sudoPasswordUse, type SudoDeps, type SudoPlan,
} from "@/services/sudoPassword";

// Lazy: these modules import the session store, which imports the snippet runners.
async function liveDeps(): Promise<SudoDeps> {
  const [{ getSecret }, { readLogin }, { canFromStoresAsync }, { cursorAtPasswordPrompt, getCommandRegions }] = await Promise.all([
    import("@/services/vault"), import("@/services/readLogin"), import("@/services/permissionsFromStores"), import("@/hooks/useTerminal"),
  ]);
  const can = await canFromStoresAsync();
  return {
    connectionOf: findAnyConnection,
    readStored: (id) => getSecret(sudoPasswordKey(id)),
    loginPassword: async (connection) => {
      const { creds, denied } = await readLogin(connection, can, { skipPick: true });
      return denied ? null : creds.password ?? null;
    },
    shellStateOf: (id) => shellState(getCommandRegions(id), cursorAtPasswordPrompt(id)),
  };
}

/** Runs a snippet that uses {{connection.sudo_password}}: each terminal gets its own host's password.
 *  Terminals that `mustAsk` picks get it only after Send anyway. */
export async function runSudoPasswordSnippet(
  snippet: Snippet, targets: InjectTarget[], execute: boolean, mustAsk: (sessionId: string) => boolean = () => false,
): Promise<void> {
  if (sudoPasswordUse(snippet) === "mixed") {
    notifySnippets(i18n.t("snippets.sudo.mixed", { name: snippet.name, variable: SUDO_PASSWORD_TOKEN }), "error");
    return;
  }
  const live = await liveDeps();
  const connections = allConnections();
  const reached = injectTargets(targets, true).filter((t) => !targetBlock(snippet, t.connectionId, connections));
  const plans = (await Promise.all(reached.map((t) => planSudoPassword(t, live))))
    .map((p): SudoPlan => (p.kind === "send" && mustAsk(p.target.id) ? { ...p, kind: "ask" } : p));
  await Promise.all(plans.map((p) => (p.kind === "send" ? typeText(p.target, p.password, execute) : undefined)));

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
  await Promise.all(plans.map((p) => (p.kind === "skip" ? undefined : typeText(p.target, p.password, execute))));
}
