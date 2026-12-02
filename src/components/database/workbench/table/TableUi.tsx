// Dense IDE-style building blocks shared by the table tab views: toolbar row,
// section headers, slim notices and badges. Buttons come from results/ToolButton.
// Tokens only, light/dark safe.
import type { ReactNode } from "react";
import { Icon } from "@iconify/react";

/** Thin toolbar row, 36px, used at the top of every view. */
export function ViewToolbar({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div role="toolbar" aria-label={label} className="flex items-center gap-1 h-9 px-2 border-b border-(--t-border) bg-(--t-bg-toolbar) shrink-0 overflow-x-auto">
      {children}
    </div>
  );
}

export function SectionHeader({ title, count, icon, actions }: { title: string; count?: number; icon?: string; actions?: ReactNode }) {
  return (
    <div className="flex items-center gap-2 h-8 px-3 border-b border-(--t-border) bg-(--t-bg-toolbar) sticky top-0 z-1">
      {icon && <Icon icon={icon} width={14} className="text-(--t-text-dim)" />}
      <h3 className="text-xs font-semibold uppercase tracking-wide text-(--t-text-secondary)">{title}</h3>
      {count !== undefined && (
        <span className="text-[11px] px-1.5 rounded-full bg-(--t-bg-elevated) text-(--t-text-dim) tabular-nums">{count}</span>
      )}
      <span className="flex-1" />
      {actions}
    </div>
  );
}

const NOTICE_COLOR = {
  info: "var(--t-accent)",
  warning: "var(--t-status-warning)",
  error: "var(--t-status-error)",
} as const;

/** Slim inline notice (read-only reason, validation, errors). */
export function Notice({ tone = "info", icon, children, action }: {
  tone?: keyof typeof NOTICE_COLOR;
  icon?: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  const color = NOTICE_COLOR[tone];
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className="flex items-center gap-2 min-h-7 px-3 py-1 text-xs border-b border-(--t-border) shrink-0"
      style={{ background: `color-mix(in srgb, ${color} 9%, var(--t-bg-base))`, color: "var(--t-text-secondary)" }}
    >
      <Icon icon={icon ?? (tone === "info" ? "lucide:info" : "lucide:triangle-alert")} width={13} style={{ color }} className="shrink-0" />
      <span className="flex-1 min-w-0">{children}</span>
      {action}
    </div>
  );
}

/** Text action inside a Notice (Retry, Dismiss, Reset). */
export function NoticeButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="text-xs underline opacity-80 hover:opacity-100 shrink-0">
      {label}
    </button>
  );
}

/** Small uppercase badge, e.g. PK / FK / UNIQUE. */
export function Badge({ children, tone = "default", title }: { children: ReactNode; tone?: "default" | "accent" | "warning"; title?: string }) {
  const color = tone === "accent" ? "var(--t-accent)" : tone === "warning" ? "var(--t-status-warning)" : "var(--t-text-dim)";
  return (
    <span
      title={title}
      className="inline-flex items-center h-4 px-1 rounded-sm text-[10px] font-semibold uppercase tracking-wide border shrink-0"
      style={{ color, borderColor: `color-mix(in srgb, ${color} 45%, transparent)` }}
    >
      {children}
    </span>
  );
}

/** Dense input used in designer grids and popovers. */
export const denseInputClass =
  "form-input h-7 w-full min-w-0 px-2 rounded-md text-xs bg-(--t-bg-input) border border-transparent hover:border-(--t-border) focus:border-(--t-accent) text-(--t-text-primary) placeholder:text-(--t-text-muted) outline-hidden disabled:opacity-60";
