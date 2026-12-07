// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useHoverPopover } from "./useHoverPopover";

afterEach(cleanup);

function Harness({ showTrigger = true }: { showTrigger?: boolean }) {
  const popover = useHoverPopover<HTMLSpanElement>();
  return (
    <div>
      {showTrigger && (
        <span data-testid="trigger" ref={popover.triggerRef} {...popover.bind}>
          <i data-testid="trigger-child" />
        </span>
      )}
      <div data-testid="elsewhere" />
      {popover.open && <div data-testid="popover" />}
    </div>
  );
}

function hoverTrigger() {
  fireEvent.mouseEnter(screen.getByTestId("trigger"));
  expect(screen.queryByTestId("popover")).not.toBeNull();
}

const isOpen = () => screen.queryByTestId("popover") !== null;

test("opens on mouseenter and closes on mouseleave", () => {
  render(<Harness />);
  hoverTrigger();
  fireEvent.mouseLeave(screen.getByTestId("trigger"));
  expect(isOpen()).toBe(false);
});

test("pointer moving inside the trigger keeps it open", () => {
  render(<Harness />);
  hoverTrigger();
  fireEvent.pointerMove(screen.getByTestId("trigger-child"));
  expect(isOpen()).toBe(true);
});

test("closes on the first pointer event outside the trigger when mouseleave was lost", () => {
  render(<Harness />);
  hoverTrigger();
  fireEvent.pointerMove(screen.getByTestId("elsewhere"));
  expect(isOpen()).toBe(false);

  hoverTrigger();
  fireEvent.pointerDown(screen.getByTestId("elsewhere"));
  expect(isOpen()).toBe(false);
});

test("closes when the trigger goes away under the pointer", () => {
  const { rerender } = render(<Harness />);
  hoverTrigger();
  rerender(<Harness showTrigger={false} />);
  fireEvent.pointerMove(screen.getByTestId("elsewhere"));
  expect(isOpen()).toBe(false);
});

test("closes on keydown, window blur and the pointer leaving the document", () => {
  render(<Harness />);
  hoverTrigger();
  fireEvent.keyDown(window, { key: "Tab", ctrlKey: true });
  expect(isOpen()).toBe(false);

  hoverTrigger();
  fireEvent.blur(window);
  expect(isOpen()).toBe(false);

  hoverTrigger();
  fireEvent.mouseLeave(document.documentElement);
  expect(isOpen()).toBe(false);
});
