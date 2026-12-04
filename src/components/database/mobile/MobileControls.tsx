import type { ReactNode } from "react";
import { Icon } from "@iconify/react";
import { selectableChipStyle } from "@/components/shared/selectableChip";
import BottomSheet from "@/components/mobile/sheets/BottomSheet";
import { SheetActionRow } from "@/components/mobile/sheets/SheetActionRow";

export const explainOr = (reason: string | null | undefined, onLocked: (reason: string) => void, run: () => void) => () =>
  (reason ? onLocked(reason) : run());

/** `shrinks` lets the chip give way to its neighbours; `narrowLabel` replaces `label` on phones under 400px wide ("" leaves the icon). */
export function ChipButton({ icon, iconClassName, label, narrowLabel, ariaLabel, className, shrinks, disabled, onClick }: {
  icon?: string; iconClassName?: string; label: string; narrowLabel?: string; ariaLabel: string; className: string; shrinks?: boolean; disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-haspopup="listbox"
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      className={`${shrinks ? "min-w-0" : "shrink-0"} flex items-center gap-1.5 text-sm aria-disabled:opacity-50 ${className}`}
      style={selectableChipStyle(false)}
      onClick={onClick}
    >
      {icon && <Icon icon={icon} width={16} className={`shrink-0 ${iconClassName ?? ""}`} />}
      {narrowLabel !== undefined ? (
        <>
          <span className="truncate max-[399px]:hidden">{label}</span>
          {narrowLabel && <span className="truncate min-[400px]:hidden">{narrowLabel}</span>}
        </>
      ) : <span className="truncate">{label}</span>}
      <Icon icon="lucide:chevron-down" width={16} className="shrink-0" />
    </button>
  );
}

export function ChoiceSheet<T extends string | number>({ title, attr, options, value, onPick, onClose }: {
  title: string;
  attr: string;
  options: { value: T; label: string; sublabel?: string; disabled?: boolean }[];
  value: T;
  onPick: (v: T) => void;
  onClose: () => void;
}) {
  return (
    <BottomSheet title={title} onClose={onClose}>
      {options.map((o) => (
        <SheetActionRow
          key={o.value}
          attr={attr}
          it={{
            icon: o.value === value ? "lucide:circle-check" : "lucide:circle",
            label: o.label,
            hint: o.sublabel,
            disabled: o.disabled,
            slug: String(o.value),
            onTap: () => { onPick(o.value); onClose(); },
          }}
        />
      ))}
    </BottomSheet>
  );
}

export function BottomBar({ attr, status, gap = "gap-2", className = "", children }: {
  attr?: string; status?: ReactNode; gap?: string; className?: string; children: ReactNode;
}) {
  return (
    <div
      {...(attr ? { [`data-${attr}`]: "" } : {})}
      className={`shrink-0 flex items-center ${gap} px-4 py-3 border-t ${className}`}
      style={{ background: "var(--t-bg-chrome)", borderColor: "var(--t-border)" }}
    >
      {status !== undefined && (
        <span className="mr-auto min-w-0 text-sm font-semibold tabular-nums text-(--t-status-warning)" role="status">
          {status}
        </span>
      )}
      {children}
    </div>
  );
}
