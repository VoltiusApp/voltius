// Dense 28px icon button for the query and result toolbars (IDE density; the
// shared ToolbarButton is sized for page toolbars). The tooltip carries the
// shortcut, the accessible name the plain label.
import { forwardRef, type ButtonHTMLAttributes } from "react";
import { Icon } from "@iconify/react";

type Tone = "default" | "accent" | "danger" | "warning";

const TONE: Record<Tone, string> = {
  default:
    "text-(--t-text-secondary) enabled:hover:bg-(--t-bg-card-hover) enabled:hover:text-(--t-text-primary)",
  accent: "bg-(--t-accent) text-(--t-on-accent) enabled:hover:bg-(--t-accent-hover)",
  danger:
    "text-(--t-status-error) enabled:hover:bg-[color-mix(in_srgb,var(--t-status-error)_14%,transparent)]",
  warning:
    "text-(--t-status-warning) enabled:hover:bg-[color-mix(in_srgb,var(--t-status-warning)_14%,transparent)]",
};

const PRESSED =
  "bg-[color-mix(in_srgb,var(--t-accent)_16%,transparent)] text-(--t-accent) enabled:hover:bg-[color-mix(in_srgb,var(--t-accent)_22%,transparent)]";

export interface ToolButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "title"> {
  icon: string;
  /** Accessible name and tooltip. */
  label: string;
  /** Shortcut shown in the tooltip, e.g. "Ctrl+Enter". */
  shortcut?: string;
  /** Visible text next to the icon. */
  text?: string;
  pressed?: boolean;
  tone?: Tone;
  /** Adds a small chevron (menu trigger). */
  chevron?: boolean;
  iconSize?: number;
}

export function tooltipWithShortcut(label: string, shortcut?: string): string {
  return shortcut ? label + " (" + shortcut + ")" : label;
}

export const ToolButton = forwardRef<HTMLButtonElement, ToolButtonProps>(function ToolButton(
  { icon, label, shortcut, text, pressed, tone = "default", chevron, iconSize = 15, className = "", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      title={tooltipWithShortcut(label, shortcut)}
      {...rest}
      className={`inline-flex items-center justify-center gap-1.5 h-7 min-w-7 shrink-0 rounded-md text-[13px] leading-none whitespace-nowrap transition-colors disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-1 focus-visible:outline-(--t-accent) ${text || chevron ? "px-2" : "px-0"} ${pressed ? PRESSED : TONE[tone]} ${className}`}
    >
      <Icon icon={icon} width={iconSize} className="shrink-0" />
      {text && <span className="font-medium">{text}</span>}
      {chevron && <Icon icon="lucide:chevron-down" width={12} className="shrink-0 opacity-70" />}
    </button>
  );
});

/** Thin vertical divider between toolbar groups. */
export function ToolbarDivider() {
  return <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-(--t-border)" />;
}
