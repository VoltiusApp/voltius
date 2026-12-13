export type DropSide = "before" | "after";

export function dropZone(
  rect: { left: number; top: number; width: number; height: number },
  x: number,
  y: number,
  axis: "x" | "y",
  nestable: boolean,
): DropSide | "into" {
  const size = axis === "x" ? rect.width : rect.height;
  const offset = axis === "x" ? x - rect.left : y - rect.top;
  const fraction = size > 0 ? offset / size : 0;
  if (nestable && fraction >= 0.25 && fraction <= 0.75) return "into";
  return fraction < 0.5 ? "before" : "after";
}
