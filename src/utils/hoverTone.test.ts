// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { hoverTone } from "./hoverTone";

test("pointer and keyboard focus apply the same state, leaving and blurring restore it", () => {
  const handlers = hoverTone({ color: "red" }, { color: "blue" });
  const el = document.createElement("button");
  const target = { currentTarget: el };
  handlers.onMouseEnter(target);
  expect(el.style.color).toBe("red");
  handlers.onMouseLeave(target);
  expect(el.style.color).toBe("blue");
  Object.defineProperty(el, "matches", { value: () => true, configurable: true });
  handlers.onFocus(target);
  expect(el.style.color).toBe("red");
  handlers.onBlur(target);
  expect(el.style.color).toBe("blue");
});

test("focus from a pointer click does not light the control up", () => {
  const handlers = hoverTone({ color: "red" }, { color: "blue" });
  const el = document.createElement("button");
  el.style.color = "blue";
  Object.defineProperty(el, "matches", { value: () => false, configurable: true }); // :focus-visible does not match a click-focus
  handlers.onFocus({ currentTarget: el });
  expect(el.style.color).toBe("blue");
});

test("focus is judged with :focus-visible, not :focus", () => {
  const handlers = hoverTone({ color: "red" }, { color: "blue" });
  const el = document.createElement("button");
  const matches = vi.fn(() => true);
  Object.defineProperty(el, "matches", { value: matches, configurable: true });
  handlers.onFocus({ currentTarget: el });
  expect(matches).toHaveBeenCalledWith(":focus-visible");
});
