// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useIOSHardwareKeyboard } from "./platform";

function Probe({ enabled }: { enabled: boolean }) {
  return <span data-testid="hw">{String(useIOSHardwareKeyboard(enabled))}</span>;
}

/** jsdom has no visualViewport; the hook only needs its size and resize events. */
function fakeViewport(height: number) {
  const vv = Object.assign(new EventTarget(), { height, offsetTop: 0, width: 1024 });
  Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });
  return vv;
}

afterEach(() => {
  cleanup();
  Object.defineProperty(window, "visualViewport", { configurable: true, value: undefined });
});

test("a_key_press_without_a_soft_keyboard_turns_it_on", () => {
  fakeViewport(window.innerHeight);
  render(<Probe enabled />);
  expect(screen.getByTestId("hw").textContent).toBe("false");
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
  });
  expect(screen.getByTestId("hw").textContent).toBe("true");
});

test("a_soft_keyboard_inset_clears_it", () => {
  const vv = fakeViewport(window.innerHeight);
  render(<Probe enabled />);
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
  });
  expect(screen.getByTestId("hw").textContent).toBe("true");
  act(() => {
    vv.height = window.innerHeight - 300;
    vv.dispatchEvent(new Event("resize"));
  });
  expect(screen.getByTestId("hw").textContent).toBe("false");
});

test("disabled_means_never_on", () => {
  fakeViewport(window.innerHeight);
  render(<Probe enabled={false} />);
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
  });
  expect(screen.getByTestId("hw").textContent).toBe("false");
});
