import i18n from "@/i18n";
import { useSessionStore } from "@/stores/sessionStore";
import { findSessionPane, useLayoutStore } from "@/stores/layoutStore";
import { useUIStore } from "@/stores/uiStore";
import { interactionWindow, runInWindow } from "@/stores/workspaceWindowScope";
import { findAnyConnection } from "@/stores/connectionStore";
import { resolveConnectionCredentials, type ResolvedCredentials } from "@/services/credentials";
import { agentKeyOf } from "@/services/credentialLogic";
import { canCopySecrets } from "@/services/permissions";
import { canFromStoresAsync } from "@/services/permissionsFromStores";
import { findLoadedIdentity } from "@/services/loadedIdentities";
import { findAnyKey } from "@/stores/keyStore";
import { localProgramExists } from "@/services/local";
import { sshAgentSocket } from "@/services/sshAgent";
import type { LocalCommandTabSpec } from "@/plugins/api";

/** Replaced in args with the path of the temporary key file the backend writes. */
export const KEY_FILE_PLACEHOLDER = "{keyFile}";

const looksLikePath = (program: string) => program.includes("/") || program.includes("\\");

const IDENTITIES_ONLY = /^-oIdentitiesOnly[= ]yes$/i;

/** Drop any argument using `{keyFile}` when there is no key to name, so the
 * CLI can fall back to its own defaults. `-i {keyFile}` drops the `-i` too. With
 * `anyAgentKey` an `-oIdentitiesOnly=yes` right after it goes as well: it would hide the
 * agent's keys. A password host keeps it, or a full agent uses up the server's tries. */
function stripKeyPlaceholder(args: readonly string[], anyAgentKey: boolean): string[] {
  const out: string[] = [];
  let dropped = false;
  for (const arg of args) {
    if (arg.includes(KEY_FILE_PLACEHOLDER)) {
      if (arg === KEY_FILE_PLACEHOLDER && out[out.length - 1] === "-i") out.pop();
      dropped = true;
      continue;
    }
    if (!(anyAgentKey && dropped && IDENTITIES_ONLY.test(arg))) out.push(arg);
    dropped = false;
  }
  return out;
}

/** View + Copy Secrets must hold on every object whose secret is handed out:
 * the identity and key that were actually used (each in its own vault), or the
 * connection itself only when its key is stored inline on the connection. */
async function assertMayUseKey(connection: { id: string; vault_id?: string }, creds: ResolvedCredentials): Promise<void> {
  const can = await canFromStoresAsync();
  if (creds.identityId) {
    const identity = findLoadedIdentity(creds.identityId);
    if (!identity || !canCopySecrets(can, identity)) {
      throw new Error("Not allowed to read or copy this connection's secrets");
    }
  }
  if (creds.keyId) {
    const key = findAnyKey(creds.keyId);
    if (!key || !canCopySecrets(can, key)) {
      throw new Error("Not allowed to read or copy this connection's secrets");
    }
  }
  if (!creds.identityId && !creds.keyId && !canCopySecrets(can, connection)) {
    throw new Error("Not allowed to read or copy this connection's secrets");
  }
}

function validateSpec(spec: LocalCommandTabSpec): {
  program: string; args: string[]; env: Record<string, string>; cwd?: string; title?: string;
} {
  const program = typeof spec.program === "string" ? spec.program.trim() : "";
  if (!program) throw new Error("openLocalCommand: program must be a non-empty string");
  if (spec.args !== undefined && (!Array.isArray(spec.args) || spec.args.some((a) => typeof a !== "string"))) {
    throw new Error("openLocalCommand: args must be an array of strings");
  }
  if (spec.env !== undefined) {
    if (typeof spec.env !== "object" || spec.env === null || Array.isArray(spec.env)
      || Object.entries(spec.env).some(([k, v]) => !k || typeof v !== "string")) {
      throw new Error("openLocalCommand: env must map strings to strings");
    }
  }
  if (spec.cwd !== undefined && typeof spec.cwd !== "string") throw new Error("openLocalCommand: cwd must be a string");
  if (spec.title !== undefined && typeof spec.title !== "string") throw new Error("openLocalCommand: title must be a string");
  return {
    program,
    args: spec.args ? [...spec.args] : [],
    env: spec.env ? { ...spec.env } : {},
    cwd: spec.cwd?.trim() || undefined,
    title: spec.title?.trim() || undefined,
  };
}

/**
 * Opens a local terminal tab running a fixed executable, placed after
 * `afterSessionId`'s tab and activated. The shared implementation behind the
 * plugin `sessions.openLocalCommand` API.
 */
export async function openLocalCommandTab(spec: LocalCommandTabSpec): Promise<string> {
  // Snapshot before the first await so a caller cannot mutate the spec past
  // the permission checks that already ran.
  const keyFromConnectionId = spec.keyFromConnectionId;
  const afterSessionId = spec.afterSessionId;
  const scope = interactionWindow();
  const { program, args, env, cwd, title } = validateSpec(spec);

  if (looksLikePath(program) && !(await localProgramExists(program))) {
    throw new Error(`Executable not found: ${program}`);
  }

  let keyContent: string | undefined;
  let anyAgentKey = false;
  if (keyFromConnectionId) {
    const connection = findAnyConnection(keyFromConnectionId);
    if (!connection) throw new Error(`Connection ${keyFromConnectionId} not found`);
    const creds = await resolveConnectionCredentials(connection);
    const agentKey = agentKeyOf(creds.privateKey);
    if (agentKey === undefined) {
      keyContent = creds.privateKey;
      if (keyContent) await assertMayUseKey(connection, creds);
    } else if (agentKey === null) {
      anyAgentKey = true;
    } else {
      // The public key names the one to use; OpenSSH has the agent sign with it.
      keyContent = agentKey;
    }
    // OpenSSH should ask the agent Voltius asks, unless the caller names another.
    const agentSocket = await sshAgentSocket();
    if (agentSocket) env.SSH_AUTH_SOCK ??= agentSocket;
  }
  const finalArgs = keyContent ? args : stripKeyPlaceholder(args, anyAgentKey);
  const hasPlaceholder = args.some((arg) => arg.includes(KEY_FILE_PLACEHOLDER));
  const finalTitle = title || program.split(/[\\/]/).pop() || i18n.t("panes.badge.local");

  let sessionId = "";
  runInWindow(scope, () => {
    const store = useSessionStore.getState();
    const after = afterSessionId ? store.sessions.find((s) => s.id === afterSessionId) : undefined;
    sessionId = store.beginLocalCommand({
      command: program,
      args: finalArgs,
      env,
      cwd,
      title: finalTitle,
      keyContent: hasPlaceholder ? keyContent : undefined,
    });
    const layout = useLayoutStore.getState();
    if (after) {
      const pane = findSessionPane(layout.splitTabs, after.id);
      layout.placeTitlebarItem(`session:${sessionId}`, pane ? `split:${pane.tabId}` : `session:${after.id}`, "after");
    }
    layout.setSplitTabActive(false);
    useSessionStore.getState().setActive(sessionId);
    const ui = useUIStore.getState();
    ui.setSftpPanelOpen(false);
    ui.setActiveNav("terminal");
  });
  return sessionId;
}
