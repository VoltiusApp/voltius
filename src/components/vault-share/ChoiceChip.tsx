import { choiceHover, selectableChipStyle } from "@/components/shared/selectableChip";
import { reasonTitle } from "@/components/shared/greyed";

export function ChoiceChip({
  label,
  selected,
  onClick,
  disabledReason,
  className = "px-2.5 py-1 text-[11px] rounded-lg",
  restBackground,
}: {
  label: string;
  selected: boolean;
  onClick: () => void;
  disabledReason?: string;
  className?: string;
  restBackground?: string;
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={selected}
      disabled={!!disabledReason}
      {...reasonTitle(disabledReason)}
      className={`${className} disabled:opacity-50 disabled:cursor-not-allowed${choiceHover(selected)}`}
      style={selectableChipStyle(selected, restBackground)}
    >
      {label}
    </button>
  );
}
