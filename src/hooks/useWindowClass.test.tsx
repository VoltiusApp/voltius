import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useWindowClass } from "./useWindowClass";
import { pinWindow } from "@/test/windowSize";
import { useUIStore } from "@/stores/uiStore";

afterEach(() => {
  useUIStore.setState({ uiScale: 1 });
  vi.restoreAllMocks();
});

describe("useWindowClass", () => {
  it("maps the layout width to the window class at the boundaries", () => {
    const cases = [
      [599, "compact"],
      [600, "medium"],
      [839, "medium"],
      [840, "expanded"],
    ] as const;
    for (const [width, expected] of cases) {
      pinWindow(width);
      const { result, unmount } = renderHook(() => useWindowClass());
      expect(result.current.width).toBe(width);
      expect(result.current.windowClass).toBe(expected);
      unmount();
    }
  });

  it("divides by uiScale so the breakpoint does not drift with UI scale", () => {
    pinWindow(1200);
    useUIStore.setState({ uiScale: 1.5 });
    const { result } = renderHook(() => useWindowClass());
    expect(result.current.width).toBe(800);
    expect(result.current.windowClass).toBe("medium");
  });

  it("updates when the window resizes", async () => {
    pinWindow(599);
    const { result } = renderHook(() => useWindowClass());
    expect(result.current.windowClass).toBe("compact");

    act(() => {
      pinWindow(840);
      window.dispatchEvent(new Event("resize"));
    });

    await waitFor(() => expect(result.current.windowClass).toBe("expanded"));
    expect(result.current.width).toBe(840);
  });

  it("removes the resize listener on unmount", () => {
    pinWindow(800);
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");

    const { unmount } = renderHook(() => useWindowClass());
    const handler = add.mock.calls.find(([type]) => type === "resize")?.[1];
    expect(handler).toBeTypeOf("function");

    unmount();
    expect(remove).toHaveBeenCalledWith("resize", handler);
  });
});
