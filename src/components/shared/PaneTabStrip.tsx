import type { CSSProperties, PointerEvent, ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { fadeMask, useTabStripScroll } from "@/hooks/useTabStripScroll";

/** A strip of tabs along the top of a pane: `leading` stays pinned, the tabs scroll, `trailing` follows them. */
export function PaneTabStrip({ activeKey, leading, trailing, children }: {
  activeKey: string;
  leading?: ReactNode;
  trailing?: ReactNode;
  children: ReactNode;
}) {
  const strip = useTabStripScroll(activeKey);
  return (
    <div
      className="flex items-stretch text-xs shrink-0"
      style={{ borderBottom: "1px solid var(--t-border)", background: "var(--t-bg-elevated)", minHeight: "34px" }}
    >
      {leading}
      <div ref={strip.ref} role="tablist" className="flex items-stretch min-w-0 overflow-x-auto scrollbar-none" style={fadeMask(strip.overflow)}>
        {children}
      </div>
      {trailing}
    </div>
  );
}

export const paneTabStyle = (active: boolean): CSSProperties => ({
  color: active ? "var(--t-text-primary)" : "var(--t-text-dim)",
  background: active ? "var(--t-bg-card)" : "transparent",
  borderTop: active ? "2px solid var(--t-accent)" : "2px solid transparent",
  borderRight: "1px solid var(--t-border)",
});

export function PaneTab({ id, active, icon, iconClassName = "opacity-80", label, title, dot, outlined, onSelect, onClose, onDoubleClick, onPointerDown, children }: {
  id: string;
  active: boolean;
  icon: string;
  iconClassName?: string;
  label: string;
  title?: string;
  /** A coloured dot before the label, for unsaved or staged changes. */
  dot?: string;
  outlined?: boolean;
  onSelect: () => void;
  onClose: () => void;
  onDoubleClick?: () => void;
  onPointerDown?: (e: PointerEvent<HTMLDivElement>) => void;
  /** Shown in place of the label, such as a rename field. */
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="tab"
      aria-selected={active}
      data-strip-active={active}
      data-tab-id={id}
      className="group relative flex items-center gap-1.5 shrink-0 pl-2.5 pr-1.5 cursor-pointer transition-colors"
      style={{ maxWidth: "200px", ...paneTabStyle(active), boxShadow: outlined ? "inset 0 0 0 2px var(--t-accent)" : undefined }}
      title={title ?? label}
      onClick={onSelect}
      onDoubleClick={onDoubleClick}
      onAuxClick={(e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        onClose();
      }}
      onPointerDown={onPointerDown}
    >
      <Icon icon={icon} width={14} className={`shrink-0 ${iconClassName}`} />
      {dot && <span className="shrink-0" style={{ width: 6, height: 6, borderRadius: "50%", background: dot }} />}
      {children ?? <span className="truncate min-w-0">{label}</span>}
      <button
        type="button"
        className={`shrink-0 ml-0.5 rounded transition-opacity ${active ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}
        title={t("common.action.close")}
        aria-label={t("common.action.close")}
        style={{ color: "var(--t-text-dim)" }}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => { e.stopPropagation(); onClose(); }}
      >
        <Icon icon="lucide:x" width={13} />
      </button>
    </div>
  );
}
