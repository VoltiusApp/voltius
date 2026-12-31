import type { Connection, Identity } from "@/types";
import { resolveConnectionCredentials } from "@/services/credentials";
import type { ResolvedCredentials } from "@/services/credentialLogic";
import type { Can } from "@/services/credentialScope";
import { findLoadedIdentity } from "@/services/loadedIdentities";
import { canCopySecrets } from "@/services/permissions";

export interface ReadLogin {
  creds: ResolvedCredentials;
  /** The identity the login comes from, when it isn't the host's own. */
  identity: Identity | undefined;
  /** The caller may not view and copy this password, so it cannot be typed out either. */
  denied: boolean;
}

export async function readLogin(connection: Connection, can: Can, options?: { skipPick?: boolean }): Promise<ReadLogin> {
  const creds = await resolveConnectionCredentials(connection, options);
  const identity = creds.identityId ? findLoadedIdentity(creds.identityId) : undefined;
  return { creds, identity, denied: (!!creds.identityId && !identity) || !canCopySecrets(can, identity ?? connection) };
}
