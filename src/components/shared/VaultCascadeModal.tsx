import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { ConfirmModal } from "./ConfirmModal";
import type { PendingCascade } from "@/hooks/useCrossVaultPasteConfirm";

interface Props {
  cascade: PendingCascade;
  onConfirm: () => void;
  onCancel: () => void;
}

const typeIcon: Record<string, string> = {
  identity: "lucide:user",
  key: "lucide:key",
  connection: "lucide:server",
  snippet: "lucide:braces",
  port_forward: "lucide:arrow-right-left",
};

function getTypeLabel(t: (key: string) => string): Record<string, string> {
  return {
    identity: t("shared.vaultCascadeModal.typeLabel.identity"),
    key: t("shared.vaultCascadeModal.typeLabel.key"),
    connection: t("common.entity.host"),
    snippet: t("common.entity.snippet"),
    port_forward: t("common.entity.rule"),
  };
}

export function VaultCascadeModal({ cascade, onConfirm, onCancel }: Props) {
  const { t } = useTranslation();
  const isMove = cascade.operation === "move";
  const typeLabel = getTypeLabel(t);
  const heading = cascade.heading ?? t(isMove ? "shared.vaultCascadeModal.headingMove" : "shared.vaultCascadeModal.headingCopy");

  return (
    <ConfirmModal
      tone="primary"
      icon={isMove ? "lucide:folder-input" : "lucide:copy"}
      title={`${heading} ${cascade.targetVaultName}?`}
      message={cascade.description ?? t(isMove ? "shared.vaultCascadeModal.fallbackDescriptionMoved" : "shared.vaultCascadeModal.fallbackDescriptionCopied")}
      confirmLabel={t(isMove ? "shared.vaultCascadeModal.confirmMove" : "shared.vaultCascadeModal.confirmCopy")}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <div className="flex flex-col gap-2">
        {cascade.items.map((item, i) => (
          <div
            key={i}
            className="flex items-center gap-2 px-3 py-2 rounded-lg bg-(--t-bg-elevated)"
          >
            <Icon
              icon={typeIcon[item.type]}
              width={14}
              className="text-(--t-text-secondary) shrink-0"
            />
            <span className="text-xs text-(--t-text-secondary)">{typeLabel[item.type]}</span>
            <span className="text-sm font-medium text-(--t-text-bright) truncate">
              {item.label}
            </span>
          </div>
        ))}
      </div>
    </ConfirmModal>
  );
}
