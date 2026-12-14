// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { render, renderHook, cleanup } from "@testing-library/react";
import { useKeyboard } from "./useKeyboard";
import { useUIStore } from "@/stores/uiStore";
import { useShortcutStore } from "@/stores/shortcutStore";
import { useHistoryStore } from "@/stores/historyStore";
import { Modal } from "@/components/shared/Modal";

let undone: number;
let deletes: number;
const onDelete = () => { deletes += 1; };

function press(key: string, ctrlKey = true) {
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true }));
}

beforeEach(() => {
  undone = 0;
  deletes = 0;
  useShortcutStore.getState().resetAll();
  useUIStore.setState({ activeNav: "hosts", themeCreatorOpen: false, settingsOpen: false });
  useHistoryStore.setState({ past: [], future: [], bypassing: false, suppressing: false, suppressDepth: 0, canUndo: false, canRedo: false });
  useHistoryStore.getState().push({ label: "Added host \"web\"", undo: async () => { undone += 1; }, redo: async () => {} });
  window.addEventListener("voltius:delete", onDelete);
});

afterEach(() => {
  cleanup();
  window.removeEventListener("voltius:delete", onDelete);
});

test("Ctrl+Z undoes the vault when nothing covers the page", () => {
  renderHook(() => useKeyboard());
  press("z");
  expect(undone).toBe(1);
});

test("Ctrl+Z in the theme creator leaves the vault alone", () => {
  useUIStore.setState({ themeCreatorOpen: true });
  renderHook(() => useKeyboard());
  press("z");
  expect(undone).toBe(0);
});

test("vault keys do nothing while a dialog such as Settings is open", () => {
  renderHook(() => useKeyboard());
  render(<Modal onClose={() => {}}><button>inside</button></Modal>);
  press("z");
  press("Delete", false);
  expect(undone).toBe(0);
  expect(deletes).toBe(0);
});

test("vault keys work again once the dialog closes", () => {
  renderHook(() => useKeyboard());
  const dialog = render(<Modal onClose={() => {}}><button>inside</button></Modal>);
  dialog.unmount();
  press("Delete", false);
  expect(deletes).toBe(1);
});
