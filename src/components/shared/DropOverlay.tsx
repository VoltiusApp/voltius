import { Icon } from "@iconify/react";

export function DropOverlay({ label, align = "center" }: { label: string; align?: "center" | "top" }) {
  return (
    <div
      className={`absolute inset-0 z-20 flex justify-center rounded-sm pointer-events-none ${align === "top" ? "items-start pt-4" : "items-center"}`}
      style={{ background: "color-mix(in srgb, var(--t-accent) 12%, transparent)", border: "2px solid var(--t-accent)" }}
    >
      <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-(--t-bg-card) border border-(--t-accent)">
        <Icon icon="lucide:arrow-down-to-line" width={14} className="text-(--t-accent)" />
        <span className="text-xs font-medium text-(--t-accent)">{label}</span>
      </div>
    </div>
  );
}
