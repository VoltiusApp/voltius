import { useTranslation } from "react-i18next";
import type { Identity } from "@/types";
import { needsPermission } from "@/components/members/roleChips";
import { usePermissions } from "@/hooks/usePermission";
import { mayPickIdentity } from "@/services/identityUse";

const UNSAVED_HOST = { id: "" };

/** `linkedId` stays selectable: the saved host already uses it. */
export function useIdentityBlockedReason(host: { id: string; vault_id?: string } = UNSAVED_HOST, linkedId?: string) {
  const { t } = useTranslation();
  const can = usePermissions();
  return (identity: Identity) =>
    identity.id === linkedId || mayPickIdentity(can, identity, host) ? undefined : needsPermission(t, "VIEW_SECRETS");
}
