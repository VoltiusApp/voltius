import { useUIStore } from "@/stores/uiStore";

/** UI scale is a CSS transform on #root, so pointer distances and client rects come in scaled
 *  viewport pixels, while the widths we store and set are in unscaled layout pixels. */
export function toLayoutPx(viewportPx: number): number {
  return viewportPx / useUIStore.getState().uiScale;
}

/** Where the pointer is inside `el`, in layout pixels. */
export function toLayoutPoint(el: Element, { clientX, clientY }: { clientX: number; clientY: number }): { x: number; y: number } {
  const { left, top } = el.getBoundingClientRect();
  return { x: toLayoutPx(clientX - left), y: toLayoutPx(clientY - top) };
}
