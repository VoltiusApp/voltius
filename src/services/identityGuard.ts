import type { Connection } from "@/types";
import { loginSentElsewhere, type HostFields, type LoginOwner } from "@/services/identityUse";

export async function identityHiddenError(owner: Pick<LoginOwner, "name" | "username">): Promise<Error> {
  const { default: i18n } = await import("@/i18n");
  return new Error(i18n.t("common.error.identityHidden", { identity: owner.name?.trim() || owner.username }));
}

export async function assertLoginsStayPut(before: Connection | undefined, after: HostFields): Promise<void> {
  if (!before && !after.identity_id && !after.rdp_gateway?.identity_id && !after.jump_hosts?.length) return;
  const [{ canFromStoresAsync }, { findLoadedIdentity }, { allConnections }] = await Promise.all([
    import("@/services/permissionsFromStores"), import("@/services/loadedIdentities"), import("@/stores/connectionStore"),
  ]);
  const owner = loginSentElsewhere(await canFromStoresAsync(), { hosts: allConnections(), identity: findLoadedIdentity }, before, after);
  if (owner) throw await identityHiddenError(owner);
}
