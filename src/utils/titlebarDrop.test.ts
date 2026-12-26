// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { titlebarDropSlot } from "./titlebarDrop";

function mockRect(el: HTMLElement, rect: { left: number; top: number; width: number; height: number }) {
  el.getBoundingClientRect = () => ({
    ...rect,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    x: rect.left,
    y: rect.top,
    toJSON: () => ({}),
  }) as DOMRect;
}

function makeStrip(vertical = false) {
  const strip = document.createElement("div");
  const tabs = [strip.appendChild(document.createElement("div")), strip.appendChild(document.createElement("div"))];
  tabs.forEach((tab, i) => {
    tab.dataset.titlebarKey = `session:${i}`;
    if (vertical) mockRect(tab, { left: 0, top: i * 40, width: 200, height: 36 });
    else mockRect(tab, { left: i * 100, top: 0, width: 96, height: 36 });
  });
  return { strip, tabs };
}

describe("titlebarDropSlot", () => {
  it("picks the horizontal slot by x midpoint", () => {
    const { strip, tabs } = makeStrip();
    expect(titlebarDropSlot(strip, strip, 103, 0)).toMatchObject({ targetKey: "session:1", placement: "before" });
    expect(titlebarDropSlot(strip, strip, 5, 0)).toMatchObject({ targetKey: "session:0", placement: "before" });
    expect(titlebarDropSlot(strip, strip, 500, 0)).toMatchObject({ targetKey: null, placement: "after" });
    expect(titlebarDropSlot(strip, tabs[0], 20, 0)).toMatchObject({ targetKey: "session:0", placement: "before" });
  });

  it("picks the vertical slot by y midpoint", () => {
    const { strip } = makeStrip(true);
    expect(titlebarDropSlot(strip, strip, 0, 10, "vertical")).toMatchObject({ targetKey: "session:0", placement: "before" });
    expect(titlebarDropSlot(strip, strip, 0, 50, "vertical")).toMatchObject({ targetKey: "session:1", placement: "before" });
    expect(titlebarDropSlot(strip, strip, 0, 200, "vertical")).toMatchObject({ targetKey: null, placement: "after" });
  });
});
