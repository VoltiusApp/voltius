import { pinchRatio } from "@/utils/pinchZoom";

export type Zoom = "fit" | number;

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;
const STEP = 1.25;

export interface Size {
  w: number;
  h: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The scale that fits `image` inside `box`, never above 1 so small images stay sharp. */
export function fitScale(image: Size, box: Size): number {
  if (!image.w || !image.h || !box.w || !box.h) return 1;
  return Math.min(1, box.w / image.w, box.h / image.h);
}

export function effectiveScale(zoom: Zoom, image: Size, box: Size): number {
  return zoom === "fit" ? fitScale(image, box) : zoom;
}

export function stepZoom(scale: number, dir: 1 | -1): number {
  return Math.round(clamp(dir > 0 ? scale * STEP : scale / STEP, MIN_ZOOM, MAX_ZOOM) * 100) / 100;
}

/** A mouse wheel notch is one step, the many small events of a trackpad pinch add up to its size. */
export function wheelZoom(scale: number, wheel: Pick<WheelEvent, "deltaY" | "deltaMode">): number {
  return clamp(scale * clamp(pinchRatio(wheel), 1 / STEP, STEP), MIN_ZOOM, MAX_ZOOM);
}

/** Where to scroll after a zoom so the point under the cursor stays put. */
export function anchoredScroll(scroll: number, pointer: number, from: number, to: number): number {
  return Math.max(0, ((scroll + pointer) * to) / from - pointer);
}
