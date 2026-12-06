// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: { n?: unknown }) => (o?.n === undefined ? k : `${k}:${o.n}`) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

import type { Connection } from "@/types";
import type { DbTableDetails } from "@/services/database";
import { activeTab, tableDetailsKey, useDatabaseStore, type DbSchemaState } from "@/stores/databaseStore";
import { hostObjects, useDatabaseWorkbenchStore } from "@/stores/databaseWorkbenchStore";
import { loaded, schemaNode, tableNode } from "@/lib/database/schemaTestFixtures";
import { tableObjectKey, type DbObjectKey } from "@/lib/database/schemaObjects";
import { ID, seedObjectNames, seedSchemas } from "./shared/filterTestFixtures";
import { SchemaExplorer } from "./SchemaExplorer";

const connection = { id: "c1", name: "shop", host: "db.local", port: 5432, database: { engine: "postgres", database: "shop" } } as unknown as Connection;

const schema = schemaNode({
  tables: [
    tableNode("orders", { columns: [{ name: "id", type_name: "int4", nullable: false, primary_key: true, generated: false, comparable: true }] }),
    tableNode("users"),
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
      references: { schema: "public", table: "users", columns: ["id"], on_delete: null, on_update: null },
    },
    { name: null, kind: "unique", columns: ["code"], definition: "UNIQUE (code)", references: null },
  ],
  comment: null,
  ddl: "",
};

const orders = { schema: "public", table: "orders" };
const actions = { loadTableDetails: vi.fn(), openDefinition: vi.fn(), openTable: vi.fn(), loadSchema: vi.fn(), loadObjectNames: vi.fn() };
const HOST = "c1";
const tableKey = (table: string, database: string | null = null) => tableObjectKey({ schema: "public", table }, "table", database);
const routineKey: DbObjectKey = { database: null, schema: "public", kind: "routine", name: "f", arguments: "a integer", table: null };
const saveObjects = (pinned: DbObjectKey[], recent: DbObjectKey[] = []) =>
  act(() => useDatabaseWorkbenchStore.setState({ objects: { [HOST]: { pinned, recent } } }));
const pinnedKeys = () => hostObjects(useDatabaseWorkbenchStore.getState().objects, HOST).pinned;

const row = (label: string) => within(screen.getByRole("tree")).getByText(label).closest("[role=treeitem]") as HTMLElement;
const firstRow = (label: string) => within(screen.getByRole("tree")).getAllByText(label)[0].closest("[role=treeitem]") as HTMLElement;
const menuItem = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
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
  useDatabaseWorkbenchStore.setState({ objects: {} });
  seedSchemas([schema], { hostId: HOST });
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
  expect(actions.openTable).toHaveBeenCalledWith(ID, orders, "data", null, undefined);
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

test("pinned then recent objects sit above the tree with their schema, and open on double-click", () => {
  saveObjects([tableKey("users")], [routineKey]);
  show();
  expect(screen.getAllByRole("treeitem").slice(0, 4).map((r) => r.textContent)).toEqual([
    "database.workspace.explorer.pinned1", "userspublic", "database.workspace.explorer.recent1", "f(a integer)public",
  ]);
  fireEvent.doubleClick(firstRow("users"));
  expect(actions.openTable).toHaveBeenCalledWith(ID, { schema: "public", table: "users" }, "data", null, "table");
  fireEvent.doubleClick(row("f(a integer)"));
  expect(actions.openDefinition).toHaveBeenCalledWith(ID, null, { schema: "public", name: "f", kind: "function", arguments: "a integer", table: null });
});

test("a table's menu pins it; Unpin from the pinned row removes it", () => {
  show();
  expect(screen.queryByText("database.workspace.explorer.pinned")).toBeNull();
  fireEvent.contextMenu(row("orders"));
  fireEvent.click(menuItem("database.workspace.explorer.pin"));
  expect(pinnedKeys()).toEqual([tableKey("orders")]);
  expect(row("database.workspace.explorer.pinned").textContent).toBe("database.workspace.explorer.pinned1");
  fireEvent.contextMenu(firstRow("orders"));
  screen.getByRole("button", { name: "database.workspace.explorer.copyName" });
  fireEvent.click(menuItem("database.workspace.explorer.unpin"));
  expect(pinnedKeys()).toEqual([]);
  expect(screen.queryByText("database.workspace.explorer.pinned")).toBeNull();
});

test("an object's menu offers Pin, greyed out at the pin limit", () => {
  saveObjects(Array.from({ length: 50 }, (_, n) => tableKey(`t${n}`)));
  show();
  fireEvent.click(row("database.workspace.explorer.routines"));
  fireEvent.contextMenu(row("f(a integer)"));
  expect(menuItem("database.workspace.explorer.pin").disabled).toBe(true);
  expect(menuItem("database.workspace.explorer.pin").title).toBe("database.workspace.explorer.pinLimit:50");
});

test("a pin whose object is gone stays listed, dimmed, and can't be opened", () => {
  saveObjects([tableKey("dropped")]);
  show();
  const gone = row("dropped");
  expect(gone.textContent).toBe("droppeddatabase.workspace.explorer.notFound");
  expect(gone.title).toBe("dropped — public · database.workspace.explorer.notFound");
  expect(within(gone).getByText("dropped").className).toContain("italic");
  fireEvent.doubleClick(gone);
  expect(actions.openTable).not.toHaveBeenCalled();
  fireEvent.contextMenu(gone);
  expect(menuItem("database.export.openTable").disabled).toBe(true);
  expect(menuItem("database.export.openTable").title).toBe("database.workspace.explorer.notFound");
  fireEvent.click(menuItem("database.workspace.explorer.unpin"));
  expect(pinnedKeys()).toEqual([]);
});

