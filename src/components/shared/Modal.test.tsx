// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLayoutEffect, useState } from "react";
import { Modal } from "@/components/shared/Modal";

afterEach(cleanup);

// jsdom has no layout: every element reports a null offsetParent, which the trap reads as hidden.
function withLayout(run: () => void) {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get() { return document.body; } });
  try {
    run();
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, "offsetParent", original);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetParent;
  }
}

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

test("a key pressed as soon as the dialog changes reaches the new handlers", () => {
  const before = { close: vi.fn(), enter: vi.fn() };
  const after = { close: vi.fn(), enter: vi.fn() };
  // Runs once the change is in the DOM, but before the passive effects of that render.
  function Changing({ done }: { done: boolean }) {
    useLayoutEffect(() => {
      if (!done) return;
      for (const key of ["Escape", "Enter"]) document.dispatchEvent(new KeyboardEvent("keydown", { key }));
    }, [done]);
    const { close, enter } = done ? after : before;
    return <Modal onClose={close} onEnter={enter}>{done ? "done" : "working"}</Modal>;
  }
  const { rerender } = render(<Changing done={false} />);
  rerender(<Changing done />);
  expect(after.close).toHaveBeenCalledTimes(1);
  expect(after.enter).toHaveBeenCalledTimes(1);
  expect(before.close).not.toHaveBeenCalled();
  expect(before.enter).not.toHaveBeenCalled();
});

test("Enter confirms from a field, and is left to a focused button", () => {
  const enter = vi.fn();
  render(<Modal onClose={() => {}} onEnter={enter}><input aria-label="name" /><button>Cancel</button></Modal>);
  screen.getByText("Cancel").focus();
  fireEvent.keyDown(document.activeElement!, { key: "Enter" });
  expect(enter).not.toHaveBeenCalled();

  screen.getByLabelText("name").focus();
  fireEvent.keyDown(document.activeElement!, { key: "Enter" });
  expect(enter).toHaveBeenCalledTimes(1);
});

test("the dialog takes its name from the first heading", () => {
  render(<Modal onClose={() => {}}><h2>Delete host</h2><button>ok</button></Modal>);
  const dialog = screen.getByRole("dialog");
  const heading = screen.getByText("Delete host");
  expect(dialog.getAttribute("aria-labelledby")).toBe(heading.id);
});

test("an explicit label names the dialog", () => {
  render(<Modal onClose={() => {}} label="Settings"><button>ok</button></Modal>);
  expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
});

test("Tab and Shift+Tab wrap inside the dialog", () => {
  withLayout(() => {
    render(<Modal onClose={() => {}}><button>first</button><button>last</button></Modal>);
    const first = screen.getByText("first");
    const last = screen.getByText("last");
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
  });
});

test("a Tab a child already handled is left alone", () => {
  withLayout(() => {
    render(<Modal onClose={() => {}}><button>first</button><button onKeyDown={(e) => { if (e.key === "Tab") e.preventDefault(); }}>last</button></Modal>);
    const last = screen.getByText("last");
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(last);
  });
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
  withLayout(() => {
    render(<Modal onClose={() => {}}><button>first</button><div contentEditable data-testid="editor" /></Modal>);
    const editor = screen.getByTestId("editor");
    editor.focus();
    fireEvent.keyDown(editor, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByText("first"));
  });
});

test("a heading that is no longer first gives up the generated id, and a late label replaces the name", async () => {
  function Swap() {
    const [first, setFirst] = useState(false);
    const [label, setLabel] = useState<string | undefined>(undefined);
    return (
      <Modal onClose={() => {}} label={label}>
        {first && <h2>New first</h2>}
        <h2>Original</h2>
        <button onClick={() => setFirst(true)}>add</button>
        <button onClick={() => setLabel("Explicit")}>label</button>
      </Modal>
    );
  }
  render(<Swap />);
  const dialog = screen.getByRole("dialog");
  const original = screen.getByText("Original");
  const generated = original.id;
  expect(dialog.getAttribute("aria-labelledby")).toBe(generated);

  await act(async () => { fireEvent.click(screen.getByText("add")); });
  expect(screen.getByText("New first").id).toBe(generated);
  expect(original.id).toBe("");
  expect(document.querySelectorAll(`[id="${generated}"]`)).toHaveLength(1);

  await act(async () => { fireEvent.click(screen.getByText("label")); });
  expect(dialog.hasAttribute("aria-labelledby")).toBe(false);
  expect(screen.getByRole("dialog", { name: "Explicit" })).toBeTruthy();
});

test("the Tab trap skips controls that are not in the tab order", () => {
  withLayout(() => {
    render(<Modal onClose={() => {}}><button>first</button><button>last</button><button tabIndex={-1}>picker</button></Modal>);
    const last = screen.getByText("last");
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByText("first"));
  });
});

test("an editable region without a tabindex is in the tab order, one with tabindex -1 is not", () => {
  withLayout(() => {
    render(<Modal onClose={() => {}}><button>first</button><div contentEditable data-testid="editor" /><div contentEditable tabIndex={-1} data-testid="skipped" /></Modal>);
    const editor = screen.getByTestId("editor");
    editor.focus();
    fireEvent.keyDown(editor, { key: "Tab" });
    // The editor is last in the tab order (the other editable region opted out), so Tab wraps to the first control.
    expect(document.activeElement).toBe(screen.getByText("first"));
  });
});

test("confirming with Enter does not press the button that opened the dialog", async () => {
  function Opener() {
    const [shown, setShown] = useState(false);
    return (
      <>
        <button onClick={() => setShown(true)}>open</button>
        {shown && <Modal onClose={() => {}} onEnter={() => setShown(false)} label="Sure?">text</Modal>}
      </>
    );
  }
  render(<Opener />);
  await userEvent.click(screen.getByText("open"));
  await userEvent.keyboard("{Enter}");
  expect(screen.queryByRole("dialog")).toBeNull();
});
