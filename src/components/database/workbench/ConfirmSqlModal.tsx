// Shared confirmation for anything that runs generated DDL/DML: shows the exact
// SQL, can require typing the object name (production), and keeps errors in
// the dialog so the user sees why it failed. Exported for every workbench area.
import { useState, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { Modal, ModalCard } from "@/components/shared/Modal";
import { writeClipboard } from "@/utils/clipboard";

const TONE = {
  danger: { color: "var(--t-status-error)", icon: "lucide:triangle-alert", button: "btn btn-danger" },
  warning: { color: "var(--t-status-warning)", icon: "lucide:shield-alert", button: "btn btn-warning" },
  primary: { color: "var(--t-accent)", icon: "lucide:database-zap", button: "btn btn-primary" },
} as const;

export type ConfirmSqlTone = keyof typeof TONE;

export interface ConfirmSqlModalProps {
  title: string;
  message?: string;
  statements: readonly string[];
  tone?: ConfirmSqlTone;
  confirmLabel: string;
  /** When set (production), confirming stays locked until this text is typed. */
  typeToConfirm?: string;
  /** Extra precondition, e.g. a valid new name. */
  canConfirm?: boolean;
  busy?: boolean;
  error?: string | null;
  /** Inputs rendered above the SQL preview. */
  children?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}

export function sqlPreviewText(statements: readonly string[]): string {
  return statements.map((s) => s.trim().replace(/;$/, "") + ";").join("\n\n");
}

export function ConfirmSqlModal({
  title, message, statements, tone = "primary", confirmLabel, typeToConfirm, canConfirm = true,
  busy = false, error, children, onConfirm, onCancel,
}: ConfirmSqlModalProps) {
  const { t } = useTranslation();
  const [typed, setTyped] = useState("");
  const style = TONE[tone];
  const unlocked = !typeToConfirm || typed.trim() === typeToConfirm;
  const ready = unlocked && canConfirm && !busy && statements.length > 0;
  const preview = sqlPreviewText(statements);
  const confirm = () => {
    if (ready) onConfirm();
  };
  return (
    <Modal onClose={busy ? () => undefined : onCancel} onEnter={confirm}>
      <ModalCard solid className="p-5 flex flex-col gap-3 w-[min(44rem,calc(100vw-2rem))]">
        <header className="flex items-center gap-3">
          <span
            className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
            style={{ background: `color-mix(in srgb, ${style.color} 15%, transparent)` }}
          >
            <Icon icon={style.icon} width={16} style={{ color: style.color }} />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-(--t-text-bright)">{title}</h2>
            {message && <p className="text-xs text-(--t-text-dim)">{message}</p>}
          </div>
        </header>
        {children}
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-(--t-text-dim)">
              {t("database.workbench.confirmSql.preview", { count: statements.length })}
            </span>
            <button
              type="button"
              onClick={() => void writeClipboard(preview)}
              className="flex items-center gap-1 text-[11px] text-(--t-text-dim) hover:text-(--t-text-primary)"
            >
              <Icon icon="lucide:copy" width={12} />
              {t("database.shared.copy")}
            </button>
          </div>
          <pre
            aria-label={t("database.workbench.confirmSql.previewLabel")}
            className="max-h-64 overflow-auto rounded-md border border-(--t-border) bg-(--t-bg-base) p-3 font-mono text-xs leading-relaxed text-(--t-text-primary) whitespace-pre-wrap select-text"
          >
            {statements.length ? preview : t("database.workbench.confirmSql.empty")}
          </pre>
        </div>
        {typeToConfirm && (
          <label className="flex flex-col gap-1 text-xs text-(--t-text-secondary)">
            <span>
              {t("database.workbench.confirmSql.typeToConfirm")}{" "}
              <code className="font-mono px-1 rounded-sm bg-(--t-bg-elevated) text-(--t-text-primary)">
                {typeToConfirm}
              </code>
            </span>
            <input
              autoFocus
              value={typed}
              spellCheck={false}
              autoComplete="off"
              aria-label={t("database.workbench.confirmSql.typeToConfirm")}
              onChange={(e) => setTyped(e.target.value)}
              className="h-7 px-2 rounded-md font-mono text-xs bg-(--t-bg-input) border border-(--t-border) text-(--t-text-primary) focus:outline-hidden focus:border-(--t-accent)"
            />
          </label>
        )}
        {error && (
          <p role="alert" className="flex items-start gap-2 rounded-md px-3 py-2 text-xs text-(--t-status-error) bg-[color-mix(in_srgb,var(--t-status-error)_10%,transparent)]">
            <Icon icon="lucide:circle-alert" width={14} className="shrink-0 mt-px" />
            <span className="break-words">{error}</span>
          </p>
        )}
        <footer className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="btn btn-secondary px-4 py-1.5 rounded-lg text-sm font-medium"
          >
            {t("database.shared.cancel")}
          </button>
          <button
            type="button"
            onClick={confirm}
            disabled={!ready}
            className={`${style.button} px-4 py-1.5 rounded-lg text-sm font-medium`}
          >
            {busy ? t("database.workbench.confirmSql.running") : confirmLabel}
          </button>
        </footer>
      </ModalCard>
    </Modal>
  );
}
