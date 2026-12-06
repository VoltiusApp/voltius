import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";

export function ReadOnlyBadge({ tip, icon, className = "" }: { tip: string; icon?: string; className?: string }) {
  const { t } = useTranslation();
  return (
    <span
      data-read-only-badge
      title={tip}
      className={`${icon ? "flex items-center gap-1 " : ""}px-1.5 py-0.5 rounded text-[0.6875rem] shrink-0 text-(--t-text-muted) bg-(--t-bg-card-hover) ${className}`}
    >
      {icon && <Icon icon={icon} width={11} />}
      {t("fileTransfer.myDevices.readOnlyBadge")}
    </span>
  );
}
