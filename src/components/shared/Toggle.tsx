import { haptic, toggleHaptic } from "@/lib/haptics";

interface ToggleProps {
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  "aria-label"?: string;
}

export function Toggle({ checked, onChange, disabled, "aria-label": ariaLabel }: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      data-row-control
      onClick={() => { haptic(toggleHaptic(!checked)); onChange(!checked); }}
      className="relative shrink-0 rounded-full transition-colors duration-200 disabled:opacity-40 disabled:cursor-not-allowed"
      style={{
        width: "2.4rem",
        height: "1.333rem",
        background: checked ? "var(--t-accent)" : "var(--t-bg-input)",
        // Off state needs a 3:1 edge against the surface (WCAG 1.4.11); the faint ring alone is not enough.
        boxShadow: checked ? "var(--t-ring)" : "inset 0 0 0 1px color-mix(in srgb, var(--t-text-muted) 70%, transparent)",
      }}
    >
      <span
        className="absolute rounded-full transition-transform duration-200"
        style={{
          width: "1.067rem",
          height: "1.067rem",
          top: "0.133rem",
          left: "0.133rem",
          transform: checked ? "translateX(1.067rem)" : "translateX(0)",
          background: "#fff",
          boxShadow: "0 1px 2px rgba(0,0,0,0.3)",
        }}
      />
    </button>
  );
}
