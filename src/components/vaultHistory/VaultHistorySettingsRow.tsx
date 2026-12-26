import { useTranslation } from "react-i18next";
import { ActionItem } from "@/components/settings/sections/shared";
import { ProBadge } from "@/components/shared/ProBadge";
import { useSubscriptionStore } from "@/stores/subscriptionStore";
import { openVaultHistory } from "@/stores/vaultHistoryDialogStore";

export function VaultHistorySettingsRow() {
  const { t } = useTranslation();
  const isPro = useSubscriptionStore((s) => s.isPro);
  return (
    <ActionItem
      icon="lucide:history"
      label={t("shared.vaultHistory.title")}
      sub={t("shared.vaultHistory.settingsSub")}
      badge={isPro ? undefined : <ProBadge />}
      onClick={openVaultHistory}
    />
  );
}
