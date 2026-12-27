export interface PointerImage { canvas: HTMLCanvasElement; hotX: number; hotY: number }
export type Pointer = "none" | "default" | PointerImage;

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

/** `imageSet` false for WebKitGTK, which ignores an image-set cursor's resolution but still moves its hotspot. */
export function pointerCss(pointer: Pointer, scale: number, imageSet: boolean): string {
  if (typeof pointer === "string") return pointer;
  const { canvas, hotX, hotY } = pointer;
  const image = imageSet || scale === 1 ? canvas : shrink(canvas, scale);
  const drawn = image === canvas ? scale : 1;
  const hot = (at: number, size: number) => Math.floor(Math.min(at * scale, (size - 1) * drawn));
  const url = `url("${image.toDataURL()}")`;
  const source = drawn === 1 ? url : `image-set(${url} ${1 / scale}x)`;
  return `${source} ${hot(hotX, image.width)} ${hot(hotY, image.height)}, default`;
}
