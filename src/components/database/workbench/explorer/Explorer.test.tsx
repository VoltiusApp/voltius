// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@/i18n";
import type { DbObject, ObjectRef, TableDetails } from "@/lib/database/types";
import { useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import { SessionHostProvider, type SessionHost } from "../sessionHost";
import { Explorer } from "./Explorer";

const SINGLE_SCHEMA = [{ name: "public", isDefault: true }];

const h = vi.hoisted(() => ({
  invalidate: vi.fn(),
  query: vi.fn(async () => [{ columns: [], rows: [], affected: 0, truncated: false }]),
  schemas: [] as { name: string; isDefault: boolean }[],
}));

vi.mock("@/stores/databaseCatalogStore", () => {
  const key = (...parts: string[]) => JSON.stringify(parts);
  const ready = <T,>(data: T) => ({ status: "ready" as const, data, reload: () => undefined });
  const table = (name: string, extra: Partial<DbObject> = {}): DbObject => ({
    schema: "public", name, kind: "table", editable: true, ...extra,
  });
  const orders: TableDetails = {
    ref: { schema: "public", name: "orders", kind: "table" },
    columns: [
      { name: "id", type: "integer", nullable: false, defaultValue: null, comment: null, collation: null,
        primaryKeyOrdinal: 1, writable: false, autoIncrement: true },
      { name: "total", type: "numeric(12,2)", nullable: true, defaultValue: null, comment: "Gross",
        collation: null, primaryKeyOrdinal: 0, writable: true, autoIncrement: false },
    ],
    primaryKey: ["id"], indexes: [], foreignKeys: [], referencedBy: [], constraints: [], triggers: [],
    comment: null,
  };
  return {
    catalogKeys: {
      databases: (s: string) => key(s, "databases"),
      schemas: (s: string) => key(s, "schemas"),
      objects: (s: string, schema: string, kind: string) => key(s, "objects", schema, kind),
      table: (s: string, ref: ObjectRef) => key(s, "table", ref.schema, ref.name, ref.kind),
      columns: (s: string) => key(s, "all-columns"),
    },
    useSchemas: () => ready(h.schemas),
    useDatabases: () => ready(["shop", "analytics"]),
    useObjects: (_s: unknown, schema: string | null, kind: string) =>
      schema === "public" && kind === "table"
        ? ready([table("customers", { rowEstimate: 1200 }), table("orders", { rowEstimate: 12_000, comment: "All orders" })])
        : ready([]),
    useTableDetails: (_s: unknown, ref: ObjectRef | null) =>
      ref?.name === "orders" ? ready(orders) : { status: "loading" as const, reload: () => undefined },
    fetchTableDetails: async () => orders,
    invalidateCatalog: h.invalidate,
    dropCatalog: vi.fn(),
  };
});

vi.mock("@/lib/database/metadata", () => ({
  supportedKinds: () => ["table", "view"],
  qualifiedName: (_e: string, ref: ObjectRef) => '"' + ref.schema + '"."' + ref.name + '"',
  sqlTemplate: (_e: string, ref: ObjectRef, columns: string[], kind: string) =>
    kind.toUpperCase() + " " + columns.join(", ") + " FROM " + ref.name,
  tableActionStatements: (_e: string, ref: ObjectRef, action: { kind: string }) => [
    action.kind.toUpperCase() + " TABLE " + ref.name,
  ],
  objectDdl: async () => "CREATE TABLE orders ()",
  searchCatalog: async () => [],
  listDatabases: async () => [],
}));

vi.mock("@/lib/database/sqlText", () => ({
  analyzeSql: () => ({ readOnly: false, dangerous: ["drop"], kinds: ["DROP"] }),
}));
vi.mock("@/lib/database/client", () => ({ query: h.query, disconnect: vi.fn(), transaction: vi.fn(), cancel: vi.fn() }));
vi.mock("@/lib/database/profiles", () => ({ listConnections: vi.fn(async () => []) }));
vi.mock("../../connections/openConnection", () => ({
  openSavedConnection: vi.fn(),
  PasswordRequiredError: class extends Error {},
  environmentColor: () => undefined,
  engineIcon: () => "lucide:database",
}));

const host: SessionHost = { attach: vi.fn(), close: vi.fn(async () => undefined) };

function setup(environment: "" | "production" = "") {
  useDatabaseWorkbench.setState({ sessions: [], activeSessionId: "", paletteOpen: false });
  useDatabaseWorkbench.getState().addSession(
    { id: "s1", name: "shop", engine: "postgresql", writable: true, database: "shop", serverVersion: "16" },
    { environment },
  );
  function Harness() {
    const session = useDatabaseWorkbench((s) => s.sessions[0]);
    return (
      <SessionHostProvider value={host}>
        <Explorer session={session} />
      </SessionHostProvider>
    );
  }
  render(<Harness />);
}

const store = () => useDatabaseWorkbench.getState().sessions[0];
const item = (name: string | RegExp) => screen.getByRole("treeitem", { name });

beforeEach(() => {
  vi.clearAllMocks();
  h.schemas = SINGLE_SCHEMA;
});
afterEach(cleanup);

test("opens a single schema's tables with row estimates and comments", async () => {
  setup();
  expect(await screen.findByRole("treeitem", { name: /orders/ })).toBeTruthy();
  expect(item(/^public/).getAttribute("aria-expanded")).toBe("true");
  expect(within(item(/orders/)).getByText("12K")).toBeTruthy();
  expect(item(/orders/).getAttribute("title")).toContain("All orders");
});

test("next to other schemas the default schema opens without its table list", async () => {
  h.schemas = [{ name: "public", isDefault: true }, { name: "audit", isDefault: false }];
  setup();
  await waitFor(() => expect(item(/^public/).getAttribute("aria-expanded")).toBe("true"));
  expect(item(/^audit/).getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("treeitem", { name: /orders/ })).toBeNull();
});

test("filter keeps matching objects and highlights the match", async () => {
  setup();
  await screen.findByRole("treeitem", { name: /orders/ });
  fireEvent.change(screen.getByRole("textbox", { name: "Filter" }), { target: { value: "ord" } });
  await waitFor(() => expect(screen.queryByRole("treeitem", { name: /customers/ })).toBeNull());
  expect(item(/orders/).querySelector("mark")?.textContent).toBe("ord");
  // Every schema's lists are searched, so the "only loaded objects" hint stays away.
  expect(screen.queryByText(/already loaded/)).toBeNull();
});

test("filter finds objects in a collapsed schema", async () => {
  h.schemas = [{ name: "audit", isDefault: true }, { name: "public", isDefault: false }];
  setup();
  await waitFor(() => expect(item(/^audit/).getAttribute("aria-expanded")).toBe("true"));
  fireEvent.change(screen.getByRole("textbox", { name: "Filter" }), { target: { value: "ord" } });
  expect(await screen.findByRole("treeitem", { name: /orders/ })).toBeTruthy();
});

test("keyboard: arrows select, Right expands columns, Enter opens a table tab", async () => {
  setup();
  await screen.findByRole("treeitem", { name: /orders/ });
  const tree = screen.getByRole("tree");
  fireEvent.click(item(/orders/));
  fireEvent.keyDown(tree, { key: "ArrowRight" });
  expect(await screen.findByRole("treeitem", { name: /total/ })).toBeTruthy();
  expect(item(/^id/).getAttribute("title")).toContain("NOT NULL");
  fireEvent.keyDown(tree, { key: "ArrowUp" });
  expect(item(/customers/).getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(tree, { key: "Enter" });
  const tab = store().tabs.find((t) => t.kind === "table");
  expect(tab).toMatchObject({ title: "customers", view: "data", object: { name: "customers" } });
  expect(store().explorer.schema).toBe("public");
});

test("SQL templates from the context menu land in a new query tab", async () => {
  setup();
  fireEvent.contextMenu(await screen.findByRole("treeitem", { name: /orders/ }));
  fireEvent.click(screen.getByText("New query"));
  fireEvent.click(await screen.findByText("SELECT"));
  await waitFor(() => expect(store().tabs.some((t) => t.kind === "query" && t.sql === "SELECT id, total FROM orders")).toBe(true));
});

test("dropping on production previews the SQL and needs the typed name", async () => {
  setup("production");
  fireEvent.contextMenu(await screen.findByRole("treeitem", { name: /orders/ }));
  fireEvent.click(screen.getByText("Drop"));
  expect(screen.getByLabelText("SQL preview").textContent).toBe("DROP TABLE orders;");
  const drops = screen.getAllByRole("button", { name: "Drop" });
  const confirm = drops[drops.length - 1];
  expect((confirm as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByRole("textbox", { name: /Type the name/ }), { target: { value: "orders" } });
  fireEvent.click(confirm);
  await waitFor(() => expect(h.query).toHaveBeenCalledWith("s1", { sql: "DROP TABLE orders", parameters: [] }));
  expect(h.invalidate).toHaveBeenCalledWith("s1", "public");
});
