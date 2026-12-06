// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Modal } from "@/components/shared/Modal";

afterEach(cleanup);

function outsideField() {
  const el = document.createElement("textarea");
  document.body.appendChild(el);
  el.focus();
  return el;
}

test("opening takes focus from behind the modal and closing gives it back", () => {
  const behind = outsideField();
  const { unmount } = render(<Modal onClose={() => {}}><button>inside</button></Modal>);
  expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
  unmount();
  expect(document.activeElement).toBe(behind);
  behind.remove();
});

test("an autofocused child keeps focus", () => {
  const behind = outsideField();
  render(<Modal onClose={() => {}}><input autoFocus aria-label="name" /></Modal>);
  expect(document.activeElement).toBe(screen.getByLabelText("name"));
  behind.remove();
});

test("Escape and Enter reach only the top-most of nested modals", () => {
  const under = { close: vi.fn(), enter: vi.fn() };
  const over = { close: vi.fn(), enter: vi.fn() };
  const { rerender } = render(<Modal onClose={under.close} onEnter={under.enter}>under</Modal>);
  rerender(
    <>
      <Modal onClose={under.close} onEnter={under.enter}>under</Modal>
      <Modal onClose={over.close} onEnter={over.enter}>over</Modal>
    </>,
  );
  fireEvent.keyDown(document, { key: "Escape" });
  fireEvent.keyDown(document, { key: "Enter" });
  expect(over.close).toHaveBeenCalledTimes(1);
  expect(over.enter).toHaveBeenCalledTimes(1);
  expect(under.close).not.toHaveBeenCalled();
  expect(under.enter).not.toHaveBeenCalled();
  rerender(<Modal onClose={under.close} onEnter={under.enter}>under</Modal>);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(under.close).toHaveBeenCalledTimes(1);
});
