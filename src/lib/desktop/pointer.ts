export interface PointerImage { canvas: HTMLCanvasElement; hotX: number; hotY: number }
export type Pointer = "none" | "default" | PointerImage;

/** WebKitGTK ignores the resolution of an image-set cursor: it stays full size and its hotspot moves. */
const honoursImageSet = () => !navigator.userAgent.includes("X11");

function shrink(image: HTMLCanvasElement, scale: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** CSS pixels per remote pixel. Follows the picture, but never shrinks below one screen pixel per remote
 *  pixel, where the pointer would be hard to see, and never grows. */
export const pointerScale = (pictureScale: number, dpr: number) => Math.min(Math.max(pictureScale, 1 / dpr), 1);

export function pointerCss(pointer: Pointer, scale: number): string {
  if (typeof pointer === "string") return pointer;
  const { canvas, hotX, hotY } = pointer;
  const hot = (at: number, size: number) => Math.floor(Math.min(at, size - 1) * scale);
  const tail = `${hot(hotX, canvas.width)} ${hot(hotY, canvas.height)}, default`;
  if (scale === 1) return `url(${canvas.toDataURL()}) ${tail}`;
  if (honoursImageSet()) return `image-set(url("${canvas.toDataURL()}") ${1 / scale}x) ${tail}`;
  return `url(${shrink(canvas, scale).toDataURL()}) ${tail}`;
}
