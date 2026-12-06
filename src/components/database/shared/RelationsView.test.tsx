// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: { rule?: string }) => (o?.rule ? `${k} ${o.rule}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("./SqlEditor", () => ({ SqlPreview: () => null }));
vi.mock("@/services/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/database")>()),
  dbDescribeTable: vi.fn(async () => ({ columns: [], indexes: [], constraints: [], comment: null, ddl: "" })),
  dbTableReferences: vi.fn(async () => []),
}));
vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });

import type { DbConstraintDetail, DbIncomingKey, DbTableDetails } from "@/services/database";
import { activeTab, useDatabaseStore, type DbQueryTab } from "@/stores/databaseStore";
import { Pills } from "@/components/shared/Pills";
import { schemaNode, tableNode } from "@/lib/database/schemaTestFixtures";
import type { DatabaseEngine } from "@/types";
import { ID, connect, seedSchemas } from "./filterTestFixtures";
import { RelationsView } from "./RelationsView";
import { TableDetailsView } from "./TableDetailsView";
import { useTableViewOptions } from "./tableViews";

const openTable = vi.fn(async (..._args: unknown[]) => {});

const fk = (name: string, columns: string[], to: { schema: string; table: string; columns: string[] }, onDelete: string | null = null): DbConstraintDetail =>
  ({ name, kind: "foreign_key", columns, definition: "", references: { ...to, on_delete: onDelete, on_update: null } });
const withKeys = (constraints: DbConstraintDetail[]): DbTableDetails => ({ columns: [], indexes: [], constraints, comment: null, ddl: "" });
const into = (schema: string, table: string, key: DbConstraintDetail): DbIncomingKey => ({ schema, table, key });

const orders = { schema: "sales", table: "orders" };
const toCustomers = fk("orders_customer_id_fkey", ["customer_id"], { schema: "public", table: "customers", columns: ["id"] }, "CASCADE");
const fromInvoices = into("public", "invoices", fk("invoices_order_id_fkey", ["order_id"], { ...orders, columns: ["id"] }));

const seed = (over: Partial<DbQueryTab>, kind: "table" | "view" = "table") => {
  const { tabs } = useDatabaseStore.getState().sessions[ID];
  seedSchemas([schemaNode({ name: orders.schema, tables: [tableNode(orders.table, { kind })] })], {
    tabs: tabs.map((t) => ({ ...t, table: orders, view: "relations" as const, details: withKeys([]), references: [], ...over })),
  });
};

const show = (layout: "table" | "list" = "table") =>
  render(<RelationsView sessionId={ID} session={useDatabaseStore.getState().sessions[ID]} layout={layout} />).container;
const section = (container: HTMLElement, key: string) => container.querySelector<HTMLElement>(`[data-db-structure=${key}]`);

const pickView = vi.fn();

function ViewPills() {
  const session = useDatabaseStore((s) => s.sessions[ID]);
  return <Pills labelled value="data" onChange={pickView} options={useTableViewOptions(session)} />;
}

afterEach(cleanup);

const reset = (engine: DatabaseEngine) => {
  vi.clearAllMocks();
  useDatabaseStore.setState({ sessions: {}, openTable });
  useDatabaseStore.getState().ensure(ID, engine);
};

beforeEach(() => reset("postgres"));

test("lists outgoing and incoming keys", () => {
  seed({ details: withKeys([toCustomers]), references: [fromInvoices] });
  const container = show();
  const out = section(container, "references");
  expect(out?.textContent).toContain("database.table.relations.references");
  expect(out?.textContent).toContain("public.customers");
  expect(out?.textContent).toContain("customer_id → id");
  expect(out?.textContent).toContain("database.table.relations.onDelete CASCADE");
  expect(out?.textContent).toContain("orders_customer_id_fkey");
  expect(out?.querySelectorAll("button")).toHaveLength(1);
  expect(out?.querySelector(".select-text")).toBeNull();
  const incoming = section(container, "referencedBy");
  expect(incoming?.textContent).toContain("database.table.relations.referencedBy");
  expect(incoming?.textContent).toContain("public.invoices");
  expect(incoming?.textContent).toContain("order_id → id");
  expect(incoming?.querySelectorAll("button")).toHaveLength(1);
  expect(container.textContent).toContain("database.table.head.rules");
  const head = [...out!.querySelectorAll("span")].find((span) => span.textContent === "database.table.head.table")!;
  expect(out!.querySelector("button")!.parentElement).toBe(head.parentElement!.parentElement);
  expect(out!.parentElement).toBe(incoming!.parentElement);
  expect(out!.parentElement!.hasAttribute("data-db-sections")).toBe(true);
});

test("opens the other table in the tab's database", () => {
  seed({ details: withKeys([toCustomers]), references: [fromInvoices], database: "shop" });
  const container = show();
  fireEvent.click(section(container, "references")!.querySelector("button")!);
  expect(openTable).toHaveBeenLastCalledWith(ID, { schema: "public", table: "customers" }, "data", "shop");
  fireEvent.click(section(container, "referencedBy")!.querySelector("button")!);
  expect(openTable).toHaveBeenLastCalledWith(ID, { schema: "public", table: "invoices" }, "data", "shop");
});

test("on MySQL, a table in another database opens in that database", () => {
  reset("mysql");
  seed({ table: { schema: "shop", table: "orders" }, database: null, details: withKeys([fk("fk_customer", ["customer_id"], { schema: "crm", table: "customers", columns: ["id"] })]) });
  fireEvent.click(section(show(), "references")!.querySelector("button")!);
  expect(openTable).toHaveBeenCalledWith(ID, { schema: "crm", table: "customers" }, "data", "crm");
});

