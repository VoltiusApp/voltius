/** Material 3 window size classes, in layout px. */
export type WindowClass = "compact" | "medium" | "expanded";

export const MEDIUM_MIN = 600;
export const EXPANDED_MIN = 840;

export function windowClass(layoutWidth: number): WindowClass {
  if (layoutWidth >= EXPANDED_MIN) return "expanded";
  if (layoutWidth >= MEDIUM_MIN) return "medium";
  return "compact";
}
