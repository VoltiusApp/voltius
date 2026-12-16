import { createContext, useContext } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { reasonTitle } from "@/components/shared/greyed";

interface Props {
  icon: string;
  title: string;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  danger?: boolean;
  /** When true (default) the button stays invisible until the card is hovered or focused; its space is always reserved. */
  reveal?: boolean;
  width?: number;
  iconClassName?: string;
  disabled?: boolean;
  reason?: string | null;
}

const REVEAL = "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100";

// Pointer and keyboard focus share one state, and it is plain CSS (no per-button JS handlers).
const NEUTRAL_HOVER = "enabled:hover:text-(--t-text-primary) enabled:hover:bg-white/10 enabled:focus-visible:text-(--t-text-primary) enabled:focus-visible:bg-white/10";
const DANGER_HOVER = "enabled:hover:text-(--t-status-error) enabled:hover:bg-(--t-status-error)/18 enabled:focus-visible:text-(--t-status-error) enabled:focus-visible:bg-(--t-status-error)/18";

export function CardActionButton({ icon, title, onClick, danger, reveal = true, width = 18, iconClassName, reason, disabled = !!reason }: Props) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={(e) => { e.stopPropagation(); onClick(e); }}
      onDoubleClick={(e) => e.stopPropagation()}
      className={`flex ${reveal ? REVEAL : ""} items-center justify-center p-1.5 rounded-lg transition-colors text-(--t-text-secondary) disabled:opacity-40 disabled:cursor-not-allowed ${danger ? DANGER_HOVER : NEUTRAL_HOVER}`}
      {...reasonTitle(reason, title)}
      aria-label={reason || title}
    >
      <Icon icon={icon} width={width} className={iconClassName} />
    </button>
  );
}

/** Opens the card's own context menu; provided by the card that owns the menu. */
export const CardMenuContext = createContext<((e: React.MouseEvent<HTMLElement>) => void) | null>(null);

export function CardMenuButton({ width = 18 }: { width?: number }) {
  const { t } = useTranslation();
  const openMenu = useContext(CardMenuContext);
  if (!openMenu) return null;
  return (
    <CardActionButton
      icon="lucide:ellipsis"
      title={t("common.action.moreOptions")}
      reveal={false}
      width={width}
      onClick={openMenu}
    />
  );
}

export function CardPinButton({ color, title, onClick, width = 14 }: {
  color: string;
  title: string;
  onClick: () => void;
  width?: number;
}) {
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      onDoubleClick={(e) => e.stopPropagation()}
      className="shrink-0 flex items-center p-1 -m-1 rounded-md transition-colors"
      style={{ color }}
      title={title}
      aria-label={title}
    >
      <Icon icon="lucide:pin" width={width} />
    </button>
  );
}
