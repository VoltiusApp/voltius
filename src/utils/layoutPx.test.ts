import { afterEach, expect, it } from "vitest";
import { useUIStore } from "@/stores/uiStore";
import { toLayoutPoint } from "./layoutPx";

afterEach(() => useUIStore.setState({ uiScale: 1 }));

it.each([0.75, 1, 1.25])("finds the same spot in an element at a UI scale of %s", (uiScale) => {
  useUIStore.setState({ uiScale });
  const el = { getBoundingClientRect: () => ({ left: 100 * uiScale, top: 40 * uiScale }) } as Element;
  expect(toLayoutPoint(el, { clientX: 160 * uiScale, clientY: 60 * uiScale })).toEqual({ x: 60, y: 20 });
});
