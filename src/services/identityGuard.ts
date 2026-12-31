import i18n from "@/i18n";
import type { Connection } from "@/types";
import { loginSentElsewhere, type HostFields, type LoginOwner } from "@/services/identityUse";

export const identityHiddenError = (owner: Pick<LoginOwner, "name" | "username">): Error =>
  new Error(i18n.t("common.error.identityHidden", { identity: owner.name?.trim() || owner.username }));

export async function assertLoginsStayPut(before: Connection | undefined, after: HostFields): Promise<void> {
  if (!before && !after.identity_id && !after.rdp_gateway?.identity_id && !after.jump_hosts?.length) return;
  const [{ canFromStoresAsync }, { findLoadedIdentity }, { allConnections }] = await Promise.all([
    import("@/services/permissionsFromStores"), import("@/services/loadedIdentities"), import("@/stores/connectionStore"),
  ]);
  const owner = loginSentElsewhere(await canFromStoresAsync(), { hosts: allConnections(), identity: findLoadedIdentity }, before, after);
  if (owner) throw identityHiddenError(owner);
}
