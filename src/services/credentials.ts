import type { Connection, JumpHost } from "@/types";
import { keyCertificate } from "@/services/keyCertificate";
import { useIdentityStore } from "@/stores/identityStore";
import { allConnections, findAnyConnection } from "@/stores/connectionStore";
import { getSecret } from "@/services/vault";
import { identityCredentials, resolveCredentials, type ResolvedCredentials } from "@/services/credentialLogic";
import { IdentityPickUnavailableError, planCredentials } from "@/services/credentialPlan";
import { buildCredentialScope, connectionLabel, describePickIssue } from "@/services/credentialScope";
import { findLoadedIdentity } from "@/services/loadedIdentities";
import { identityHiddenError } from "@/services/identityGuard";
import { jumpKeepsItsRoute, mayPickIdentity } from "@/services/identityUse";
import { credentialSnapshotFromStores } from "@/services/credentialSnapshot";
import { withEphemeralCredentials } from "@/services/ephemeralCredentials";
import { canConnect, canFromStoresAsync } from "@/services/permissionsFromStores";
import i18n from "@/i18n";
import { assertSupportedHost } from "@/services/unsupportedHost";
import { resolveHostAuthTimeout } from "@/stores/connectivitySettingsStore";
import type { JumpHostConnect } from "@/services/ssh";

export type { ResolvedCredentials } from "@/services/credentialLogic";

export class ConnectNotAllowedError extends Error {
  constructor() {
    super(i18n.t("common.error.connectNotAllowed"));
    this.name = "ConnectNotAllowedError";
  }
}

export type ResolvedJumpHost = JumpHostConnect;

async function findIdentity(id: string) {
  const loaded = findLoadedIdentity(id);
  if (loaded) return loaded;
  await useIdentityStore.getState().loadIdentities();
  return findLoadedIdentity(id);
}

export function toJumpHost(host: string, port: number, creds: ResolvedCredentials, fallbackUsername = ""): ResolvedJumpHost {
  const { password, privateKey, passphrase } = creds;
  return { host, port, username: creds.username || fallbackUsername, password, privateKey, passphrase };
}

/** `conn` as a hop: its address, its sign-in and its own authentication timeout. */
export function connectionJumpHost(conn: Connection, creds: ResolvedCredentials): ResolvedJumpHost {
  return { ...toJumpHost(conn.host, conn.port, creds, conn.username), authTimeoutSecs: resolveHostAuthTimeout(conn.auth_timeout_secs) };
}

export const findConnection = findAnyConnection;

async function credentialsOfIdentity(id: string): Promise<ResolvedCredentials | undefined> {
  const identity = await findIdentity(id);
  return identity ? identityCredentials({ ...identity, id }, getSecret, keyCertificate) : undefined;
}

/** The RD Gateway's own sign-in, or undefined when it takes the host's credentials. */
export async function resolveGatewayCredentials(conn: Connection): Promise<ResolvedCredentials | undefined> {
  const id = conn.rdp_gateway?.identity_id;
  return id ? credentialsOfIdentity(id) : undefined;
}

// Referenced connection not loaded (deleted or imported with no managed connection).
async function snapshotJumpHost(jh: JumpHost): Promise<ResolvedJumpHost> {
  if (jh.host == null || jh.port == null) {
    return { host: jh.host ?? "", port: jh.port ?? 22, username: jh.username ?? "" };
  }
  const identity = jh.identity_id ? await credentialsOfIdentity(jh.identity_id) : undefined;
  if (identity) return toJumpHost(jh.host, jh.port, identity);
  const pwd = (await getSecret(`password:${jh.connection_id}`)) ?? undefined;
  const pk = (await getSecret(`key:${jh.connection_id}`)) ?? undefined;
  return { host: jh.host, port: jh.port, username: jh.username ?? "", password: pwd, privateKey: pk };
}

/** A picked identity is not part of the saved host, so the check on saving cannot see it. */
async function assertPickMayJump(conn: Connection, index: number, jump: Connection, identityId: string | undefined): Promise<void> {
  if (!identityId || identityId === jump.identity_id) return;
  const picked = findLoadedIdentity(identityId);
  if (!picked || mayPickIdentity(await canFromStoresAsync(), picked, conn)) return;
  if (!jumpKeepsItsRoute(conn, index, jump, { hosts: allConnections(), identity: findLoadedIdentity })) throw await identityHiddenError(picked);
}

export async function resolveJumpHosts(conn: Connection): Promise<ResolvedJumpHost[]> {
  if (!conn.jump_hosts?.length) return [];
  return Promise.all(
    conn.jump_hosts.map(async (jh, index) => {
      // A jump host is a live reference to an existing connection. Resolve its
      // address AND full credentials (identity, key_id, passphrase) dynamically
      // from that connection, so edits to the jump connection take effect here
      // and key-based auth works.
      const referenced = findConnection(jh.connection_id);
      if (referenced) {
        const creds = await resolveConnectionCredentials(referenced);
        await assertPickMayJump(conn, index, referenced, creds.identityId);
        return connectionJumpHost(referenced, creds);
      }
      return { ...(await snapshotJumpHost(jh)), authTimeoutSecs: resolveHostAuthTimeout(undefined) };
    })
  );
}

/**
 * Deliberately does NOT swallow vault failures: `getSecret` returns null for a secret
 * that was never stored and throws when the vault is locked or undecryptable. Callers
 * must let a VaultError reach the user rather than connect with no credentials.
 */
export async function resolveConnectionCredentials(
  conn: Connection,
  { skipPick = false }: { skipPick?: boolean } = {},
): Promise<ResolvedCredentials> {
  assertSupportedHost(conn);
  if (!(await canConnect(conn.vault_id, conn.id))) throw new ConnectNotAllowedError();
  const snapshot = credentialSnapshotFromStores();
  const plan = planCredentials(buildCredentialScope(conn, snapshot, await canFromStoresAsync()), { skipPick });
  if (plan.kind === "unavailable") {
    throw new IdentityPickUnavailableError(
      describePickIssue(conn, plan, snapshot),
      i18n.t("common.error.identityPickUnavailable", { host: connectionLabel(conn) }),
    );
  }
  const resolved = plan.kind === "host"
    ? await resolveCredentials(conn, findIdentity, getSecret, keyCertificate)
    : await identityCredentials(plan.identity, getSecret, keyCertificate);
  return withEphemeralCredentials(conn.id, resolved);
}
