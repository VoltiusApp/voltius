// @vitest-environment jsdom
import { expect, test } from "vitest";
import { hoverTone } from "./hoverTone";

test("pointer and keyboard focus apply the same state, leaving and blurring restore it", () => {
  const handlers = hoverTone({ color: "red" }, { color: "blue" });
  const el = document.createElement("button");
  const target = { currentTarget: el };
  handlers.onMouseEnter(target);
  expect(el.style.color).toBe("red");
  handlers.onMouseLeave(target);
  expect(el.style.color).toBe("blue");
  handlers.onFocus(target);
  expect(el.style.color).toBe("red");
  handlers.onBlur(target);
  expect(el.style.color).toBe("blue");
});
