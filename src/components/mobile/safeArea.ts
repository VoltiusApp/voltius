import type { CSSProperties } from "react";

/** Keeps a full-screen mobile overlay clear of the status bar, cutouts and the gesture bar. */
export const SAFE_AREA_PADDING: CSSProperties = {
  paddingTop: "var(--vt-safe-top)",
  paddingBottom: "var(--vt-safe-bottom)",
  paddingLeft: "var(--vt-safe-left)",
  paddingRight: "var(--vt-safe-right)",
};
