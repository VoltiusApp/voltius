// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { useDevicePixelRatio } from "./useDevicePixelRatio";

function fakeView(dpr: number) {
  const queries = new Map<string, EventTarget>();
  const view = Object.assign(new EventTarget(), {
    devicePixelRatio: dpr,
    matchMedia: (query: string) => {
      if (!queries.has(query)) queries.set(query, new EventTarget());
      return queries.get(query);
    },
  });
  const moveTo = (next: number) => {
    const left = [...queries].find(([query]) => query.startsWith(`(resolution: ${view.devicePixelRatio}dppx)`))?.[1];
    view.devicePixelRatio = next;
    act(() => { left?.dispatchEvent(new Event("change")); });
  };
  return { view: view as unknown as typeof window, moveTo };
}

test("follows the window from screen to screen", () => {
  const { view, moveTo } = fakeView(2);
  const { result } = renderHook(() => useDevicePixelRatio(view));
  expect(result.current).toBe(2);
  moveTo(1);
  expect(result.current).toBe(1);
  moveTo(1.5);
  expect(result.current).toBe(1.5);
});

test("follows a view that moves into another window", () => {
  const { result, rerender } = renderHook(({ view }) => useDevicePixelRatio(view), { initialProps: { view: fakeView(1).view } });
  const popup = fakeView(2);
  rerender({ view: popup.view });
  expect(result.current).toBe(2);
  popup.moveTo(3);
  expect(result.current).toBe(3);
});

test("a change the query misses is noticed with the next resize", () => {
  const view = Object.assign(new EventTarget(), { devicePixelRatio: 1 });
  const { result } = renderHook(() => useDevicePixelRatio(view as unknown as typeof window));
  view.devicePixelRatio = 2;
  act(() => { view.dispatchEvent(new Event("resize")); });
  expect(result.current).toBe(2);
});
