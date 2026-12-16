import type { CSSProperties } from "react";

type Target = { currentTarget: HTMLElement };

/**
 * Pointer + keyboard-focus state handlers for controls whose resting colours are inline styles
 * (a class `hover:` rule cannot beat an inline style). One helper instead of a hand-written
 * onMouseEnter/onMouseLeave pair per button, and it answers keyboard focus too, so a
 * Tab-focused control gets the same cue as a hovered one.
 */
export function hoverTone(on: CSSProperties, off: CSSProperties) {
  const apply = (style: CSSProperties) => (e: Target) => { Object.assign(e.currentTarget.style, style); };
  const focusVisible = (e: Target) => {
    // A pointer click also focuses a button; only keyboard focus (what :focus-visible matches) lights it up.
    try { return e.currentTarget.matches(":focus-visible"); } catch { return true; }
  };
  return {
    onMouseEnter: apply(on),
    onMouseLeave: apply(off),
    onFocus: (e: Target) => { if (focusVisible(e)) apply(on)(e); },
    onBlur: apply(off),
  };
}
