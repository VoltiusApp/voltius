import type { HTMLAttributes, ReactNode } from "react";
import { Icon } from "@iconify/react";
import { CheckboxBox } from "@/components/shared/Checkbox";
import { ToolbarButton, type ToolbarVariant } from "@/components/shared/ToolbarButton";
import { CARD_PANE } from "@/components/shared/paneFrame";

export const SMALL_BUTTON = "h-7! px-2.5! text-xs!";

export const CODE_BLOCK = "mx-3 p-2 overflow-x-auto rounded bg-(--t-bg-input) text-xs font-mono text-(--t-text-primary)";

export type DataAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

export function ToolSection({ title, className = "shrink-0", children }: { title: string; className?: string; children: ReactNode }) {
  return (
    <section className={`flex flex-col ${className}`}>
      <h3 className="px-1 pb-1.5 text-xs font-semibold text-(--t-text-secondary)">{title}</h3>
      <div className={`flex flex-col flex-1 min-h-0 ${CARD_PANE}`}>{children}</div>
    </section>
  );
}

/** Desktop: `side` in a column beside `main`. Mobile: one scrolling column, `trailing` after `main`. */
export function ToolLayout({ label, mobile, side, main, trailing, footer, dialog, ...data }: {
  label: string;
  mobile: boolean;
  side: ReactNode;
  main: { title: string; body: ReactNode };
  trailing?: ReactNode;
  footer: ReactNode;
  dialog?: ReactNode;
} & DataAttributes) {
  const mainSection = (
    <ToolSection title={main.title} className={mobile ? "h-80 shrink-0" : "flex-1 min-w-0 min-h-0"}>{main.body}</ToolSection>
  );
  return (
    <div {...data} role="region" aria-label={label} className="flex flex-col flex-1 min-h-0">
      {mobile ? (
        <div className="flex flex-col flex-1 min-h-0 gap-4 p-4 overflow-y-auto">
          {side}{mainSection}{trailing}
        </div>
      ) : (
        <div className="flex flex-1 min-h-0 gap-3 p-3">
          <div className="flex flex-col gap-3 w-[420px] max-w-[45%] shrink-0 min-h-0 overflow-y-auto">
            {side}{trailing}
          </div>
          {mainSection}
        </div>
      )}
      <footer
        className={`shrink-0 border-t border-t-(--t-border) ${mobile ? "px-4 pt-3" : "px-3 py-2.5"}`}
        style={mobile ? { paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" } : undefined}
      >
        {footer}
      </footer>
      {dialog}
    </div>
  );
}

export function ToolOption({ checked, label, hint, reason, danger, className = "", onChange, ...data }: {
  checked: boolean;
  label: string;
  hint?: ReactNode;
  reason?: string;
  danger?: boolean;
  className?: string;
  onChange: (checked: boolean) => void;
} & DataAttributes) {
  return (
    <button
      {...data}
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-disabled={!!reason || undefined}
      title={reason}
      onClick={() => { if (!reason) onChange(!checked); }}
      className={`flex items-start gap-2.5 shrink-0 px-3 py-2.5 text-left aria-disabled:opacity-50 ${className}`}
    >
      <span className="mt-0.5"><CheckboxBox checked={checked} /></span>
      <span className="min-w-0">
        <span className={`block text-sm font-medium ${danger ? "text-(--t-status-error)" : "text-(--t-text-primary)"}`}>{label}</span>
        {hint && <span className="block text-xs text-(--t-text-dim)">{hint}</span>}
      </span>
    </button>
  );
}

export function ToolChoice({ checked, label, detail, blocked, danger, onPick, ...data }: {
  checked: boolean; label: string; detail?: string | null; blocked?: string; danger?: boolean; onPick: () => void;
} & DataAttributes) {
  return (
    <button
      {...data}
      type="button"
      role="radio"
      aria-checked={checked}
      aria-disabled={!!blocked || undefined}
      title={blocked}
      onClick={() => { if (!blocked) onPick(); }}
      className="flex items-start gap-2.5 w-full min-w-0 px-3 py-1.5 text-left hover:bg-(--t-bg-hover) aria-disabled:opacity-50"
    >
      <Icon
        icon={checked ? "lucide:circle-dot" : "lucide:circle"}
        width={14}
        className={`shrink-0 mt-0.5 ${checked ? "text-(--t-accent)" : "text-(--t-text-dim)"}`}
      />
      <span className="min-w-0">
        <span className={`block truncate text-sm ${danger ? "text-(--t-status-error)" : "text-(--t-text-primary)"}`}>{label}</span>
        {detail && <span className="block text-xs text-(--t-text-dim)">{detail}</span>}
      </span>
    </button>
  );
}

export function WarnLine({ children, className = "", ...data }: { children: ReactNode; className?: string } & DataAttributes) {
  return (
    <p {...data} className={`flex items-start gap-1.5 text-xs text-(--t-status-warning) ${className}`}>
      <Icon icon="lucide:triangle-alert" width={12} className="shrink-0 mt-0.5" />
      <span className="min-w-0 wrap-break-word">{children}</span>
    </p>
  );
}

export function ToolOptionRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-3 py-2 border-t border-t-(--t-border)">
      <span className="flex-1 min-w-0 text-xs text-(--t-text-secondary)">{label}</span>
      {children}
    </div>
  );
}

export function ToolNote({ children, warn, ...rest }: { children: ReactNode; warn?: boolean } & HTMLAttributes<HTMLParagraphElement> & DataAttributes) {
  return (
    <p {...rest} className={`flex items-start gap-2 px-3 py-2 border-t border-t-(--t-border) text-xs ${warn ? "text-(--t-status-warning)" : "text-(--t-text-dim)"}`}>
      <Icon icon={warn ? "lucide:triangle-alert" : "lucide:info"} width={14} className="shrink-0 mt-px" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

export function ToolRunButton({ label, icon, blocked, mobile, onRun, variant = "accent", iconSize = 16, ...data }: {
  label: string; icon: string; blocked: string | null; mobile: boolean; onRun: () => void; variant?: ToolbarVariant; iconSize?: number;
} & DataAttributes) {
  return (
    <ToolbarButton
      {...data}
      variant={variant}
      icon={icon}
      iconSize={iconSize}
      label={label}
      className={mobile ? "w-full justify-center" : ""}
      aria-disabled={!!blocked || undefined}
      title={blocked ?? undefined}
      onClick={() => { if (!blocked) onRun(); }}
    />
  );
}

export function ToolIdleFooter({ blocked, mobile, children }: { blocked: string | null; mobile: boolean; children: ReactNode }) {
  return (
    <div className={`flex gap-3 ${mobile ? "flex-col-reverse items-stretch" : "items-center justify-end"}`}>
      {blocked && <span className="min-w-0 text-xs text-(--t-text-dim)">{blocked}</span>}
      {children}
    </div>
  );
}