const analytics = { default: "shop", names: ["shop", "analytics"], complete: true };
const rollupKey: DbObjectKey = { database: "analytics", schema: "public", kind: "routine", name: "rollup", arguments: null, table: null };
const withNames = (names: DbSchemaState) => seedObjectNames("analytics", names);

test("a pin in another database loads that database's object names only when it is opened", async () => {
  seedSchemas([schema], { hostId: HOST, databases: analytics });
  saveObjects([tableKey("events", "analytics"), rollupKey]);
  actions.loadObjectNames.mockImplementation(async () => withNames(loaded({
    schemas: [schemaNode({ routines: [{ name: "rollup", kind: "procedure", arguments: null, returns: null }] })],
  })));
  show();
  expect(row("events").textContent).toBe("eventsanalytics · public");
  expect(within(row("events")).getByText("events").className).not.toContain("italic");
  expect(actions.loadObjectNames).not.toHaveBeenCalled();
  fireEvent.doubleClick(row("events"));
  expect(actions.openTable).toHaveBeenCalledWith(ID, { schema: "public", table: "events" }, "data", "analytics", "table");
  expect(actions.loadObjectNames).not.toHaveBeenCalled();
  fireEvent.contextMenu(row("rollup"));
  expect(menuItem("database.workspace.explorer.showDefinition").disabled).toBe(false);
  fireEvent.click(menuItem("database.workspace.explorer.showDefinition"));
  expect(actions.loadObjectNames).toHaveBeenCalledWith(ID, ["analytics"]);
  await waitFor(() => expect(actions.openDefinition)
    .toHaveBeenCalledWith(ID, "analytics", { schema: "public", name: "rollup", kind: "procedure", arguments: null, table: null }));
});

test("a pinned view in a database whose names aren't loaded opens as a view", () => {
  seedSchemas([schema], { hostId: HOST, databases: analytics });
  saveObjects([tableObjectKey({ schema: "public", table: "daily" }, "view", "analytics")]);
  show();
  fireEvent.doubleClick(row("daily"));
  expect(actions.openTable).toHaveBeenCalledWith(ID, { schema: "public", table: "daily" }, "data", "analytics", "view");
});

test("a pin whose database's object names failed to load is dimmed with the reason, and opening it loads them again", async () => {
  seedSchemas([schema], { hostId: HOST, databases: analytics });
  withNames({ tree: null, loading: false, error: new Error("permission denied") });
  saveObjects([rollupKey]);
  actions.loadObjectNames.mockImplementation(async () => withNames(loaded({
    schemas: [schemaNode({ routines: [{ name: "rollup", kind: "procedure", arguments: null, returns: null }] })],
  })));
  show();
  const failed = row("rollup");
  expect(failed.textContent).toBe("rolluppermission denied");
  expect(failed.title).toBe("rollup — analytics · public · permission denied");
  expect(within(failed).getByText("rollup").className).toContain("italic");
  fireEvent.contextMenu(failed);
  expect(menuItem("database.workspace.explorer.showDefinition").disabled).toBe(false);
  fireEvent.click(menuItem("database.workspace.explorer.showDefinition"));
  expect(actions.loadObjectNames).toHaveBeenCalledWith(ID, ["analytics"]);
  await waitFor(() => expect(actions.openDefinition)
    .toHaveBeenCalledWith(ID, "analytics", { schema: "public", name: "rollup", kind: "procedure", arguments: null, table: null }));
});

test("without a saved connection, Pin is greyed out with the reason", () => {
  seedSchemas([schema], { hostId: null });
  show();
  fireEvent.contextMenu(row("orders"));
  expect(menuItem("database.workspace.explorer.pin").disabled).toBe(true);
  expect(menuItem("database.workspace.explorer.pin").title).toBe("database.workspace.explorer.pinUnavailable");
});

test("the filter narrows pinned and recent objects too", () => {
  saveObjects([tableKey("users"), tableKey("orders")], [routineKey]);
  show();
  fireEvent.change(screen.getByPlaceholderText("database.workspace.explorer.filter"), { target: { value: "ord" } });
  expect(row("database.workspace.explorer.pinned").textContent).toBe("database.workspace.explorer.pinned1");
  expect(screen.queryByText("database.workspace.explorer.recent")).toBeNull();
  expect(screen.queryAllByText("users")).toHaveLength(0);
});

test("a table row shows its compact row estimate, and nothing when there is none", () => {
  seedSchemas([schemaNode({ tables: [tableNode("orders", { rows: 2_341_882 }), tableNode("users")] })], { hostId: HOST });
  show();
  expect(row("orders").textContent).toBe("ordersdatabase.table.approx:2.3M");
  expect(row("orders").title).toBe("orders — database.workspace.explorer.rowsEstimate:2,341,882");
  expect(row("users").textContent).toBe("users");
  expect(row("users").title).toBe("");
});

test("schema row menu offers New table…", () => {
  show();
  fireEvent.contextMenu(row("public"));
  const item = menuItem("database.tools.choice");
  expect(item.disabled).toBe(false);
  fireEvent.click(item);
  expect(activeTab(useDatabaseStore.getState().sessions[ID]).tool).toEqual({ kind: "new-table", table: null, schema: "public" });
});

test("on a read-only host the schema row's New table… is greyed out with the reason", () => {
  render(<SchemaExplorer sessionId={ID} connection={{ ...connection, database: { engine: "postgres", read_only: true } }} connected />);
  fireEvent.contextMenu(row("public"));
  expect(menuItem("database.tools.choice").disabled).toBe(true);
  expect(menuItem("database.tools.choice").title).toBe("database.design.reason.readOnly");
});
