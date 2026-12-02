import type { HTMLAttributes } from "react";

export function StatusStrip({ borderTopColor = "var(--t-border)", className = "", style, ...rest }: HTMLAttributes<HTMLDivElement> & { borderTopColor?: string }) {
  return (
    <div
      className={`flex items-center justify-between px-3 shrink-0 ${className}`}
      style={{ height: 24, background: "var(--t-bg-status-bar)", borderTop: `1px solid ${borderTopColor}`, fontSize: 11, ...style }}
      {...rest}
    />
  );
}
