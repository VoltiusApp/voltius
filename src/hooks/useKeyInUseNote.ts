import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useAllConnections } from "@/hooks/useAllConnections";
import { useAllIdentities } from "@/hooks/useAllIdentities";
import { isSshConnection } from "@/services/credentialScope";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { formatList } from "@/utils/localeFormat";

const MAX_NAMES = 5;

/** For a delete confirmation: what still signs in with a key among `deletedIds` and isn't deleted with it, or null. */
export function useKeyInUseNote(): (deletedIds: string[]) => string | null {
  const { t } = useTranslation();
  const identities = useAllIdentities();
  const connections = useAllConnections();

  return useCallback((deletedIds) => {
    const deleted = new Set(deletedIds);
    const identityById = new Map(identities.map((i) => [i.id, i]));
    const losesKey = (keyId?: string | null) => !!keyId && deleted.has(keyId);
    const names = [
      ...identities.filter((i) => losesKey(i.key_id) && !deleted.has(i.id)).map((i) => i.name?.trim() || i.username),
      // Like at sign-in, a host's identity wins over its own key. Only SSH signs in with keys at all.
      ...connections
        .filter((c) => isSshConnection(c) && losesKey(((c.identity_id && identityById.get(c.identity_id)) || c).key_id))
        .map(connectionDisplayName),
    ];
    if (names.length === 0) return null;
    const rest = names.length - MAX_NAMES;
    return t("keychain.common.keyInUse", {
      names: rest > 0
        ? `${names.slice(0, MAX_NAMES).join(", ")} ${t("keychain.common.moreNames", { count: rest })}`
        : formatList(names),
    });
  }, [t, identities, connections]);
}