test("a self reference shows in both sections, named without its schema", () => {
  const parent = fk("orders_parent_id_fkey", ["parent_id"], { ...orders, columns: ["id"] });
  seed({ details: withKeys([parent]), references: [into(orders.schema, orders.table, parent)] });
  const container = show();
  for (const key of ["references", "referencedBy"]) {
    const s = section(container, key);
    expect(s?.textContent).toContain("parent_id → id");
    expect(s?.textContent).toContain("orders");
    expect(s?.textContent).not.toContain("sales.orders");
  }
});

test("on SQLite, a table in another attached schema is named with its schema", () => {
  reset("sqlite");
  const main = { schema: "main", table: "orders" };
  seed({ table: main, references: [into("aux", "invoices", fk("fk_order", ["order_id"], { ...main, columns: ["id"] }))] });
  const incoming = section(show(), "referencedBy");
  expect(incoming?.textContent).toContain("aux.invoices");
});

test("on SQLite, a key to the implicit primary key shows only its own columns", () => {
  reset("sqlite");
  const main = { schema: "main", table: "orders" };
  seed({ table: main, details: withKeys([fk("fk_customer", ["customer_id"], { schema: "main", table: "customers", columns: [] })]) });
  const out = section(show(), "references");
  expect(out?.textContent).toContain("customer_id");
  expect(out?.textContent).not.toContain("→");
});

test("a table without foreign keys says so", () => {
  seed({});
  const container = show();
  expect(container.textContent).toContain("database.table.relations.none");
  expect(section(container, "references")).toBeNull();
});

test("list layout renders cards without column heads", () => {
  seed({ details: withKeys([toCustomers]), references: [fromInvoices] });
  const container = show("list");
  expect(section(container, "references")?.querySelector("button")?.textContent).toContain("public.customers");
  expect(section(container, "referencedBy")?.querySelector("button")?.textContent).toContain("public.invoices");
  expect(container.textContent).not.toContain("database.table.head.table");
  const card = section(container, "references")!.querySelector("button")!;
  expect([...card.children].map((child) => child.textContent)).toEqual([
    "public.customers", "customer_id → id", "database.table.relations.onDelete CASCADE", "orders_customer_id_fkey",
  ]);
});

test("outgoing keys show while incoming ones load", () => {
  seed({ details: withKeys([toCustomers]), references: null, detailsLoading: true });
  const container = show();
  expect(section(container, "references")).not.toBeNull();
  expect(screen.getByRole("status").textContent).toContain("database.table.relations.loading");
  expect(container.textContent).not.toContain("database.table.relations.none");
});

test("the Relations view of a database view says views have no keys", () => {
  seed({}, "view");
  expect(show().textContent).toContain("database.table.relations.viewHasNone");
});

test("relations pill is greyed on a view, with the reason", () => {
  seed({}, "view");
  render(<ViewPills />);
  const pill = screen.getByRole<HTMLButtonElement>("button", { name: "database.table.views.relations" });
  expect(pill.disabled).toBe(false);
  expect(pill.getAttribute("aria-disabled")).toBe("true");
  expect(pill.title).toBe("database.table.relations.viewHasNone");
  fireEvent.click(pill);
  expect(pickView).not.toHaveBeenCalled();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "database.table.views.structure" }).getAttribute("aria-disabled")).toBeNull();
});

test("relations pill is available on a table", () => {
  seed({});
  render(<ViewPills />);
  const pill = screen.getByRole<HTMLButtonElement>("button", { name: "database.table.views.relations" });
  expect(pill.getAttribute("aria-disabled")).toBeNull();
  expect(pill.title).toBe("");
  fireEvent.click(pill);
  expect(pickView).toHaveBeenCalledWith("relations");
});

test("the details view routes Relations and sums up its keys in the header", () => {
  seed({ details: withKeys([toCustomers]), references: [fromInvoices] });
  const { container } = render(<TableDetailsView sessionId={ID} session={useDatabaseStore.getState().sessions[ID]} layout="table" />);
  expect(container.querySelector("[data-db-relations-view]")).not.toBeNull();
  expect(container.textContent).toContain("database.table.relations.summary");
  expect(container.textContent).not.toContain("database.table.columnCount");
});

test("a failed read of incoming keys shows above the outgoing ones", () => {
  seed({ details: withKeys([toCustomers]), references: null, referencesError: new Error("permission denied") });
  const { container } = render(<TableDetailsView sessionId={ID} session={useDatabaseStore.getState().sessions[ID]} layout="table" />);
  expect(container.textContent).toContain("permission denied");
  expect(section(container, "references")).not.toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
});

const details = () => render(<TableDetailsView sessionId={ID} session={useDatabaseStore.getState().sessions[ID]} layout="table" />);
const showInEr = () => screen.getByRole<HTMLButtonElement>("button", { name: "database.tools.er.show" });

test("Show in ER diagram opens the diagram on the table", () => {
  connect("connected");
  seed({ details: withKeys([toCustomers]), references: [fromInvoices] });
  details();
  expect(showInEr().getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(showInEr());
  expect(activeTab(useDatabaseStore.getState().sessions[ID]).tool).toEqual({ kind: "er-diagram", table: orders, schema: null });
});

test("Show in ER diagram is greyed with the reason while disconnected, and on a view", () => {
  connect("disconnected");
  seed({ details: withKeys([toCustomers]), references: [] });
  details();
  expect(showInEr().getAttribute("aria-disabled")).toBe("true");
  expect(showInEr().title).toBe("database.tools.reason.disconnected");
  fireEvent.click(showInEr());
  expect(activeTab(useDatabaseStore.getState().sessions[ID]).tool).toBeNull();
  cleanup();
  connect("connected");
  seed({}, "view");
  details();
  expect(showInEr().title).toBe("database.table.relations.viewHasNone");
});
