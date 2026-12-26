import { useTranslation } from "react-i18next";
import { ActionItem } from "@/components/settings/sections/shared";
import { openRecentlyDeleted, RECENTLY_DELETED_ICON } from "@/stores/recentlyDeletedDialogStore";

export function RecentlyDeletedSettingsRow() {
  const { t } = useTranslation();
  return (
    <ActionItem
      icon={RECENTLY_DELETED_ICON}
      label={t("shared.recentlyDeleted.title")}
      sub={t("shared.recentlyDeleted.settingsSub")}
      onClick={openRecentlyDeleted}
    />
  );
}
