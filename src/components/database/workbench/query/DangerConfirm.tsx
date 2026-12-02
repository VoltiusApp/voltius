// Confirmation before risky statements: dangerous patterns (UPDATE/DELETE
// without WHERE, DROP, TRUNCATE, ALTER), every write on production, and
// EXPLAIN ANALYZE of a write (it executes the statement).
import { useTranslation } from "react-i18next";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import type { DangerReason } from "@/lib/database/types";

interface Props {
  reasons: DangerReason[];
  production: boolean;
  analyze: boolean;
  statements: string[];
  onConfirm: () => void;
  onCancel: () => void;
}

const PREVIEW_CHARS = 400;

export function DangerConfirm({ reasons, production, analyze, statements, onConfirm, onCancel }: Props) {
  const { t } = useTranslation();
  const message = analyze
    ? t("database.query.danger.analyzeMessage")
    : reasons.length
      ? t("database.query.danger.message")
      : t("database.query.danger.productionMessage");
  return (
    <ConfirmModal
      title={analyze ? t("database.query.danger.analyzeTitle") : t("database.query.danger.title")}
      subtitle={production ? t("database.query.danger.production") : undefined}
      message={message}
      confirmLabel={analyze ? t("database.query.danger.analyzeConfirm") : t("database.query.danger.confirm")}
      tone={production || reasons.length ? "danger" : "warning"}
      icon="lucide:shield-alert"
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      {reasons.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs">
          {reasons.map((reason) => (
            <li key={reason} className="flex items-center gap-2 text-(--t-status-error)">
              <span aria-hidden className="w-1.5 h-1.5 rounded-full bg-(--t-status-error)" />
              {t("database.query.danger.reasons." + reason)}
            </li>
          ))}
        </ul>
      )}
      {statements.length > 0 && (
        <pre className="max-h-40 overflow-auto rounded-md p-2 text-[11px] leading-4 whitespace-pre-wrap break-words font-mono bg-(--t-bg-input) text-(--t-text-secondary) border border-(--t-border)">
          {statements
            .map((s) => (s.length > PREVIEW_CHARS ? s.slice(0, PREVIEW_CHARS) + " …" : s))
            .join("\n\n")}
        </pre>
      )}
    </ConfirmModal>
  );
}
