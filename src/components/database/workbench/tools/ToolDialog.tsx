// Small modal forms used by the tools (create user, grant, …) and the
// confirmation that asks to type a name before destructive work on
// production connections.
import { useState, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { Modal, ModalCard } from "@/components/shared/Modal";
import { TextInput } from "./controls";
import { ToolButton } from "../results/ToolButton";

export function ToolDialog({
  icon, title, children, submitLabel, onSubmit, onClose, canSubmit = true, busy = false, wide = false,
}: {
  icon: string;
  title: string;
  children: ReactNode;
  submitLabel: string;
  onSubmit: () => void;
  onClose: () => void;
  canSubmit?: boolean;
  busy?: boolean;
  wide?: boolean;
}) {
  const { t } = useTranslation();
  const submit = () => {
    if (canSubmit && !busy) onSubmit();
  };
  return (
    <Modal onClose={onClose} onEnter={submit}>
      <ModalCard solid className={`flex flex-col ${wide ? "w-[40rem]" : "w-[28rem]"} max-w-[92vw] max-h-[86vh]`}>
        <form
          className="flex flex-col min-h-0"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <header className="flex items-center gap-2 px-4 py-3 border-b border-(--t-border)">
            <Icon icon={icon} width={16} className="text-(--t-accent)" />
            <h2 className="text-sm font-semibold text-(--t-text-bright)">{title}</h2>
          </header>
          <div className="flex flex-col gap-3 p-4 overflow-auto min-h-0">{children}</div>
          <footer className="flex justify-end gap-2 px-4 py-3 border-t border-(--t-border)">
            <ToolButton icon="lucide:x" label={t("database.tools.common.cancel")} text={t("database.tools.common.cancel")} onClick={onClose} shortcut="Esc" />
            <ToolButton
              icon="lucide:check"
              label={submitLabel} text={submitLabel}
              tone="accent"
              onClick={submit}
              disabled={!canSubmit || busy}
              shortcut="Enter"
            />
          </footer>
        </form>
      </ModalCard>
    </Modal>
  );
}

/**
 * ConfirmModal that, when `expected` is set, keeps the confirm button
 * disabled until the user typed that exact text.
 */
export function TypedConfirm({
  title, message, expected, confirmLabel, busy = false, tone = "danger", onConfirm, onCancel, children,
}: {
  title: string;
  message: string;
  expected?: string | null;
  confirmLabel: string;
  busy?: boolean;
  tone?: "danger" | "warning" | "primary";
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const [typed, setTyped] = useState("");
  const blocked = !!expected && typed !== expected;
  return (
    <ConfirmModal
      title={title}
      message={message}
      tone={tone}
      confirmLabel={confirmLabel}
      busy={busy || blocked}
      busyLabel={busy ? undefined : confirmLabel}
      onConfirm={() => {
        if (!blocked && !busy) onConfirm();
      }}
      onCancel={onCancel}
    >
      {children}
      {expected && (
        <div className="flex flex-col gap-1.5">
          <p className="text-xs text-(--t-status-error)">{t("database.tools.common.productionWarning")}</p>
          <TextInput
            autoFocus
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={t("database.tools.common.typeToConfirm", { name: expected })}
            aria-label={t("database.tools.common.typeToConfirm", { name: expected })}
            spellCheck={false}
            autoComplete="off"
          />
        </div>
      )}
    </ConfirmModal>
  );
}
