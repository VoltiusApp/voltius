// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { pointerCss, pointerScale, type PointerImage } from "./pointer";

const image = (width = 32, height = 32, hotX = 10, hotY = 7): PointerImage => {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return { canvas, hotX, hotY };
};

vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(function (this: HTMLCanvasElement) {
  return `data:${this.width}x${this.height}`;
});
vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
const agent = vi.spyOn(navigator, "userAgent", "get");
afterEach(() => agent.mockReset());

test("a standard screen shows the pointer as it came", () => {
  expect(pointerCss(image(), 1)).toBe("url(data:32x32) 10 7, default");
  expect(pointerCss("none", 0.5)).toBe("none");
});

test("a high-resolution screen keeps every pixel and scales the hotspot", () => {
  agent.mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15");
  expect(pointerCss(image(), 0.5)).toBe('image-set(url("data:32x32") 2x) 5 3, default');
});

test("WebKitGTK gets a smaller image instead", () => {
  agent.mockReturnValue("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15");
  expect(pointerCss(image(), 0.5)).toBe("url(data:16x16) 5 3, default");
});

test("a hotspot outside the image stays inside it", () => {
  expect(pointerCss(image(8, 8, 20, 20), 1)).toBe("url(data:8x8) 7 7, default");
});

test("the pointer follows the picture between one screen pixel per remote pixel and its own size", () => {
  expect(pointerScale(0.5, 2)).toBe(0.5);
  expect(pointerScale(0.75, 2)).toBe(0.75);
  expect(pointerScale(0.2, 2)).toBe(0.5);
  expect(pointerScale(1.6, 2)).toBe(1);
  expect(pointerScale(0.4, 1)).toBe(1);
});
