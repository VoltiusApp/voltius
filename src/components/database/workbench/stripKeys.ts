// Keyboard behaviour shared by the session strip and the tab strip: Enter or
// Space selects, the arrow keys move focus along the tablist, Delete closes.
import type { KeyboardEvent } from "react";

function focusSibling(current: HTMLElement, delta: number) {
  const list = current.closest('[role="tablist"]');
  const tabs = [...(list?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
  if (!tabs.length) return;
  tabs[(tabs.indexOf(current) + delta + tabs.length) % tabs.length].focus();
}

export function stripTabKeyDown(
  e: KeyboardEvent<HTMLElement>,
  actions: { select: () => void; close: () => void },
): void {
  if (e.target !== e.currentTarget) return;
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    actions.select();
  } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
    e.preventDefault();
    focusSibling(e.currentTarget, e.key === "ArrowRight" ? 1 : -1);
  } else if (e.key === "Delete") {
    e.preventDefault();
    actions.close();
  }
}

/** Middle-click closes; the mousedown default (autoscroll) is suppressed. */
export const middleClickClose = (close: () => void) => ({
  onMouseDown: (e: React.MouseEvent) => {
    if (e.button === 1) e.preventDefault();
  },
  onAuxClick: (e: React.MouseEvent) => {
    if (e.button === 1) close();
  },
});
