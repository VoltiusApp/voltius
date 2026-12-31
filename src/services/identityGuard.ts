import i18n from "@/i18n";
import type { Identity } from "@/types";
import { identityIdsOf, identitySentElsewhere, type HostFields } from "@/services/identityUse";

export const identityHiddenError = (identity: Pick<Identity, "name" | "username">): Error =>
  new Error(i18n.t("common.error.identityHidden", { identity: identity.name?.trim() || identity.username }));

export async function assertIdentitiesStayPut(before: HostFields | undefined, after: HostFields): Promise<void> {
  if (identityIdsOf(after).length === 0) return;
  const [{ canFromStoresAsync }, { findLoadedIdentity }] = await Promise.all([
    import("@/services/permissionsFromStores"), import("@/services/loadedIdentities"),
  ]);
  const identity = identitySentElsewhere(await canFromStoresAsync(), findLoadedIdentity, before, after);
  if (identity) throw identityHiddenError(identity);
}
