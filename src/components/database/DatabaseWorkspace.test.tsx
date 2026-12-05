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
  dbImportCancel: vi.fn(async () => {}),
}));
vi.mock("@/services/importFile", () => ({ pickImportFile: vi.fn() }));
vi.mock("./DatabaseStatusStrip", () => ({ DatabaseStatusStrip: () => null }));
vi.mock("./shared/SqlEditor", () => ({
  SqlEditor: () => <div data-testid="sql-editor" />,
  SqlPreview: () => null,
  runEditorSelection: vi.fn(),
}));

import type { Connection } from "@/types";
import { useDatabaseStore } from "@/stores/databaseStore";
import { useSessionStore } from "@/stores/sessionStore";
import { loadedSchemas, schemaNode, tableNode } from "@/lib/database/schemaTestFixtures";
import { DatabaseWorkspace } from "./DatabaseWorkspace";

const ID = "s1";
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

test("the explorer's Tools menu greys a writing tool out on a read-only host, with the reason", () => {
  render(<DatabaseWorkspace sessionId={ID} connection={host(true)} statusBarVisible={false} />);
  fireEvent.click(screen.getByTitle("database.tools.menu"));
  const item = screen.getByText("database.tools.choice").closest("button")!;
  expect(item.disabled).toBe(true);
  expect(item.title).toBe("database.tools.reason.readOnly");
});

test("the Tools menu opens the tool in a tab of its own", () => {
  useSessionStore.setState({ sessions: [{ id: ID, connectionId: "c1", connectionName: "crm", status: "connected", type: "database" }], activeSessionId: ID });
  useDatabaseStore.getState().setText(ID, "SELECT 1");
  render(<DatabaseWorkspace sessionId={ID} connection={host(false)} statusBarVisible={false} />);
  fireEvent.click(screen.getByTitle("database.tools.menu"));
  fireEvent.click(screen.getByText("database.tools.choice").closest("button")!);
  const s = useDatabaseStore.getState().sessions[ID];
  expect(s.tabs).toHaveLength(2);
  expect(s.tabs[1]).toMatchObject({ name: "Import CSV", tool: { kind: "import", table: null } });
  expect(s.activeTabId).toBe(s.tabs[1].id);
});

test("a table's menu sets its tools apart with a divider", () => {
  const column = { name: "id", type_name: "int4", nullable: false, primary_key: true, generated: false, comparable: true };
  const schema = schemaNode({ tables: [tableNode("orders", { columns: [column] })] });
  useDatabaseStore.setState((s) => ({ sessions: { ...s.sessions, [ID]: { ...s.sessions[ID], schemas: loadedSchemas([schema]) } } }));
  render(<DatabaseWorkspace sessionId={ID} connection={host(false)} statusBarVisible={false} />);
  fireEvent.contextMenu(screen.getByText("orders"));
  const item = screen.getByText("database.tools.choice").closest("button")!;
  expect(item.previousElementSibling?.className).toContain("h-px");
});
