// Dense IDE-style primitives shared by every tool: 28px controls, 1px borders,
// accent only for primary/active. Built on the app tokens so light and dark
// themes both work.
import { useState, type InputHTMLAttributes, type ReactNode, type Ref } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { CheckboxBox } from "@/components/shared/Checkbox";
import { writeClipboard } from "@/utils/clipboard";
import { ToolButton } from "../results/ToolButton";

/** 28px at the default 15px root size; rem so interface zoom still scales. */
export const ROW_H = "h-[1.867rem]";
const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--t-accent)";

export function TextInput({
  icon, className = "", ref, ...rest
}: InputHTMLAttributes<HTMLInputElement> & { icon?: string; ref?: Ref<HTMLInputElement> }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 ${ROW_H} rounded-md bg-(--t-bg-input) border border-(--t-border) focus-within:border-(--t-accent) ${className}`}
    >
      {icon && <Icon icon={icon} width={13} className="text-(--t-text-dim) shrink-0" />}
      <input
        ref={ref}
        {...rest}
        className="flex-1 min-w-0 bg-transparent outline-hidden text-sm text-(--t-text-primary) placeholder:text-(--t-text-muted)"
      />
    </span>
  );
}

export function CheckOption({
  checked, onChange, label, disabled, hint,
}: {
  checked: boolean | "mixed";
  onChange: (next: boolean) => void;
  label: ReactNode;
  disabled?: boolean;
  hint?: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      title={hint}
      onClick={() => onChange(checked !== true)}
      className={`inline-flex items-center gap-2 min-h-[1.867rem] text-left text-sm text-(--t-text-primary) disabled:opacity-50 rounded-md ${FOCUS}`}
    >
      <CheckboxBox checked={checked} small />
      <span className="min-w-0">{label}</span>
    </button>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="flex flex-col gap-1 min-w-0">
      <span className="text-xs font-medium text-(--t-text-dim)">{label}</span>
      {children}
      {hint && <span className="text-xs text-(--t-text-muted)">{hint}</span>}
    </label>
  );
}

export function Section({
  title, actions, children, className = "",
}: {
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`flex flex-col min-h-0 rounded-lg border border-(--t-border) bg-(--t-bg-card) ${className}`}>
      <header className={`flex items-center gap-2 px-3 ${ROW_H} shrink-0 border-b border-(--t-border)`}>
        <h3 className="flex-1 min-w-0 truncate text-xs font-semibold uppercase tracking-wide text-(--t-text-dim)">
          {title}
        </h3>
        {actions}
      </header>
      {children}
    </section>
  );
}

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "accent" | "warning" | "error" | "ok" }) {
  const color =
    tone === "accent" ? "var(--t-accent)"
    : tone === "warning" ? "var(--t-status-warning)"
    : tone === "error" ? "var(--t-status-error)"
    : tone === "ok" ? "var(--t-status-connected)"
    : "var(--t-text-dim)";
  return (
    <span
      className="inline-flex items-center gap-1 px-1.5 h-[1.2rem] rounded text-[0.733rem] font-medium whitespace-nowrap"
      style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)` }}
    >
      {children}
    </span>
  );
}

/** Read-only SQL listing with a copy button, used before every write. */
export function SqlPreview({ sql, maxHeight = "16rem" }: { sql: string; maxHeight?: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void writeClipboard(sql).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    });
  };
  return (
    <div className="relative rounded-md border border-(--t-border) bg-(--t-bg-base)">
      <div className="absolute top-1 right-1">
        <ToolButton
          icon={copied ? "lucide:check" : "lucide:copy"}
          label={copied ? t("database.shared.copied") : t("database.shared.copy")}
          onClick={copy}
        />
      </div>
      <pre
        aria-label={t("database.tools.common.sqlPreview")}
        className="m-0 p-3 pr-10 overflow-auto font-mono text-xs leading-5 whitespace-pre text-(--t-text-primary)"
        style={{ maxHeight }}
      >
        {sql}
      </pre>
    </div>
  );
}

/** Inline status line (error or warning) inside a tool body. */
export function InlineNotice({ tone, children }: { tone: "error" | "warning" | "info"; children: ReactNode }) {
  const color = tone === "error" ? "var(--t-status-error)" : tone === "warning" ? "var(--t-status-warning)" : "var(--t-accent)";
  const icon = tone === "error" ? "lucide:circle-alert" : tone === "warning" ? "lucide:triangle-alert" : "lucide:info";
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className="flex items-start gap-2 px-3 py-2 rounded-md text-xs"
      style={{ color, background: `color-mix(in srgb, ${color} 10%, transparent)`, border: `1px solid color-mix(in srgb, ${color} 25%, transparent)` }}
    >
      <Icon icon={icon} width={14} className="shrink-0 mt-px" />
      <div className="flex-1 min-w-0 break-words">{children}</div>
    </div>
  );
}
