import { Icon } from "@iconify/react";

interface DropOverlayProps { label: string; align?: "center" | "top"; disabled?: boolean }

export function DropOverlay({ label, align = "center", disabled = false }: DropOverlayProps) {
  const tone = disabled ? "var(--t-border)" : "var(--t-accent)";
  return (
    <div
      className={`absolute inset-0 z-20 flex justify-center rounded-sm pointer-events-none ${align === "top" ? "items-start pt-4" : "items-center"}`}
      style={{ background: `color-mix(in srgb, ${tone} 12%, transparent)`, border: `2px solid ${tone}` }}
    >
      <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-(--t-bg-card) border" style={{ borderColor: tone, color: disabled ? "var(--t-text-dim)" : "var(--t-accent)" }}>
        <Icon icon={disabled ? "lucide:ban" : "lucide:arrow-down-to-line"} width={14} />
        <span className="text-xs font-medium">{label}</span>
      </div>
    </div>
  );
}
