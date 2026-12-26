import i18n from "@/i18n";
import type { Connection, Identity, TerminalSession } from "@/types";
import { cursorAtPasswordPrompt, getCommandRegions } from "@/hooks/useTerminal";
import { appToast } from "@/services/appToast";
import { auditContextForVaultId } from "@/services/auditContextResolver";
import { reportAuditClientEvent } from "@/services/auditReporter";
import { connectionLabel } from "@/services/credentialScope";
import { resolveConnectionCredentials } from "@/services/credentials";
import { findLoadedIdentity } from "@/services/loadedIdentities";
import { canCopySecrets } from "@/services/permissions";
import { canFromStoresAsync } from "@/services/permissionsFromStores";
import { decodeSudoPassword, shellState } from "@/services/sudoPassword";
import { sudoPasswordKey } from "@/services/teamVaultSecretKeys";
import { typePassword } from "@/services/typePassword";
import { getSecret } from "@/services/vault";
import { findAnyConnection } from "@/stores/connectionStore";
import { useNotificationStore } from "@/stores/notificationStore";
import { useSessionStore } from "@/stores/sessionStore";
import { sessionWindowScope } from "@/stores/terminalWindowStore";
import { isRunnableSession } from "@/utils/sessionType";

export type PasswordRef = { kind: "sudo" } | { kind: "login" } | { kind: "identity"; id: string };

export interface PasswordEntry {
  ref: PasswordRef;
  /** The host's or the identity's name. */
  name: string;
  username: string;
  /** Vault of the object the password belongs to. */
  vaultId: string | undefined;
  /** The caller may not view and copy this password, so it cannot be typed out either. */
  denied: boolean;
}

interface Found extends PasswordEntry {
  password: string | null;
  owner: { type: "connection" | "identity"; id: string; name: string };
}

type Can = Awaited<ReturnType<typeof canFromStoresAsync>>;

const identityName = (identity: Identity) => identity.name?.trim() || identity.username;

async function findIdentityPassword(identity: Identity, can: Can): Promise<Found> {
  const name = identityName(identity);
  return {
    ref: { kind: "identity", id: identity.id }, name, username: identity.username, vaultId: identity.vault_id,
    denied: !canCopySecrets(can, identity),
    password: await getSecret(`identity:${identity.id}:password`),
    owner: { type: "identity", id: identity.id, name },
  };
}

/** The password this terminal signed in with: the host's own, or the one of the identity it used. */
async function findLogin(connection: Connection, can: Can): Promise<Found> {
  const creds = await resolveConnectionCredentials(connection);
  const identity = creds.identityId ? findLoadedIdentity(creds.identityId) : undefined;
  const owner = identity ?? connection;
  return {
    ref: { kind: "login" }, name: connection.name?.trim() || connection.host, username: creds.username, vaultId: owner.vault_id,
    denied: (!!creds.identityId && !identity) || !canCopySecrets(can, owner),
    password: creds.password ?? null,
    owner: identity
      ? { type: "identity", id: identity.id, name: identityName(identity) }
      : { type: "connection", id: connection.id, name: connectionLabel(connection) },
  };
}

async function findSudo(connection: Connection, can: Can): Promise<Found | null> {
  const stored = decodeSudoPassword(await getSecret(sudoPasswordKey(connection.id)));
  if (!stored) return null;
  if (stored.useLogin) return { ...(await findLogin(connection, can)), ref: { kind: "sudo" } };
  return {
    ref: { kind: "sudo" }, name: connection.name?.trim() || connection.host, username: connection.username,
    // Never shared with a team, whatever vault the host is in.
    vaultId: undefined, denied: false,
    password: stored.password,
    owner: { type: "connection", id: connection.id, name: connectionLabel(connection) },
  };
}

async function findPassword(session: TerminalSession, ref: PasswordRef, can: Can): Promise<Found | null> {
  if (ref.kind === "identity") {
    const identity = findLoadedIdentity(ref.id);
    return identity ? findIdentityPassword(identity, can) : null;
  }
  const connection = findAnyConnection(session.connectionId);
  if (!connection) return null;
  if (ref.kind === "login") return findLogin(connection, can);
  return session.type === "ssh" ? findSudo(connection, can) : null;
}

