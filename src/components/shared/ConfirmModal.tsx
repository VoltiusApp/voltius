import { useTranslation } from "react-i18next";
import { AdaptiveDialog, DIALOG_TONES, DialogActions, DialogButton, type DialogTone } from "./AdaptiveDialog";

interface Props {
  title: string;
  subtitle?: string;
  message?: string;
  confirmLabel?: string;
  /** `danger` (default) for destruction; `warning` for reversible-but-serious; `primary` for a plain commit. */
  tone?: DialogTone;
  icon?: string;
  onConfirm: () => void;
  onCancel: () => void;
  /** Disables the confirm button while a multi-step action is in flight. */
  busy?: boolean;
  /** Label shown on the confirm button while `busy` is true, in place of `confirmLabel`. */
  busyLabel?: string;
  disabled?: boolean;
  confirmOnEnter?: boolean;
  children?: React.ReactNode;
}

export function ConfirmModal({ title, subtitle, message, confirmLabel, tone = "danger", icon, onConfirm, onCancel, busy = false, busyLabel, disabled = false, confirmOnEnter = true, children }: Props) {
  const { t } = useTranslation();
  const style = DIALOG_TONES[tone];
  return (
    <AdaptiveDialog
      onClose={onCancel}
      onEnter={busy || disabled || !confirmOnEnter ? undefined : onConfirm}
      title={title}
      subtitle={subtitle}
      icon={icon ?? style.icon}
      accent={style.accent}
      className="p-6 flex flex-col gap-4 min-w-[21.333rem] max-w-[26.667rem]"
    >
      {message && <p className="text-sm text-(--t-text-secondary)">{message}</p>}
      {children}
      <DialogActions>
        <DialogButton tone="secondary" onClick={onCancel}>{t("common.action.cancel")}</DialogButton>
        <DialogButton tone={tone} onClick={onConfirm} disabled={busy || disabled}>
          {busy && busyLabel ? busyLabel : (confirmLabel ?? t("common.action.confirm"))}
        </DialogButton>
      </DialogActions>
    </AdaptiveDialog>
  );
}
