// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

import type { Connection } from "@/types";
import type { DbTableDetails } from "@/services/database";
import { tableDetailsKey, useDatabaseStore } from "@/stores/databaseStore";
import { schemaNode } from "@/lib/database/schemaTestFixtures";
import { ID, seedSchemas } from "./shared/filterTestFixtures";
import { SchemaExplorer } from "./SchemaExplorer";

const connection = { id: "c1", name: "shop", host: "db.local", port: 5432, database: { engine: "postgres", database: "shop" } } as unknown as Connection;

const schema = schemaNode({
  tables: [
    { name: "orders", kind: "table", columns: [{ name: "id", type_name: "int4", nullable: false, primary_key: true, generated: false, comparable: true }] },
    { name: "users", kind: "table", columns: [] },
  ],
  routines: [
    { name: "f", kind: "function", arguments: "a integer", returns: "integer" },
    { name: "purge", kind: "procedure", arguments: null, returns: null },
  ],
  triggers: [{ name: "orders_trg", table: "orders", timing: "AFTER INSERT" }],
  sequences: [{ name: "orders_id_seq", type_name: "bigint" }],
});

const details: DbTableDetails = {
  columns: [],
  indexes: [{ name: "orders_pkey", columns: ["id"], unique: true, primary: true, method: "btree", definition: null, included: [], filter: null }],
  constraints: [
    { name: "orders_pkey", kind: "primary_key", columns: ["id"], definition: "PRIMARY KEY (id)", references: null },
    {
      name: "orders_user_fk", kind: "foreign_key", columns: ["user_id"], definition: "FOREIGN KEY (user_id) REFERENCES users(id)",
      references: { schema: "public", table: "users", columns: ["id"] },
    },
    { name: null, kind: "unique", columns: ["code"], definition: "UNIQUE (code)", references: null },
  ],
  comment: null,
  ddl: "",
};

const orders = { schema: "public", table: "orders" };
const actions = { loadTableDetails: vi.fn(), openDefinition: vi.fn(), openTable: vi.fn(), loadSchema: vi.fn() };

const row = (label: string) => within(screen.getByRole("tree")).getByText(label).closest("[role=treeitem]") as HTMLElement;
const show = (connected = true) => render(<SchemaExplorer sessionId={ID} connection={connection} connected={connected} />);
const seedDetails = () => act(() => useDatabaseStore.setState((s) => {
  const cur = s.sessions[ID];
  const tableDetails = { ...cur.tableDetails, [tableDetailsKey(cur, null, orders)]: { details, error: null, loading: false } };
  return { sessions: { ...s.sessions, [ID]: { ...cur, tableDetails } } };
}));

afterEach(cleanup);

beforeEach(() => {
  for (const fn of Object.values(actions)) fn.mockReset().mockResolvedValue(undefined);
  useDatabaseStore.setState({ sessions: {}, ...actions });
  useDatabaseStore.getState().ensure(ID, "postgres");
  seedSchemas([schema]);
});

test("routines, triggers and sequences sit in collapsed folders with their counts", () => {
  show();
  for (const [label, count] of [["routines", 2], ["triggers", 1], ["sequences", 1]] as const) {
    const folder = row(`database.workspace.explorer.${label}`);
    expect(folder.getAttribute("aria-expanded")).toBe("false");
    expect(folder.textContent).toBe(`database.workspace.explorer.${label}${count}`);
  }
  expect(row("database.workspace.explorer.tables").getAttribute("aria-expanded")).toBe("true");
  expect(screen.queryByText("f(a integer)")).toBeNull();
  fireEvent.click(row("database.workspace.explorer.routines"));
  expect(row("f(a integer)").textContent).toBe("f(a integer)integer");
  expect(row("f(a integer)").title).toBe("f(a integer) — integer");
  screen.getByText("purge");
});

