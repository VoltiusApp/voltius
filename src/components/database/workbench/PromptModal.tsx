// Small single-field prompt (new object name, password for another database).
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Modal, ModalCard } from "@/components/shared/Modal";

export interface PromptModalProps {
  title: string;
  message?: string;
  label: string;
  initialValue?: string;
  placeholder?: string;
  confirmLabel: string;
  /** Masks the input (passwords). */
  secret?: boolean;
  /** Returns an error text for invalid input, or null. */
  validate?: (value: string) => string | null;
  busy?: boolean;
  error?: string | null;
  /** Extra fields below the input. */
  children?: ReactNode;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

export function PromptModal({
  title, message, label, initialValue = "", placeholder, confirmLabel, secret = false,
  validate, busy = false, error, children, onSubmit, onCancel,
}: PromptModalProps) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initialValue);
  const invalid = validate ? validate(value) : value.trim() ? null : "";
  const ready = invalid === null && !busy;
  const submit = () => {
    if (ready) onSubmit(secret ? value : value.trim());
  };
  return (
    <Modal onClose={busy ? () => undefined : onCancel} onEnter={submit}>
      <ModalCard className="p-5 flex flex-col gap-3 w-[min(26rem,calc(100vw-2rem))]">
        <div>
          <h2 className="text-sm font-semibold text-(--t-text-bright)">{title}</h2>
          {message && <p className="mt-0.5 text-xs text-(--t-text-dim)">{message}</p>}
        </div>
        <label className="flex flex-col gap-1 text-xs text-(--t-text-secondary)">
          {label}
          <input
            autoFocus
            type={secret ? "password" : "text"}
            value={value}
            placeholder={placeholder}
            spellCheck={false}
            autoComplete={secret ? "current-password" : "off"}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setValue(e.target.value)}
            aria-invalid={!!invalid}
            className="h-8 px-2.5 rounded-md text-sm bg-(--t-bg-input) border border-(--t-border) text-(--t-text-primary) focus:outline-hidden focus:border-(--t-accent)"
          />
        </label>
        {invalid && <p className="text-xs text-(--t-status-warning)">{invalid}</p>}
        {children}
        {error && (
          <p role="alert" className="text-xs text-(--t-status-error) break-words">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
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
            onClick={submit}
            disabled={!ready}
            className="btn btn-primary px-4 py-1.5 rounded-lg text-sm font-medium"
          >
            {busy ? t("database.shared.loading") : confirmLabel}
          </button>
        </div>
      </ModalCard>
    </Modal>
  );
}
