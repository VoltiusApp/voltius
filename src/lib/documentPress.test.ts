import { test, expect, vi } from "vitest";
import { onDocumentMouseDown } from "./documentPress";

test("sees a press that a document listener registered first stops, and stops after cleanup", () => {
  const dragScript = (e: Event) => e.stopImmediatePropagation();
  document.addEventListener("mousedown", dragScript);
  const target = document.body.appendChild(document.createElement("div"));
  const handler = vi.fn();
  try {
    const off = onDocumentMouseDown(handler);
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(handler).toHaveBeenCalledOnce();
    off();
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(handler).toHaveBeenCalledOnce();
  } finally {
    document.removeEventListener("mousedown", dragScript);
    target.remove();
  }
});

test("runs after a React-style handler on an inner element, which can still stop it", () => {
  const target = document.body.appendChild(document.createElement("div"));
  target.addEventListener("mousedown", (e) => e.stopPropagation());
  const handler = vi.fn();
  const off = onDocumentMouseDown(handler);
  target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  expect(handler).not.toHaveBeenCalled();
  off();
  target.remove();
});
