// Dense form primitives for the connection panel (13px text, 32px controls).
import type { InputHTMLAttributes, ReactNode, Ref } from "react";
import { Icon } from "@iconify/react";
import { formInputStyle } from "@/components/shared/Panel";
import { statusSurface, type StatusTone } from "@/components/shared/statusSurface";
import { Toggle } from "@/components/shared/Toggle";

export const inputClass =
  "form-input w-full h-8 px-2.5 rounded-lg text-[13px] placeholder-text-muted focus:outline-hidden disabled:opacity-50";

const labelText = "block text-[11px] font-semibold mb-1 text-(--t-text-dim)";

type InputProps = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  hint?: ReactNode;
  ref?: Ref<HTMLInputElement>;
};

/** A labelled text input; the visible label is its accessible name. */
export function TextField({ label, hint, className = "", ...input }: InputProps) {
  return (
    <label className={`block min-w-0 ${className}`}>
      <span className={labelText}>{label}</span>
      <input {...input} className={inputClass} style={formInputStyle} />
      {hint && <span className="block mt-1 text-[11px] text-(--t-text-dim)">{hint}</span>}
    </label>
  );
}

/** Label + arbitrary control (selects, pickers) that cannot be wrapped in <label>. */
export function FieldBlock({ label, hint, children, id }: { label: string; hint?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <div className="min-w-0">
      <span id={id} className={labelText}>
        {label}
      </span>
      {children}
      {hint && <span className="block mt-1 text-[11px] text-(--t-text-dim)">{hint}</span>}
    </div>
  );
}

export function FieldRow({ children, wide = "1fr 6rem" }: { children: ReactNode; wide?: string }) {
  return (
    <div className="grid gap-2" style={{ gridTemplateColumns: wide }}>
      {children}
    </div>
  );
}

const NOTICE_ICONS: Record<StatusTone, string> = {
  error: "lucide:circle-alert",
  warning: "lucide:triangle-alert",
  connected: "lucide:circle-check",
  connecting: "lucide:loader-circle",
};

export function Notice({ tone, children, role }: { tone: StatusTone; children: ReactNode; role?: "alert" | "status" }) {
  return (
    <div role={role} className="flex items-start gap-2 px-2.5 py-2 rounded-lg text-xs leading-relaxed" style={statusSurface(tone)}>
      <Icon
        icon={NOTICE_ICONS[tone]}
        width={13}
        className={`shrink-0 mt-px ${tone === "connecting" ? "animate-spin" : ""}`}
      />
      <div className="min-w-0 flex-1 wrap-break-word">{children}</div>
    </div>
  );
}

export function Hint({ children }: { children: ReactNode }) {
  return <p className="text-[11px] leading-relaxed text-(--t-text-dim)">{children}</p>;
}

/** A labelled on/off row. */
export function SwitchRow({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-start gap-3">
      <div className="flex-1 min-w-0">
        <p className="text-[13px] text-(--t-text-primary)">{label}</p>
        {hint && <p className="text-[11px] text-(--t-text-dim)">{hint}</p>}
      </div>
      <Toggle checked={checked} onChange={onChange} disabled={disabled} aria-label={label} />
    </div>
  );
}

export function SmallButton({
  icon,
  label,
  onClick,
  disabled,
  title,
  danger,
}: {
  icon: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`inline-flex items-center gap-1.5 h-7 px-2 rounded-md text-xs font-medium border border-(--t-border) bg-(--t-bg-elevated) hover:border-(--t-border-hover) disabled:opacity-40 disabled:cursor-not-allowed transition-colors ${
        danger ? "text-(--t-status-error)" : "text-(--t-text-secondary) hover:text-(--t-text-primary)"
      }`}
    >
      <Icon icon={icon} width={13} />
      {label}
    </button>
  );
}
