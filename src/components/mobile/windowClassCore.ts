/** Material 3 window size classes, in layout px. */
export type WindowClass = "compact" | "medium" | "expanded";

export const MEDIUM_MIN = 600;
export const EXPANDED_MIN = 840;

/**
 * `screenShortSide` is the shorter side of the whole screen in viewport px: a phone stays compact when
 * it is turned sideways. The screen and not the window, whose height shrinks when a keyboard opens.
 */
export function windowClass(layoutWidth: number, screenShortSide: number): WindowClass {
  if (layoutWidth < MEDIUM_MIN || screenShortSide < MEDIUM_MIN) return "compact";
  return layoutWidth >= EXPANDED_MIN ? "expanded" : "medium";
}
