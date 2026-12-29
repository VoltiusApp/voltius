// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useUIStore } from "@/stores/uiStore";
import BottomSheet from "./BottomSheet";

/** `useWindowClass` reads `window.innerWidth`; jsdom lets us pin it per test. */
function pinWidth(value: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value });
}

beforeEach(() => {
  // The phone sheet by default, whatever the test runner's jsdom width is.
  pinWidth(390);
  useUIStore.setState({ uiScale: 1 });
});

afterEach(cleanup);

test("bottom_sheet_footer_renders_outside_the_scroller", () => {
  render(<BottomSheet onClose={() => {}} footer={<div data-testid="foot" />}><div data-testid="body" /></BottomSheet>);
  const body = document.querySelector("[data-mobile-sheet-body]")!;
  const foot = document.querySelector("[data-testid=foot]")!;
  const panel = document.querySelector("[data-mobile-sheet-panel]")!;
  expect(body.contains(foot)).toBe(false);
  expect(foot.closest("[data-mobile-sheet-panel]")).toBe(panel);
  expect(body.contains(document.querySelector("[data-testid=body]"))).toBe(true);
});

test("bottom_sheet_without_footer_renders_none", () => {
  render(<BottomSheet onClose={() => {}}><div /></BottomSheet>);
  expect(document.querySelector("[data-mobile-sheet-footer]")).toBeNull();
});

test("untitled_sheet_collapses_its_header_to_the_drag_handle", () => {
  render(<BottomSheet onClose={() => {}}><div /></BottomSheet>);
  const handle = document.querySelector("[data-mobile-sheet-handle]")!;
  expect(handle.className).not.toContain("min-h-12");
  expect(handle.childElementCount).toBe(1);
});

test("titled_sheet_keeps_its_48px_title_row", () => {
  render(<BottomSheet onClose={() => {}} title="web-01"><div /></BottomSheet>);
  const handle = document.querySelector("[data-mobile-sheet-handle]")!;
  expect(handle.className).toContain("min-h-12");
  expect(handle.textContent).toBe("web-01");
});

test("a compact window renders the phone sheet", () => {
  render(<BottomSheet onClose={() => {}}><div /></BottomSheet>);
  expect(document.querySelector("[data-mobile-sheet]")!.getAttribute("data-mobile-sheet-mode")).toBe("sheet");
  expect(document.querySelector("[data-mobile-sheet-handle]")).not.toBeNull();
});

test("a wide window renders a dialog with no drag handle", () => {
  pinWidth(900);
  render(<BottomSheet onClose={() => {}} title="web-01" footer={<div data-testid="foot" />}><div data-testid="body" /></BottomSheet>);
  const root = document.querySelector("[data-mobile-sheet]")!;
  expect(root.getAttribute("data-mobile-sheet-mode")).toBe("dialog");
  expect(document.querySelector("[data-mobile-sheet-handle]")).toBeNull();
  const body = document.querySelector("[data-mobile-sheet-body]")!;
  const foot = document.querySelector("[data-testid=foot]")!;
  expect(body.contains(foot)).toBe(false);
  expect(foot.closest("[data-mobile-sheet-panel]")).toBe(document.querySelector("[data-mobile-sheet-panel]"));
  expect(body.contains(document.querySelector("[data-testid=body]"))).toBe(true);
});

test("a wide dialog closes when the scrim is clicked", async () => {
  pinWidth(900);
  const onClose = vi.fn();
  render(<BottomSheet onClose={onClose}><div /></BottomSheet>);
  fireEvent.click(document.querySelector("[data-mobile-sheet-scrim]")!);
  // jsdom fires no transitions: the component's fallback timer is what calls onClose.
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1), { timeout: 2000 });
});

test("a wide dialog closes on Escape", async () => {
  pinWidth(900);
  const onClose = vi.fn();
  render(<BottomSheet onClose={onClose}><div /></BottomSheet>);
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1), { timeout: 2000 });
});
