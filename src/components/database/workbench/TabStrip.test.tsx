// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import "@/i18n";
import { useDatabaseWorkbench, type WorkbenchTab } from "@/stores/databaseWorkbenchStore";
import { TabStrip } from "./TabStrip";
import { CloseConfirmHost } from "./closeGuard";
import { SessionHostProvider, type SessionHost } from "./sessionHost";
import { useWorkbenchShortcuts } from "./useWorkbenchShortcuts";
import { setUnsaved } from "./table/unsavedRegistry";

const SESSION = "s1";
const host: SessionHost = { attach: vi.fn(), close: vi.fn(async () => undefined) };

const tabs: WorkbenchTab[] = [
  { id: "q1", kind: "query", title: "Query 1", sql: "", dirty: false },
  { id: "t1", kind: "table", title: "orders", view: "data", object: { schema: "public", name: "orders", kind: "table" } },
  { id: "q2", kind: "query", title: "Report", sql: "select 1", dirty: true },
];

beforeEach(() => {
  useDatabaseWorkbench.setState({ sessions: [], activeSessionId: "", paletteOpen: false });
  useDatabaseWorkbench.getState().addSession(
    { id: SESSION, name: "shop", engine: "postgresql", writable: true, database: "shop", serverVersion: "16" },
    { environment: "" },
  );
  useDatabaseWorkbench.setState((s) => ({
    sessions: s.sessions.map((x) => ({ ...x, tabs, activeTabId: "q1" })),
  }));
});
afterEach(() => {
  cleanup();
  setUnsaved("t1", false);
});

const current = () => useDatabaseWorkbench.getState().sessions[0];

function Strip() {
  const session = useDatabaseWorkbench((s) => s.sessions[0]);
  return session ? (
    <SessionHostProvider value={host}>
      <TabStrip session={session} />
      <CloseConfirmHost />
    </SessionHostProvider>
  ) : null;
}

const tab = (name: string) => screen.getByRole("tab", { name: new RegExp(name) });

test("clicking a tab activates it and marks it selected", () => {
  render(<Strip />);
  fireEvent.click(tab("orders"));
  expect(current().activeTabId).toBe("t1");
  expect(tab("orders").getAttribute("aria-selected")).toBe("true");
});

test("close button and middle click close clean tabs right away", () => {
  render(<Strip />);
  fireEvent.click(screen.getAllByRole("button", { name: /Close tab/ })[0]);
  expect(current().tabs.map((t) => t.id)).toEqual(["t1", "q2"]);
  fireEvent(tab("orders"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
  expect(current().tabs.map((t) => t.id)).toEqual(["q2"]);
});

test("closing a tab with unsaved work asks first", () => {
  setUnsaved("t1", true);
  render(<Strip />);
  fireEvent.keyDown(tab("orders"), { key: "Delete" });
  expect(current().tabs).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Close without saving" }));
  expect(current().tabs.map((t) => t.id)).toEqual(["q1", "q2"]);
});

test("context menu closes other tabs after confirming the dirty query", () => {
  render(<Strip />);
  fireEvent.contextMenu(tab("Query 1"));
  fireEvent.click(screen.getByText("Close other tabs"));
  expect(screen.getByText(/Report/, { selector: "p" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close without saving" }));
  expect(current().tabs.map((t) => t.id)).toEqual(["q1"]);
});

test("dragging a tab past its neighbours reorders the strip", () => {
  render(<Strip />);
  const elements = screen.getAllByRole("tab");
  elements.forEach((el, i) => {
    el.getBoundingClientRect = () => ({ left: i * 100, width: 100, top: 0, height: 30, right: i * 100 + 100, bottom: 30, x: i * 100, y: 0, toJSON: () => ({}) });
  });
  fireEvent.pointerDown(elements[0], { button: 0, clientX: 10, pointerId: 1 });
  fireEvent.pointerMove(elements[0], { clientX: 260, pointerId: 1 });
  fireEvent.pointerUp(elements[0], { clientX: 260, pointerId: 1 });
  expect(current().tabs.map((t) => t.id)).toEqual(["t1", "q2", "q1"]);
});

test("new query button and the palette button work", () => {
  render(<Strip />);
  fireEvent.click(screen.getByRole("button", { name: "New query" }));
  expect(current().tabs).toHaveLength(4);
  expect(current().tabs[3]).toMatchObject({ kind: "query", title: "Query 2" });
  fireEvent.click(screen.getByRole("button", { name: /Search tables/ }));
  expect(useDatabaseWorkbench.getState().paletteOpen).toBe(true);
});

test("keyboard shortcuts drive tabs, explorer and palette while active", () => {
  const toggleShortcuts = vi.fn();
  const { rerender } = renderHook(({ active }) => useWorkbenchShortcuts(SESSION, active, toggleShortcuts), {
    initialProps: { active: true },
  });
  const key = (init: KeyboardEventInit) =>
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    });
  key({ key: "Tab", ctrlKey: true });
  expect(current().activeTabId).toBe("t1");
  key({ key: "Tab", ctrlKey: true, shiftKey: true });
  expect(current().activeTabId).toBe("q1");
  key({ key: "t", ctrlKey: true });
  expect(current().tabs).toHaveLength(4);
  key({ key: "w", ctrlKey: true });
  expect(current().tabs).toHaveLength(3);
  key({ key: "b", ctrlKey: true });
  expect(current().explorer.collapsed).toBe(true);
  key({ key: "k", ctrlKey: true });
  expect(useDatabaseWorkbench.getState().paletteOpen).toBe(true);
  key({ key: "/", ctrlKey: true });
  expect(toggleShortcuts).toHaveBeenCalledTimes(1);
  // Ctrl+/ inside an editor stays with the editor (comment toggle).
  const editor = document.createElement("div");
  editor.className = "cm-editor";
  const content = editor.appendChild(document.createElement("div"));
  document.body.appendChild(editor);
  act(() => {
    content.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "/", ctrlKey: true }));
  });
  expect(toggleShortcuts).toHaveBeenCalledTimes(1);
  editor.remove();
  rerender({ active: false });
  key({ key: "b", ctrlKey: true });
  expect(current().explorer.collapsed).toBe(true);
});
