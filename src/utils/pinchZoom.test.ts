// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { blockPageZoom, pinchRatio, pinchTarget } from "./pinchZoom";

let seen: string[] = [];
let off = () => {};
const terminal = document.createElement("div");
const diagram = document.createElement("div");
const inside = document.createElement("span");
Object.entries(pinchTarget).forEach(([name, value]) => diagram.setAttribute(name, value));
diagram.append(inside);
document.body.append(terminal, diagram);
// xterm ignores a wheel event that is already prevented when it arrives.
terminal.addEventListener("wheel", (e) => { if (!e.defaultPrevented) seen.push("terminal"); });
diagram.addEventListener("wheel", () => seen.push("diagram"));

beforeEach(() => {
  seen = [];
  off = blockPageZoom(document);
});
afterEach(() => off());

const wheel = (target: Element, init: WheelEventInit) => {
  const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event.defaultPrevented;
};
const key = (type: "keydown" | "keyup", ctrlKey: boolean) => document.body.dispatchEvent(new KeyboardEvent(type, { key: "Control", ctrlKey, bubbles: true }));

test("a pinch zooms neither the page nor reaches views that would scroll or type with it", () => {
  expect(wheel(terminal, { ctrlKey: true, deltaY: -3 })).toBe(true);
  expect(seen).toEqual([]);
});

test("a view that zooms gets the pinch", () => {
  expect(wheel(inside, { ctrlKey: true, deltaY: -3 })).toBe(true);
  expect(seen).toEqual(["diagram"]);
});

test("scrolling is left alone, and views get Ctrl+wheel with the key held before the page zoom is stopped", () => {
  expect(wheel(terminal, { deltaY: -100 })).toBe(false);
  key("keydown", true);
  expect(wheel(terminal, { ctrlKey: true, deltaY: -100 })).toBe(true);
  expect(seen).toEqual(["terminal", "terminal"]);
  key("keyup", false);
  expect(wheel(terminal, { ctrlKey: true, deltaY: -3 })).toBe(true);
  expect(seen).toHaveLength(2);
});

test("Ctrl pressed or released in another window is noticed", () => {
  document.body.dispatchEvent(new MouseEvent("pointermove", { ctrlKey: true, bubbles: true }));
  wheel(terminal, { ctrlKey: true, deltaY: -100 });
  expect(seen).toEqual(["terminal"]);
  window.dispatchEvent(new Event("blur"));
  wheel(terminal, { ctrlKey: true, deltaY: -3 });
  expect(seen).toEqual(["terminal"]);
});

test("a touch pinch, which sends no wheel events, is refused by CSS", () => {
  expect(document.documentElement.style.getPropertyValue("touch-action")).toBe("pan-x pan-y");
  off();
  expect(document.documentElement.style.getPropertyValue("touch-action")).toBe("");
  expect(wheel(terminal, { ctrlKey: true, deltaY: -3 })).toBe(false);
});

test("the zoom follows the fingers and a wheel set to whole pages counts as a notch", () => {
  const pixels = (deltaY: number) => pinchRatio({ deltaY, deltaMode: 0 });
  expect(pixels(-10)).toBeGreaterThan(1);
  expect(pixels(-10) * pixels(10)).toBeCloseTo(1);
  expect(pinchRatio({ deltaY: -1, deltaMode: 2 })).toBe(pixels(-100));
});
