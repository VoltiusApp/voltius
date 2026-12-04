import { choiceHover, selectableChipStyle } from "@/components/shared/selectableChip";

export function ChoiceChip({
  label,
  selected,
  onClick,
  disabledReason,
  className = "px-2.5 py-1 text-[11px]",
}: {
  label: string;
  selected: boolean;
  onClick: () => void;
  disabledReason?: string;
  className?: string;
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={selected}
      disabled={!!disabledReason}
      title={disabledReason}
      className={`${className} rounded-lg disabled:opacity-50 disabled:cursor-not-allowed${choiceHover(selected)}`}
      style={selectableChipStyle(selected)}
    >
      {label}
    </button>
  );
}
