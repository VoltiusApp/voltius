import { Icon } from "@iconify/react";
import type { ReactNode } from "react";
import { useRipple } from "@/hooks/useRipple";
import { reasonTitle } from "@/components/shared/greyed";

interface Props {
  icon?: string;
  label: string;
  onClick: () => void;
  checked?: boolean;
  iconSize?: number;
  sublabel?: string;
  /** Native tooltip, for detail the row is too narrow to spell out. */
  title?: string;
  /**
   * Secondary control shown at the item's right edge. Kept a sibling of the
   * button, never a child — a button inside a button is invalid DOM.
   */
  trailing?: ReactNode;
  /**
   * `data-*` hooks for the row. The mobile screens are driven over CDP by
   * attribute selector, so a row that replaces a hand-written button has to
   * carry the same hook the button did.
   */
  dataAttrs?: Record<string, string>;
  disabled?: boolean;
  reason?: string | null;
  loading?: boolean;
}

export function DropdownMenuItem({ icon, label, onClick, checked, iconSize = 20, sublabel, title, trailing, dataAttrs, reason, loading = false, disabled = !!reason }: Props) {
  const { createRipple, rippleEls } = useRipple();
  const item = (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || loading}
      onPointerDown={createRipple}
      {...reasonTitle(reason, title)}
      {...dataAttrs}
      className={`w-full shrink-0 flex items-center gap-2.5 p-3 rounded-lg text-md font-medium-bold transition-colors whitespace-nowrap text-(--t-text-secondary) bg-transparent relative overflow-hidden ${disabled ? "opacity-50 cursor-not-allowed" : ""}`}
      onMouseEnter={(e) => {
        if (disabled || loading) return;
        (e.currentTarget as HTMLButtonElement).style.background = "var(--t-bg-card-hover)";
        (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-primary)";
      }}
      onMouseLeave={(e) => {
        (e.currentTarget as HTMLButtonElement).style.background = "transparent";
        (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-secondary)";
      }}
    >
      {rippleEls}
      {loading
        ? <Icon icon="lucide:loader-circle" width={iconSize} className="shrink-0 animate-spin" />
        : icon && <Icon icon={icon} width={iconSize} className="shrink-0" />}
      <span className="flex-1 min-w-0 text-left">
        <span className="block truncate text-(--t-text-primary)">{label}</span>
        {sublabel && <span className="block truncate text-[10px] text-(--t-text-dim)">{sublabel}</span>}
      </span>
      {checked && (
        <span className="[&_path]:stroke-[2.5]">
          <Icon icon="lucide:check" width={14} />
        </span>
      )}
    </button>
  );

  if (!trailing) return item;
  return (
    <div className="group relative flex items-center">
      {item}
      <div className="absolute right-2 flex items-center">{trailing}</div>
    </div>
  );
}
