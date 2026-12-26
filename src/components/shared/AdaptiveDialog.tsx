import { Icon } from "@iconify/react";
import type { CSSProperties, ReactNode } from "react";
import BottomSheet from "@/components/mobile/sheets/BottomSheet";
import { useIsMobile } from "@/utils/platform";
import { Modal, ModalCard } from "./Modal";
import { reasonTitle } from "./greyed";

export type DialogTone = "danger" | "warning" | "primary";

export const DIALOG_TONES: Record<DialogTone, { accent: string; icon: string }> = {
  danger: { accent: "var(--t-status-error)", icon: "lucide:triangle-alert" },
  warning: { accent: "var(--t-status-warning)", icon: "lucide:lock" },
  primary: { accent: "var(--t-accent)", icon: "lucide:info" },
};

/** A centred card on desktop, a bottom sheet on phones. `title`/`subtitle` head both;
 *  `desktopHeader` replaces the standard desktop header only. */
export function AdaptiveDialog({ onClose, onEnter, title, subtitle, icon, accent = DIALOG_TONES.primary.accent, className = "", style, solid, desktopHeader, footer, children }: {
  onClose: () => void;
  onEnter?: () => void;
  title?: string;
  desktopHeader?: ReactNode;
  subtitle?: string;
  icon?: string;
  accent?: string;
  className?: string;
  style?: CSSProperties;
  solid?: boolean;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const mobile = useIsMobile();
  if (mobile) {
    return (
      <BottomSheet title={title} onClose={onClose} footer={footer && <div className="px-4 pt-2 pb-3">{footer}</div>}>
        <div className="flex flex-col gap-3 px-2 py-1">
          {subtitle && <p className="text-xs text-(--t-text-dim)">{subtitle}</p>}
          {children}
        </div>
      </BottomSheet>
    );
  }
  return (
    <Modal onClose={onClose} onEnter={onEnter}>
      <ModalCard solid={solid} className={className} style={style}>
        {desktopHeader ?? (title && (
          <div className="flex items-center gap-3">
            {icon && (
              <div
                className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                style={{ background: `color-mix(in srgb, ${accent} 15%, transparent)` }}
              >
                <Icon icon={icon} width={16} style={{ color: accent }} />
              </div>
            )}
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-(--t-text-bright)">{title}</h2>
              {subtitle && <p className="text-xs text-(--t-text-dim)">{subtitle}</p>}
            </div>
          </div>
        ))}
        {children}
        {footer}
      </ModalCard>
    </Modal>
  );
}

/** Buttons in desktop order (cancel first); phones stack them full width, primary on top. */
export function DialogActions({ children, className = "" }: { children: ReactNode; className?: string }) {
  const mobile = useIsMobile();
  return <div className={`flex gap-2 ${mobile ? "flex-col-reverse" : "justify-end"} ${className}`}>{children}</div>;
}

const BUTTON_TONES = {
  danger: "btn btn-danger",
  warning: "btn btn-warning",
  primary: "btn btn-primary",
  secondary: "btn btn-secondary",
  ghost: "btn btn-ghost",
};

export function DialogButton({ tone, onClick, disabled, disabledReason, type = "button", compact, className = "", children, ...rest }: {
  tone: keyof typeof BUTTON_TONES;
  onClick?: () => void;
  disabled?: boolean;
  disabledReason?: string | null;
  type?: "button" | "submit";
  compact?: boolean;
  className?: string;
  children: ReactNode;
} & { [data: `data-${string}`]: string | boolean | undefined }) {
  const mobile = useIsMobile();
  const size = mobile ? "w-full py-3 rounded-xl text-sm" : compact ? "px-3 py-1.5 rounded-lg text-xs" : "px-4 py-2 rounded-lg text-sm";
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || !!disabledReason}
      {...reasonTitle(disabledReason)}
      className={`${BUTTON_TONES[tone]} ${size} font-medium ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

export function HeroDialog({ icon, title, body, ...rest }: Omit<Parameters<typeof AdaptiveDialog>[0], "title" | "subtitle" | "icon" | "desktopHeader"> & {
  icon?: string;
  title: string;
  body: string;
}) {
  const header = (
    <div className="flex items-start gap-3">
      {icon && (
        <div
          className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
          style={{ background: "rgba(99,102,241,0.1)", border: "1px solid rgba(99,102,241,0.2)" }}
        >
          <Icon icon={icon} width={20} style={{ color: "var(--t-accent)" }} />
        </div>
      )}
      <div>
        <h2 className="text-base font-semibold text-(--t-text-primary) mb-1">{title}</h2>
        <p className="text-sm text-(--t-text-muted) leading-relaxed">{body}</p>
      </div>
    </div>
  );
  return <AdaptiveDialog {...rest} title={title} subtitle={body} desktopHeader={header} />;
}

/** Header bar, scrolling body and footer bar on desktop; the plain sheet on phones. */
export function SectionedDialog({ onClose, onEnter, title, subtitle, icon, className = "", style, bodyClassName = "p-5", footer, children }: {
  onClose: () => void;
  onEnter?: () => void;
  title: string;
  subtitle?: string;
  icon?: string;
  className?: string;
  style?: CSSProperties;
  bodyClassName?: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const mobile = useIsMobile();
  if (mobile) return <AdaptiveDialog onClose={onClose} title={title} subtitle={subtitle} footer={footer}>{children}</AdaptiveDialog>;
  return (
    <AdaptiveDialog
      onClose={onClose}
      onEnter={onEnter}
      solid
      className={`flex flex-col overflow-hidden ${className}`}
      style={style}
      desktopHeader={
        <div className="flex items-center gap-2 px-5 py-4 border-b border-b-(--t-border) shrink-0">
          {icon && <Icon icon={icon} width={14} className="shrink-0 text-(--t-accent)" />}
          <div className="flex-1 min-w-0">
            <h2 className="text-sm font-semibold text-(--t-text-bright) truncate">{title}</h2>
            {subtitle && <p className="text-xs text-(--t-text-dim) truncate">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} className="w-7 h-7 flex items-center justify-center rounded-lg text-(--t-text-muted) hover:text-(--t-text-primary) transition-colors">
            <Icon icon="lucide:x" width={14} />
          </button>
        </div>
      }
      footer={footer && <div className="px-5 py-4 border-t border-t-(--t-border) shrink-0">{footer}</div>}
    >
      <div className={`flex-1 min-h-0 overflow-y-auto ${bodyClassName}`}>{children}</div>
    </AdaptiveDialog>
  );
}
