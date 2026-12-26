// Plain accent drops to 3.4:1 on Voltius Light's status bar; this mix clears 4.5:1 in every built-in theme.
const ACTION_TEXT = "color-mix(in srgb, var(--t-accent) 70%, var(--t-text-bright))";

const SIZES = {
  strip: "px-2 h-6 rounded-[6px] text-[12.5px]",
  row: "px-2 h-6 rounded-[6px] text-xs",
  touch: "vt-hit px-3 h-10 rounded-full text-sm",
};

/** An action spelled out as a word, for rows and toasts where an icon would not explain itself. */
export function TextActionButton({ label, onClick, disabled = false, tone = "accent", size = "row" }: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  tone?: "accent" | "muted";
  size?: keyof typeof SIZES;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`shrink-0 ${SIZES[size]} font-medium transition-colors hover:bg-(--t-bg-elevated) disabled:opacity-50 disabled:pointer-events-none`}
      style={{ color: tone === "accent" ? ACTION_TEXT : "var(--t-text-muted)" }}
    >
      {label}
    </button>
  );
}