const findRunnable = (sessions: TerminalSession[], id: string) => sessions.find((s) => s.id === id && isRunnableSession(s));
const runnableSession = (id: string) => findRunnable(useSessionStore.getState().sessions, id);

/** What the picker lists, without the passwords themselves: they are read again when one is picked.
 *  Rejects when the vault could not be read and nothing was found. */
export async function listPasswords(sessionId: string, identities: Identity[]): Promise<PasswordEntry[]> {
  const session = runnableSession(sessionId);
  if (!session) return [];
  const can = await canFromStoresAsync();
  const refs: PasswordRef[] = [{ kind: "sudo" }, { kind: "login" }, ...identities.map(({ id }) => ({ kind: "identity" as const, id }))];
  const keyOnly = new Set(identities.filter((i) => i.key_id).map((i) => i.id));
  const results = await Promise.allSettled(refs.map((ref) => findPassword(session, ref, can)));
  const entries = results.flatMap((r): PasswordEntry[] => {
    if (r.status === "rejected" || !r.value) return [];
    const { password, owner, ...entry } = r.value;
    // The server may keep a forbidden password from this device, so its absence proves nothing.
    const hidden = entry.denied && owner.type === "identity" && !keyOnly.has(owner.id);
    return password || hidden ? [entry] : [];
  });
  const failure = results.find((r) => r.status === "rejected");
  if (entries.length === 0 && failure) throw failure.reason;
  return entries;
}

const say = (key: string, options: Record<string, string> = {}) => i18n.t(`terminal.passwordPicker.${key}`, options);

/** Asks whether to send anyway, for as long as the terminal stays in front and connected: after a reconnect
 *  the same tab may show a shell prompt. */
function askToSend(sessionId: string, message: string, send: () => void): void {
  const store = useSessionStore.forWindow(sessionWindowScope(sessionId));
  const front = store.getState().activeSessionId;
  const toast = appToast("warning", message, { duration: 15000, action: { label: i18n.t("snippets.sudo.sendAnyway"), onClick: send } });
  const stop = store.subscribe(({ sessions, activeSessionId }) => {
    const { toasts, dismissToast } = useNotificationStore.getState();
    const asking = toasts.some((t) => t.id === toast);
    if (asking && activeSessionId === front && findRunnable(sessions, sessionId)) return;
    stop();
    if (asking) dismissToast(toast);
  });
}

/** Types the picked password into the terminal: refused at a shell prompt, where it would land in the
 *  history, and asked about unless a running command shows what looks like a password prompt. */
export async function insertPassword(sessionId: string, ref: PasswordRef, execute: boolean, confirmed = false): Promise<void> {
  const session = runnableSession(sessionId);
  if (!session) return void appToast("error", i18n.t("terminal.passwordPicker.notConnected"));
  const found = await canFromStoresAsync().then((can) => findPassword(session, ref, can)).catch(() => null);
  if (found?.denied) return void appToast("error", say("denied"));
  if (!found?.password) return void appToast("error", say("missing"));

  const targets = session.connectionName;
  const state = shellState(getCommandRegions(sessionId));
  if (state === "prompt") return void appToast("warning", i18n.t("snippets.sudo.skipped.atPrompt", { targets }), { duration: 8000 });
  // A shell started inside this one (sudo -i, ssh) also counts as a running command.
  if (!confirmed && !(state === "running" && cursorAtPasswordPrompt(sessionId))) {
    return askToSend(sessionId, say("unknown", { targets }), () => void insertPassword(sessionId, ref, execute, true));
  }

  const sent = await typePassword(session, found.password, execute).catch(() => false);
  if (!sent) return void appToast("error", say("notSent", { targets }));
  reportAuditClientEvent(auditContextForVaultId(found.vaultId), "secret.viewed", {
    target_type: found.owner.type,
    target_id: found.owner.id,
    target_name: found.owner.name,
    metadata: { kind: "password" },
  });
}
