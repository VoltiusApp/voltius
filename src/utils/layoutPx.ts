import { useUIStore } from "@/stores/uiStore";

/** UI scale is a CSS transform on #root, so pointer distances and client rects come in scaled
 *  viewport pixels, while the widths we store and set are in unscaled layout pixels. */
export function toLayoutPx(viewportPx: number): number {
  return viewportPx / useUIStore.getState().uiScale;
}
