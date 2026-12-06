import type { CSSProperties } from "react";

export const tint = (color: string, percent: number) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;

export const choiceHover = (selected: boolean) => (selected ? "" : " hover-edge");

export const selectableChipStyle = (active: boolean, rest = "var(--t-bg-elevated)"): CSSProperties => ({
  background: active ? tint("var(--t-accent)", 15) : rest,
  border: `1px solid ${active ? "var(--t-accent)" : "transparent"}`,
  color: active ? "var(--t-accent)" : "var(--t-text-secondary)",
});
