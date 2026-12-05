import { useState, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { Modal, ModalCard } from "@/components/shared/Modal";
import { formIdentifierProps, formInputClass, formInputStyle, formLabelClass, formLabelStyle } from "@/components/shared/Panel";
import MobileEditScreen from "@/components/mobile/MobileEditScreen";
import { useBackInterceptor } from "@/hooks/useBackInterceptor";
import type { Connection } from "@/types";
import type { DbPrincipalChange } from "@/services/database";
import type { DataAttributes } from "../shared/ToolFrame";
import { ChangeConfirm, type ChangeRunner } from "./ChangeConfirm";
import { U } from "./usersParts";

export interface DialogBase {
  mobile: boolean;
  connection: Connection;
  runner: ChangeRunner;
  onClose: () => void;
}

/** The form keeps its state while its confirmation shows, so Cancel there returns to it as it was. */
export function useConfirmStep({ mobile, connection, runner, onClose }: DialogBase) {
  const [change, setChange] = useState<DbPrincipalChange | null>(null);
  useBackInterceptor(mobile && !!change, () => setChange(null));
  const confirm = change && <ChangeConfirm change={change} connection={connection} runner={runner} onCancel={() => setChange(null)} onDone={onClose} />;
  return { confirm, review: setChange };
}

/** A form that ends in a change to confirm: a modal on desktop, a full screen on mobile. */
export function UsersDialog({ mobile, title, icon, submitLabel, problem, onSubmit, onClose, children, ...data }: {
  mobile: boolean;
  title: string;
  icon: string;
  submitLabel: string;
  /** Why the form can't be sent yet; greys the submit and is said under the fields. */
  problem: string | null;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
} & DataAttributes) {
  const { t } = useTranslation();
  useBackInterceptor(mobile, onClose);
  const submit = () => {
    if (!problem) onSubmit();
  };
  const body = (
    <div {...data} className={`flex flex-col gap-3 ${mobile ? "p-4" : ""}`}>
      {children}
      {problem && <p data-users-problem="" className="text-xs text-(--t-text-dim)">{problem}</p>}
    </div>
  );
  if (mobile) {
    return (
      <MobileEditScreen
        form="users"
        title={title}
        onLeave={onClose}
        primary={{ label: submitLabel, attr: "users-submit", disabled: !!problem, onClick: submit }}
      >
        {body}
      </MobileEditScreen>
    );
  }
  return (
    <Modal onClose={onClose} onEnter={submit}>
      <ModalCard solid className="flex flex-col w-[min(32rem,calc(100vw-2rem))] max-h-[min(40rem,85vh)]">
        <div className="flex items-center gap-3 px-5 pt-5 pb-3">
          <Icon icon={icon} width={18} className="text-(--t-accent)" />
          <h2 className="text-sm font-semibold truncate text-(--t-text-bright)">{title}</h2>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto px-5">{body}</div>
        <div className="flex justify-end gap-2 px-5 py-4">
          <button type="button" onClick={onClose} className="btn btn-secondary px-4 py-2 rounded-lg text-sm font-medium">
            {t("common.action.cancel")}
          </button>
          <button
            type="button"
            data-users-submit=""
            aria-disabled={!!problem || undefined}
            title={problem ?? undefined}
            onClick={submit}
            className="btn btn-primary px-4 py-2 rounded-lg text-sm font-medium aria-disabled:opacity-50"
          >
            {submitLabel}
          </button>
        </div>
      </ModalCard>
    </Modal>
  );
}

export function TextField({ label, value, onChange, secret, autoFocus, placeholder, ...data }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  secret?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
} & DataAttributes) {
  return (
    <label className="block">
      <span className={formLabelClass} style={formLabelStyle}>{label}</span>
      <input
        {...data}
        type={secret ? "password" : "text"}
        autoComplete={secret ? "new-password" : "off"}
        {...formIdentifierProps}
        autoFocus={autoFocus}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={formInputClass}
        style={formInputStyle}
      />
    </label>
  );
}

export function PasswordFields({ password, repeat, onPassword, onRepeat, optional }: {
  password: string; repeat: string; onPassword: (v: string) => void; onRepeat: (v: string) => void; optional?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      <TextField data-users-password="" secret label={t(`${U}.field.${optional ? "passwordOptional" : "password"}`)} value={password} onChange={onPassword} />
      <TextField data-users-repeat="" secret label={t(`${U}.field.repeat`)} value={repeat} onChange={onRepeat} />
    </>
  );
}
