// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/services/database", () => ({
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({ schemas: [] })),
  dbDatabases: vi.fn(async () => ({ names: [], default: null, complete: true })),
  dbToolCancel: vi.fn(async () => {}),
}));
vi.mock("@/services/importFile", () => ({ pickImportFile: vi.fn() }));
vi.mock("./DatabaseStatusStrip", () => ({ DatabaseStatusStrip: () => null }));
vi.mock("./shared/SqlEditor", () => ({
  SqlEditor: () => <div data-testid="sql-editor" />,
  SqlPreview: () => null,
  runEditorSelection: vi.fn(),
  formatBlock: () => null,
}));

import type { Connection } from "@/types";
import { activeTab, useDatabaseStore } from "@/stores/databaseStore";
import { useSessionStore } from "@/stores/sessionStore";
import { DATABASE_LAYOUT_DEFAULT, useUIStore } from "@/stores/uiStore";
import { loadedSchemas, schemaNode, tableNode } from "@/lib/database/schemaTestFixtures";
import { DatabaseWorkspace } from "./DatabaseWorkspace";

const ID = "s1";
const connect = () => useSessionStore.setState({
  sessions: [{ id: ID, connectionId: "c1", connectionName: "crm", status: "connected", type: "database" }],
  activeSessionId: ID,
});
const toolItems = () => screen.getAllByText("database.tools.choice").map((item) => item.closest("button")!);
const host = (readOnly: boolean) =>
  ({ id: "c1", name: "crm", host: "db", port: 5432, connection_type: "database", database: { engine: "postgres", read_only: readOnly } }) as unknown as Connection;

afterEach(cleanup);
beforeEach(() => {
  useSessionStore.setState({ sessions: [], activeSessionId: null });
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(ID, "postgres");
});

test("a tool tab shows its tool instead of the SQL editor and results", () => {
  render(<DatabaseWorkspace sessionId={ID} connection={host(false)} statusBarVisible={false} />);
  expect(screen.queryByTestId("sql-editor")).toBeTruthy();
  expect(document.querySelector("[data-db-results]")).toBeTruthy();

  act(() => useDatabaseStore.getState().openTool(ID, "import", { table: { schema: "public", table: "orders" } }));
  expect(document.querySelector('[data-db-tool="import"]')).toBeTruthy();
  expect(document.querySelector("[data-db-import]")).toBeTruthy();
  expect(screen.queryByTestId("sql-editor")).toBeNull();
  expect(document.querySelector("[data-db-results]")).toBeNull();
});

test("the explorer's Tools menu greys the writing tools out on a read-only host, with the reason, and keeps the dump and the comparisons", () => {
  connect();
  render(<DatabaseWorkspace sessionId={ID} connection={host(true)} statusBarVisible={false} />);
  fireEvent.click(screen.getByTitle("database.tools.menu"));
  const [importItem, dumpItem, restoreItem, schemaDiffItem, dataDiffItem, copyItem] = toolItems();
  for (const item of [importItem, restoreItem]) {
    expect(item.disabled).toBe(true);
    expect(item.title).toBe("database.tools.reason.readOnly");
  }
  for (const item of [dumpItem, schemaDiffItem, dataDiffItem, copyItem]) expect(item.disabled).toBe(false);
});

test("the Tools menu opens the tool in a tab of its own", () => {
  connect();
  useDatabaseStore.getState().setText(ID, "SELECT 1");
  render(<DatabaseWorkspace sessionId={ID} connection={host(false)} statusBarVisible={false} />);
  fireEvent.click(screen.getByTitle("database.tools.menu"));
  fireEvent.click(toolItems()[0]);
  const s = useDatabaseStore.getState().sessions[ID];
  expect(s.tabs).toHaveLength(2);
  expect(s.tabs[1]).toMatchObject({ name: "Import CSV", tool: { kind: "import", table: null } });
  expect(s.activeTabId).toBe(s.tabs[1].id);
});

const seedOrders = () => {
  const column = { name: "id", type_name: "int4", nullable: false, primary_key: true, generated: false, comparable: true };
  const schema = schemaNode({ tables: [tableNode("orders", { columns: [column] })] });
  useDatabaseStore.setState((s) => ({ sessions: { ...s.sessions, [ID]: { ...s.sessions[ID], schemas: loadedSchemas([schema]) } } }));
  connect();
};

test("a table's menu sets its tools apart with a divider", () => {
  seedOrders();
  render(<DatabaseWorkspace sessionId={ID} connection={host(false)} statusBarVisible={false} />);
  fireEvent.contextMenu(screen.getByText("orders"));
  const items = toolItems();
  expect(items).toHaveLength(5);
  expect(items[0].previousElementSibling?.className).toContain("h-px");
  expect(items[3].previousElementSibling?.className ?? "").not.toContain("h-px");
  expect(items[4].previousElementSibling?.className).toContain("h-px");
  fireEvent.click(items[1]);
  expect(activeTab(useDatabaseStore.getState().sessions[ID]).tool).toEqual({ kind: "dump", table: { schema: "public", table: "orders" }, schema: null });
});

test("a table's menu offers Copy table on that table, even on a read-only host", () => {
  seedOrders();
  render(<DatabaseWorkspace sessionId={ID} connection={host(true)} statusBarVisible={false} />);
  fireEvent.contextMenu(screen.getByText("orders"));
  const copy = toolItems()[3];
  expect(copy.disabled).toBe(false);
  fireEvent.click(copy);
  expect(activeTab(useDatabaseStore.getState().sessions[ID]).tool).toEqual({ kind: "copy-table", table: { schema: "public", table: "orders" }, schema: null });
});

test("a database's menu offers the dump, the restore, the comparisons, New table and its users on that database", () => {
  connect();
  useDatabaseStore.setState((s) => ({
    sessions: { ...s.sessions, [ID]: { ...s.sessions[ID], databases: { default: "crm", names: ["crm", "archive"], complete: true } } },
  }));
  render(<DatabaseWorkspace sessionId={ID} connection={host(false)} statusBarVisible={false} />);
  const archive = screen.getByText("archive");
  fireEvent.contextMenu(archive);
  const items = toolItems();
  expect(items).toHaveLength(7);
  expect(items[0].previousElementSibling?.className).toContain("h-px");
  expect(items[5].previousElementSibling?.className ?? "").not.toContain("h-px");
  expect(items[6].previousElementSibling?.className).toContain("h-px");
  fireEvent.click(items[1]);
  const tab = () => activeTab(useDatabaseStore.getState().sessions[ID]);
  expect(tab()).toMatchObject({ database: "archive", tool: { kind: "restore", table: null } });
  fireEvent.contextMenu(archive);
  fireEvent.click(toolItems()[5]);
  expect(tab()).toMatchObject({ database: "archive", tool: { kind: "users", table: null } });
});

test("the explorer's edge follows the pointer when the UI is scaled", () => {
  useUIStore.setState({ uiScale: 1.25, databaseLayout: { ...DATABASE_LAYOUT_DEFAULT, explorerWidth: 300 } });
  try {
    render(<DatabaseWorkspace sessionId={ID} connection={host(false)} statusBarVisible={false} />);
    const handle = screen.getByLabelText("database.workspace.resizeExplorer");
    fireEvent.pointerDown(handle, { button: 0, clientX: 375, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 500, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientX: 500, pointerId: 1 });
    expect(useUIStore.getState().databaseLayout.explorerWidth).toBe(400);
  } finally {
    useUIStore.setState({ uiScale: 1, databaseLayout: DATABASE_LAYOUT_DEFAULT });
  }
});
