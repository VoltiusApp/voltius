import { useTranslation } from "react-i18next";
import { ToolbarButton } from "@/components/shared/ToolbarButton";

export function CopyButton({ copied, disabled, title, onClick }: { copied: boolean; disabled: boolean; title?: string; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <ToolbarButton
      icon={copied ? "lucide:check" : "lucide:copy"}
      iconSize={14}
      label={copied ? t("database.workspace.results.copied") : t("common.action.copy")}
      title={title}
      className="h-7! px-2.5! text-xs!"
      disabled={disabled}
      onClick={onClick}
    />
  );
}
