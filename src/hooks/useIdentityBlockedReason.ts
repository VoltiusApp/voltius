import { useTranslation } from "react-i18next";
import type { Identity } from "@/types";
import { needsPermission } from "@/components/members/roleChips";
import { usePermissions } from "@/hooks/usePermission";
import { mayPickIdentity } from "@/services/identityUse";

const UNSAVED_HOST = { id: "" };

export function useIdentityBlockedReason(host: { id: string; vault_id?: string; identity_id?: string } = UNSAVED_HOST) {
  const { t } = useTranslation();
  const can = usePermissions();
  return (identity: Identity) =>
    mayPickIdentity(can, identity, host) ? undefined : needsPermission(t, "VIEW_SECRETS");
}
