import type { HTMLAttributes, MouseEvent, ReactNode } from "react";
import { Icon } from "@iconify/react";
import { reasonTitle } from "@/components/shared/greyed";

export function StatusStrip({ borderTopColor = "var(--t-border)", className = "", style, ...rest }: HTMLAttributes<HTMLDivElement> & { borderTopColor?: string }) {
  return (
    <div
      className={`flex items-center justify-between px-3 shrink-0 ${className}`}
      style={{ height: 24, background: "var(--t-bg-status-bar)", borderTop: `1px solid ${borderTopColor}`, fontSize: 11, ...style }}
      {...rest}
    />
  );
}

export const STATUS_STRIP_ITEM = "h-full rounded-none transition-colors hover:bg-(--t-bg-card-hover)";

export function StatusStripBadge({ children }: { children: ReactNode }) {
  return <span className="px-1.5 text-[10px] font-semibold text-(--t-text-dim)">{children}</span>;
}

/** `menuOpen` set marks a menu trigger: a chevron, `aria-haspopup` and `aria-expanded`. */
export function StatusStripButton({
  icon, label, title, reason, color = "var(--t-text-dim)", dimmed, disabled = !!reason, mono, menuOpen, onClick,
}: {
  icon?: string;
  label?: string;
  title?: string;
  reason?: string | null;
  color?: string;
  dimmed?: boolean;
  disabled?: boolean;
  mono?: boolean;
  menuOpen?: boolean;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      onClick={disabled ? undefined : onClick}
      {...reasonTitle(reason, title)}
      aria-disabled={disabled || undefined}
      aria-haspopup={menuOpen === undefined ? undefined : "menu"}
      aria-expanded={menuOpen}
      className={`flex items-center gap-1 px-1 whitespace-nowrap ${STATUS_STRIP_ITEM} focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--t-accent) aria-disabled:cursor-default aria-disabled:hover:bg-transparent`}
      style={{
        color,
        opacity: disabled ? 0.25 : dimmed ? 0.45 : 1,
        ...(mono && { fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: "0.04em" }),
      }}
    >
      {icon && <Icon icon={icon} width={11} />}
      {label}
      {menuOpen !== undefined && <Icon icon="lucide:chevron-up" width={9} className="text-(--t-text-dim)" />}
    </button>
  );
}
