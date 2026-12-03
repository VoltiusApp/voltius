import type { ReactNode } from "react";

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd
      className="flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded-md"
      style={{
        background: "color-mix(in srgb, #000000 22%, transparent)",
        color: "var(--t-text-secondary)",
        border: "1px solid color-mix(in srgb, #ffffff 7%, transparent)",
      }}
    >
      {children}
    </kbd>
  );
}
