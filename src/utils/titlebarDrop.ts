import type { DropTarget } from "@/stores/dragStore";
import type { TabStripOrientation } from "@/hooks/useTabStripScroll";

/** Which slot a pointer over the tab strip aims at. Off a tab (gaps, the cue
 * itself) it picks by position, because the cue shifts tabs and a fallback to
 * the end would oscillate. */
export function titlebarDropSlot(
  strip: HTMLElement,
  target: HTMLElement,
  x: number,
  y: number,
  orientation: TabStripOrientation = "horizontal",
): DropTarget {
  const hovered = target.closest<HTMLElement>("[data-titlebar-key]");
  const tab = hovered && strip.contains(hovered) ? hovered : null;
  const candidates = tab ? [tab] : [...strip.querySelectorAll<HTMLElement>("[data-titlebar-key]")];
  const next = candidates.find((el) => {
    const rect = el.getBoundingClientRect();
    return orientation === "vertical" ? y < rect.top + rect.height / 2 : x < rect.left + rect.width / 2;
  });
  if (next) return { type: "titlebar", targetKey: next.dataset.titlebarKey ?? null, placement: "before" };
  return { type: "titlebar", targetKey: tab?.dataset.titlebarKey ?? null, placement: "after" };
}
