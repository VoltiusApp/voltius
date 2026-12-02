// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@/i18n";
import { useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import { CommandPalette } from "./CommandPalette";
import { SessionHostProvider, type SessionHost } from "./sessionHost";

const h = vi.hoisted(() => ({ search: vi.fn(), saved: vi.fn() }));

vi.mock("@/lib/database/metadata", () => ({ searchCatalog: h.search }));
vi.mock("./query/savedQueries", () => ({ loadSavedQueries: h.saved }));
vi.mock("@/stores/databaseCatalogStore", () => ({ invalidateCatalog: vi.fn(), dropCatalog: vi.fn() }));
vi.mock("@/lib/database/client", () => ({ query: vi.fn(), disconnect: vi.fn(), transaction: vi.fn(), cancel: vi.fn() }));

const host: SessionHost = { attach: vi.fn(), close: vi.fn(async () => undefined) };

beforeEach(() => {
  h.search.mockResolvedValue([
    { object: { schema: "public", name: "orders", kind: "table", editable: true } },
    { object: { schema: "public", name: "customers", kind: "table", editable: true }, column: "last_order" },
  ]);
  h.saved.mockResolvedValue([{ id: "sq1", name: "Monthly revenue", sql: "select 1", updatedAt: 1 }]);
  useDatabaseWorkbench.setState({ sessions: [], activeSessionId: "", paletteOpen: true });
  useDatabaseWorkbench.getState().addSession(
    {
      id: "s1", name: "shop", engine: "postgresql", writable: true, database: "shop", serverVersion: "16",
      saved: { scope: '["v1"]', id: "p1" },
    },
    { environment: "" },
  );
});
afterEach(cleanup);

const store = () => useDatabaseWorkbench.getState().sessions[0];

function setup() {
  const onClose = vi.fn();
  render(
    <SessionHostProvider value={host}>
      <CommandPalette session={store()} onClose={onClose} onShowShortcuts={vi.fn()} />
    </SessionHostProvider>,
  );
  return { onClose, input: screen.getByRole("combobox") };
}

const options = () => screen.getAllByRole("option").map((o) => o.textContent);

test("lists open tabs, saved queries and actions before typing", async () => {
  setup();
  expect(within(screen.getByRole("group", { name: "Open tabs" })).getByText("Query 1")).toBeTruthy();
  expect(await screen.findByText("Monthly revenue")).toBeTruthy();
  expect(screen.getByRole("group", { name: "Actions" })).toBeTruthy();
  expect(h.saved).toHaveBeenCalledWith('["v1"]');
  expect(h.search).not.toHaveBeenCalled();
});

test("filters actions locally and runs the selected one with Enter", () => {
  const { input, onClose } = setup();
  fireEvent.change(input, { target: { value: "monitor" } });
  expect(options().some((o) => o?.includes("Server monitor"))).toBe(true);
  expect(options().some((o) => o?.includes("Query 1"))).toBe(false);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onClose).toHaveBeenCalled();
  expect(store().tabs.some((t) => t.kind === "tool" && t.tool === "server-monitor")).toBe(true);
});

test("searches the catalog after a pause and opens tables and columns", async () => {
  const { input } = setup();
  fireEvent.change(input, { target: { value: "ord" } });
  expect(await screen.findByText("customers.last_order")).toBeTruthy();
  expect(h.search).toHaveBeenCalledTimes(1);
  expect(h.search.mock.calls[0][1]).toBe("ord");
  const group = screen.getByRole("group", { name: "Database objects" });
  fireEvent.click(within(group).getByText("orders"));
  await waitFor(() => expect(store().tabs.some((t) => t.kind === "table" && t.object.name === "orders")).toBe(true));
});

const selected = () =>
  screen.getAllByRole("option").find((o) => o.getAttribute("aria-selected") === "true")?.textContent;

test("arrow keys move the selection and wrap around", () => {
  const { input } = setup();
  expect(selected()).toContain("Query 1");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(selected()).not.toContain("Query 1");
  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(selected()).toContain("Query 1");
  fireEvent.keyDown(input, { key: "ArrowUp" });
  const all = options();
  expect(selected()).toBe(all[all.length - 1]);
});

test("saved queries open in a query tab", async () => {
  h.search.mockResolvedValue([]);
  const { input } = setup();
  fireEvent.change(input, { target: { value: "month" } });
  await screen.findByText("Monthly revenue");
  await waitFor(() => expect(h.search).toHaveBeenCalled());
  expect(selected()).toContain("Monthly revenue");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(store().tabs.find((t) => t.kind === "query" && t.savedQueryId === "sq1")).toMatchObject({
    title: "Monthly revenue", sql: "select 1",
  });
});

test("Escape closes the palette", () => {
  const { input, onClose } = setup();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(onClose).toHaveBeenCalled();
});
