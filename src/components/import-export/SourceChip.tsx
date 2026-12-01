import type { ReactNode } from "react";
import { choiceHover } from "@/components/shared/selectableChip";

export function SourceChip({ active, dimmed = false, onClick, children }: { active: boolean; dimmed?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-sm font-medium transition-colors${choiceHover(active)}${dimmed ? " opacity-50" : ""}`}
      style={{
        background: active ? "color-mix(in srgb, var(--t-accent) 12%, transparent)" : "var(--t-bg-elevated)",
        border: `1px solid ${active ? "var(--t-accent)" : "var(--t-border-hover)"}`,
        color: active ? "var(--t-accent)" : "var(--t-text-primary)",
      }}
    >
      {children}
    </button>
  );
}
