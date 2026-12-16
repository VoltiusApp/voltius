import { memo } from "react";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "@/components/shared/ContextMenu";
import { CardMenuContext } from "@/components/shared/CardActionButton";

interface BaseCardProps {
  isSelected?: boolean;
  isEditing?: boolean;
  isActive?: boolean;
  isFocused?: boolean;
  isList?: boolean;
  glass?: boolean;
  onClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
  onDoubleClick?: () => void;
  contextMenuItems?: ContextMenuItem[];
  /** Shown instead of contextMenuItems when the card is selected and multiple items are selected */
  bulkContextMenuItems?: ContextMenuItem[];
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  onPointerDown?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  "data-card"?: boolean | string;
  "data-host-card"?: string;
  "data-connection-id"?: string;
  "data-selectable-id"?: string;
}

export const GLASS_BG = "linear-gradient(140deg, rgba(255,255,255,0.07) 0%, rgba(255,255,255,0.02) 45%, transparent 100%), color-mix(in srgb, var(--t-bg-card) 68%, transparent)";
export const GLASS_BG_HOVER = "linear-gradient(140deg, rgba(255,255,255,0.11) 0%, rgba(255,255,255,0.03) 45%, transparent 100%), color-mix(in srgb, var(--t-bg-card) 80%, transparent)";
export const GLASS_SHADOW = "var(--t-ring), var(--t-elev-1), var(--t-highlight)";
export const GLASS_SHADOW_HOVER = "var(--t-ring-strong), var(--t-elev-1-hover), var(--t-highlight-strong)";
export const GLASS_CARD_STYLE: React.CSSProperties = {
  background: GLASS_BG,
  backdropFilter: "blur(12px) saturate(1.5)",
  WebkitBackdropFilter: "blur(12px) saturate(1.5)",
  boxShadow: GLASS_SHADOW,
  border: "2px solid transparent",
};

export const BaseCard = memo(function BaseCard({
  isSelected,
  isEditing,
  isActive,
  isFocused,
  isList,
  glass,
  onClick,
  onDoubleClick,
  contextMenuItems,
  bulkContextMenuItems,
  children,
  className = "",
  style,
  onPointerDown,
  onMouseEnter,
  onMouseLeave,
  "data-card": dataCard,
  "data-host-card": dataHostCard,
  "data-connection-id": dataConnectionId,
  "data-selectable-id": dataSelectableId,
}: BaseCardProps) {
  const { pos, open, openAt, close } = useContextMenu();
  const activeMenuItems = isSelected && bulkContextMenuItems?.length ? bulkContextMenuItems : contextMenuItems;
  const openMenuFrom = (e: React.MouseEvent<HTMLElement>) => {
    openAt(e.currentTarget.getBoundingClientRect());
    if (!isSelected) onClick?.(e as React.MouseEvent<HTMLDivElement>);
  };

  const activeBorderColor = isEditing || isSelected ? "var(--t-accent)" : "transparent";
  const focusBoxShadow = isFocused && !isSelected && !isEditing ? "inset 0 0 0 2px var(--t-accent)" : "none";
  const showOverlay = isEditing || isSelected || isFocused;

  const glassStyle: React.CSSProperties = glass ? GLASS_CARD_STYLE : { border: "2px solid transparent" };

  return (
    <>
      <div
        data-card={dataCard}
        data-host-card={dataHostCard}
        data-connection-id={dataConnectionId}
        data-selectable-id={dataSelectableId}
        role={onClick ? "button" : undefined}
        tabIndex={onClick ? -1 : undefined}
        aria-pressed={onClick ? !!isSelected : undefined}
        aria-current={isFocused ? "true" : undefined}
        onKeyDown={onClick ? (e) => {
          // Enter / Space select the card, like a click. Connecting stays on double-click and the list shortcuts.
          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            e.stopPropagation();
            onClick(e as unknown as React.MouseEvent<HTMLDivElement>);
          }
        } : undefined}
        className={`group relative flex items-center px-3 cursor-pointer transition-all duration-150 ${glass ? "" : "bg-(--t-bg-card)"} ${isList ? "gap-2.5 py-2.5 rounded-xl" : "gap-4 py-3 rounded-2xl"} ${className}`}
        style={{ ...glassStyle, ...style }}
        onPointerDown={onPointerDown}
        onClick={onClick ? (e) => { e.stopPropagation(); onClick(e); } : undefined}
        onDoubleClick={onDoubleClick}
        onContextMenu={activeMenuItems?.length ? (e) => { e.stopPropagation(); open(e); if (!isSelected) onClick?.(e); } : undefined}
        onMouseEnter={(e) => {
          e.currentTarget.style.background = glass ? GLASS_BG_HOVER : "var(--t-bg-card-hover)";
          if (!isActive && !isSelected && !isEditing && !isFocused) {
            e.currentTarget.style.boxShadow = glass ? GLASS_SHADOW_HOVER : "inset 0 0 0 1px var(--t-card-ring), var(--t-card-shadow)";
          }
          onMouseEnter?.();
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = glass ? GLASS_BG : "var(--t-bg-card)";
          e.currentTarget.style.boxShadow = glass ? GLASS_SHADOW : "none";
          onMouseLeave?.();
        }}
      >
        <CardMenuContext.Provider value={activeMenuItems?.length ? openMenuFrom : null}>
          {children}
        </CardMenuContext.Provider>
        {showOverlay && (
          <div
            className="absolute inset-[-2px] rounded-2xl border-2 pointer-events-none"
            style={{ borderColor: activeBorderColor, boxShadow: focusBoxShadow }}
          />
        )}
      </div>

      {pos && !!activeMenuItems?.length && (
        <ContextMenu items={activeMenuItems} pos={pos} onClose={close} />
      )}
    </>
  );
});
