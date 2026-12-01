import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { useCertificateStatus } from "./CertificateField";

const LABELS = {
  expired: "keychain.cards.certificate.expired",
  notYetValid: "keychain.cards.certificate.notYetValid",
  otherKey: "keychain.cards.certificate.unusable",
  unreadable: "keychain.cards.certificate.unusable",
} as const;

export function CertificateBadge({ certificate }: { certificate?: string }) {
  const { t } = useTranslation();
  const status = useCertificateStatus(certificate ?? "", "");
  if (!certificate?.trim()) return null;
  const label = status && status.key in LABELS ? LABELS[status.key as keyof typeof LABELS] : "keychain.cards.certificate.valid";
  const problem = status?.tone === "error";
  return (
    <span
      data-certificate-badge={problem ? "problem" : "ok"}
      className={`shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] leading-none whitespace-nowrap border ${
        problem ? "text-(--t-status-error) border-(--t-status-error)/40" : "text-(--t-text-dim) border-(--t-border)"
      }`}
    >
      <Icon icon={problem ? "lucide:shield-alert" : "lucide:shield-check"} width={10} />
      {t(label)}
    </span>
  );
}
