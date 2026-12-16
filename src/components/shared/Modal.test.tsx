// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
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

test("the dialog is modal and takes its name from the first heading", () => {
  render(<Modal onClose={() => {}}><h2>Delete host</h2><button>ok</button></Modal>);
  const dialog = screen.getByRole("dialog");
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  const heading = screen.getByText("Delete host");
  expect(dialog.getAttribute("aria-labelledby")).toBe(heading.id);
});

test("an explicit label names the dialog", () => {
  render(<Modal onClose={() => {}} label="Settings"><button>ok</button></Modal>);
  expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
});

test("Tab and Shift+Tab wrap inside the dialog", () => {
  // jsdom has no layout: every element reports a null offsetParent, which the trap reads as hidden.
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get() { return document.body; } });
  try {
    render(<Modal onClose={() => {}}><button>first</button><button>last</button></Modal>);
    const first = screen.getByText("first");
    const last = screen.getByText("last");
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, "offsetParent", original);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetParent;
  }
});

test("the dialog name follows its heading when the content swaps", async () => {
  function Sections() {
    const [section, setSection] = useState("Interface");
    return <Modal onClose={() => {}}><h2>{section}</h2><button onClick={() => setSection("Terminal")}>next</button></Modal>;
  }
  render(<Sections />);
  const dialog = screen.getByRole("dialog");
  expect(dialog.getAttribute("aria-labelledby")).toBe(screen.getByText("Interface").id);
  await act(async () => { fireEvent.click(screen.getByText("next")); });
  expect(screen.queryByText("Interface")).toBeNull();
  expect(dialog.getAttribute("aria-labelledby")).toBe(screen.getByText("Terminal").id);
});

test("the Tab trap treats editable regions as focusable", () => {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get() { return document.body; } });
  try {
    render(<Modal onClose={() => {}}><button>first</button><div contentEditable tabIndex={0} data-testid="editor" /></Modal>);
    const editor = screen.getByTestId("editor");
    editor.focus();
    fireEvent.keyDown(editor, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByText("first"));
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, "offsetParent", original);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetParent;
  }
});