test("the filter matches every kind of object and opens its folder", () => {
  show();
  fireEvent.change(screen.getByPlaceholderText("database.workspace.explorer.filter"), { target: { value: "trg" } });
  expect(row("orders_trg").textContent).toBe("orders_trgorders");
  expect(row("orders_trg").title).toBe("orders_trg — AFTER INSERT · orders");
  expect(screen.queryByText("database.workspace.explorer.tables")).toBeNull();
  expect(screen.queryByText("database.workspace.explorer.routines")).toBeNull();
  expect(screen.queryByText("orders_id_seq")).toBeNull();
  expect(screen.getAllByRole("treeitem").map((r) => r.textContent)).not.toContain("orders");
});

test("expanding a table loads its details, then lists keys, indexes and triggers", () => {
  show();
  expect(row("users").getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(row("orders"));
  expect(actions.loadTableDetails).toHaveBeenCalledWith(ID, null, orders);
  screen.getByText("database.workspace.explorer.loadingDetails");
  seedDetails();
  expect(screen.queryByText("database.workspace.explorer.loadingDetails")).toBeNull();
  expect(row("database.table.folder.keys").textContent).toBe("database.table.folder.keys3");
  expect(row("database.table.folder.indexes").getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("database.table.folder.checks")).toBeNull();
  fireEvent.click(row("database.table.folder.triggers"));
  expect(row("orders_trg").textContent).toBe("orders_trgAFTER INSERT");
  fireEvent.click(row("database.table.folder.keys"));
  screen.getByText("database.table.unnamed");
  expect(row("orders_user_fk").title).toBe("orders_user_fk — user_id → users(id)");
  fireEvent.doubleClick(row("orders_user_fk"));
  expect(actions.openTable).toHaveBeenCalledWith(ID, { schema: "public", table: "users" }, "data", null);
});

test("a failed table details load shows its error", () => {
  show();
  fireEvent.click(row("orders"));
  act(() => useDatabaseStore.setState((s) => {
    const cur = s.sessions[ID];
    const tableDetails = { [tableDetailsKey(cur, null, orders)]: { details: null, error: new Error("permission denied"), loading: false } };
    return { sessions: { ...s.sessions, [ID]: { ...cur, tableDetails } } };
  }));
  expect(row("permission denied").title).toBe("permission denied — common.action.retry");
  expect(screen.queryByText("database.workspace.explorer.loadingDetails")).toBeNull();
  actions.loadTableDetails.mockClear();
  fireEvent.click(row("permission denied"));
  expect(actions.loadTableDetails).toHaveBeenCalledWith(ID, null, orders);
});

test("double-clicking a routine opens its definition", () => {
  show();
  fireEvent.click(row("database.workspace.explorer.routines"));
  fireEvent.doubleClick(row("f(a integer)"));
  expect(actions.openDefinition).toHaveBeenCalledWith(ID, null, { schema: "public", name: "f", kind: "function", arguments: "a integer", table: null });
});

test("a trigger's menu opens its definition and its table", () => {
  show();
  fireEvent.click(row("database.workspace.explorer.triggers"));
  fireEvent.contextMenu(row("orders_trg"));
  fireEvent.click(screen.getByRole("button", { name: "database.workspace.explorer.showDefinition" }));
  expect(actions.openDefinition).toHaveBeenCalledWith(ID, null, { schema: "public", name: "orders_trg", kind: "trigger", arguments: null, table: "orders" });
  fireEvent.contextMenu(row("orders_trg"));
  screen.getByRole("button", { name: "database.workspace.explorer.copyName" });
  fireEvent.click(screen.getByRole("button", { name: "database.export.openTable" }));
  expect(actions.openTable).toHaveBeenCalledWith(ID, orders, "data", null);
});

test("disconnected, Show definition is greyed out with the reason", () => {
  show(false);
  fireEvent.click(row("database.workspace.explorer.routines"));
  fireEvent.doubleClick(row("f(a integer)"));
  expect(actions.openDefinition).not.toHaveBeenCalled();
  fireEvent.contextMenu(row("f(a integer)"));
  const item = screen.getByRole("button", { name: "database.workspace.explorer.showDefinition" }) as HTMLButtonElement;
  expect(item.disabled).toBe(true);
  expect(item.title).toBe("database.workspace.status.disconnected");
});
