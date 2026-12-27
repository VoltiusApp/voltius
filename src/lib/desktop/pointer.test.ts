// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { pointerCss, pointerScale, type PointerImage } from "./pointer";

const image = (size = 32, hotX = 10, hotY = 7): PointerImage => {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  return { canvas, hotX, hotY };
};

vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(function (this: HTMLCanvasElement) {
  return `data:${this.width}x${this.height}`;
});
vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

test.each([true, false])("a standard screen shows the pointer as it came (image-set: %s)", (imageSet) => {
  expect(pointerCss(image(), 1, imageSet)).toBe('url("data:32x32") 10 7, default');
  expect(pointerCss("none", 0.5, imageSet)).toBe("none");
});

test("a high-resolution screen keeps every pixel and scales the hotspot", () => {
  expect(pointerCss(image(), 0.5, true)).toBe('image-set(url("data:32x32") 2x) 5 3, default');
});

test("without image-set the image itself gets smaller", () => {
  expect(pointerCss(image(), 0.5, false)).toBe('url("data:16x16") 5 3, default');
});

test("the hotspot stays inside the image that is drawn", () => {
  expect(pointerCss(image(8, 20, 20), 1, true)).toBe('url("data:8x8") 7 7, default');
  expect(pointerCss(image(31, 30, 30), 1 / 3, false)).toBe('url("data:10x10") 9 9, default');
});

test("the pointer follows the picture between one screen pixel per remote pixel and its own size", () => {
  expect(pointerScale(0.5, 2)).toBe(0.5);
  expect(pointerScale(0.75, 2)).toBe(0.75);
  expect(pointerScale(0.2, 2)).toBe(0.5);
  expect(pointerScale(1.6, 2)).toBe(1);
  expect(pointerScale(0.4, 1)).toBe(1);
});
