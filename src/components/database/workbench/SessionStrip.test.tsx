// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@/i18n";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { SessionStrip } from "./SessionStrip";

afterEach(cleanup);

function session(id: string, extra: Partial<WorkbenchSession> = {}): WorkbenchSession {
  return {
    id, name: id, engine: "postgresql", writable: true, database: "shop", serverVersion: "PostgreSQL 16",
    environment: "", status: "connected", transaction: { mode: "auto", open: false, statements: 0 },
    tabs: [], activeTabId: "", explorer: { width: 280, collapsed: false, schema: null },
    pinned: [], recent: [], ...extra,
  };
}

function setup(sessions: WorkbenchSession[], activeId = sessions[0]?.id ?? "") {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  render(<SessionStrip sessions={sessions} activeId={activeId} onSelect={onSelect} onClose={onClose} />);
  return { onSelect, onClose };
}

test("shows one tab per session with database, environment and read-only markers", () => {
  setup([
    session("prod", { environment: "production" }),
    session("analytics", { writable: false, engine: "mysql", database: "events" }),
  ]);
  const tabs = screen.getAllByRole("tab");
  expect(tabs).toHaveLength(2);
  expect(tabs[0].getAttribute("aria-selected")).toBe("true");
  expect(within(tabs[0]).getByText("shop")).toBeTruthy();
  expect(tabs[0].querySelector('[data-environment="production"]')).not.toBeNull();
  expect(within(tabs[1]).getByRole("img", { name: /read-only/i })).toBeTruthy();
});

test("selecting a tab and the library button report the target", () => {
  const { onSelect } = setup([session("a"), session("b")]);
  fireEvent.click(screen.getAllByRole("tab")[1]);
  expect(onSelect).toHaveBeenLastCalledWith("b");
  fireEvent.click(screen.getByRole("button", { name: "Connections" }));
  expect(onSelect).toHaveBeenLastCalledWith("");
});

test("close button, middle click and Delete close the session", () => {
  const { onClose } = setup([session("a"), session("b")]);
  fireEvent.click(screen.getByRole("button", { name: "Disconnect a" }));
  expect(onClose).toHaveBeenLastCalledWith("a");
  fireEvent.mouseUp(screen.getAllByRole("tab")[1], { button: 1 });
  fireEvent(screen.getAllByRole("tab")[1], new MouseEvent("auxclick", { bubbles: true, button: 1 }));
  expect(onClose).toHaveBeenLastCalledWith("b");
  fireEvent.keyDown(screen.getAllByRole("tab")[0], { key: "Delete" });
  expect(onClose).toHaveBeenCalledTimes(3);
});

test("busy sessions and open transactions are visible on the tab", () => {
  setup([session("a", { status: "busy", transaction: { mode: "manual", open: true, statements: 2 } })]);
  const tab = screen.getByRole("tab");
  expect(within(tab).getByRole("img", { name: "Running…" })).toBeTruthy();
  expect(within(tab).getByText("TX")).toBeTruthy();
});

test("the context menu disconnects other sessions", () => {
  const { onClose } = setup([session("a"), session("b"), session("c")]);
  fireEvent.contextMenu(screen.getAllByRole("tab")[0]);
  fireEvent.click(screen.getByText("Disconnect others"));
  expect(onClose.mock.calls.map((c) => c[0])).toEqual(["b", "c"]);
});
