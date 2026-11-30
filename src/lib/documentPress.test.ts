// @vitest-environment jsdom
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
