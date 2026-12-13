// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/services/database", () => ({
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({
    schemas: [{
      name: "public",
      tables: [{
        name: "orders",
        kind: "table",
        columns: [{ name: "id", type_name: "int4", nullable: false, primary_key: true, generated: false, comparable: true }],
        rows: null,
      }],
      routines: [],
      triggers: [],
      sequences: [],
    }],
  })),
  dbDatabases: vi.fn(async () => ({ names: [], default: null, complete: true })),
  dbToolCancel: vi.fn(async () => {}),
  dbWriteEffects: vi.fn(async () => ({ cascades: [], noRollback: null })),
}));
vi.mock("@/services/importFile", () => ({ pickImportFile: vi.fn() }));
vi.mock("@/components/terminal/SessionView", () => ({ SessionConnectionOverlay: () => null }));
vi.mock("@/components/mobile/sheets/BottomSheet", () => ({
  default: ({ title, children }: { title?: string; children: ReactNode }) => <div role="dialog" aria-label={title}>{children}</div>,
}));
vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
vi.mock("../shared/SqlEditor", () => ({
  SqlEditor: () => <div data-testid="sql-editor" />,
  SqlPreview: () => null,
  runEditorSelection: vi.fn(),
  formatBlock: () => null,
}));

import type { Connection } from "@/types";
import { activeTab, useDatabaseStore } from "@/stores/databaseStore";
import { loadedSchemas, schemaNode, tableNode } from "@/lib/database/schemaTestFixtures";
import { useSessionStore } from "@/stores/sessionStore";
import { useNotificationStore } from "@/stores/notificationStore";
import { installGreyedTapReasons } from "@/services/greyedReason";
import { touchTap } from "@/test/touchTap";
import { MobileDatabaseScreen } from "./MobileDatabaseScreen";

const ID = "s1";
const host = (readOnly: boolean) =>
  ({ id: "c1", name: "crm", host: "db", port: 5432, connection_type: "database", database: { engine: "postgres", read_only: readOnly } }) as unknown as Connection;
const show = (readOnly = false) => render(<MobileDatabaseScreen sessionId={ID} connection={host(readOnly)} />);
const toolScreen = () => document.querySelector<HTMLElement>('[data-mobile-db-tool="import"]');
const toolHeader = () => within(toolScreen()!.querySelector("header")!);
const store = () => useDatabaseStore.getState().sessions[ID];
const toastMessages = () => useNotificationStore.getState().toasts.map((x) => x.message);

afterEach(cleanup);
beforeEach(() => {
  useSessionStore.setState({ sessions: [{ id: ID, connectionId: "c1", connectionName: "crm", status: "connected", type: "database" }], activeSessionId: ID });
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(ID, "postgres");
  useNotificationStore.setState({ toasts: [] });
});

test("Tools opens Import CSV full screen, and back returns to Tables keeping the tool's tab", () => {
  show();
  fireEvent.click(screen.getByRole("button", { name: "database.tools.menu" }));
  const sheet = screen.getByRole("dialog", { name: "database.tools.menu" });
  expect([...sheet.querySelectorAll("[data-mobile-db-tool-choice]")].map((row) => row.getAttribute("data-mobile-db-tool-choice"))).toEqual(["import", "dump", "restore", "schema-diff", "data-diff", "copy-table", "new-table", "users", "er-diagram", "monitor"]);
  fireEvent.click(sheet.querySelector('[data-mobile-db-tool-choice="import"]')!);

  const tool = toolScreen()!;
  expect(tool.querySelector("[data-db-import]")).toBeTruthy();
  expect(toolHeader().getByText("database.tools.import.title")).toBeTruthy();

  fireEvent.click(tool.querySelector("[data-mobile-back]")!);
  expect(toolScreen()).toBeNull();
  expect(document.querySelector("[data-mobile-db-tables]")).toBeTruthy();
  expect(store().tabs.some((tab) => tab.tool?.kind === "import")).toBe(true);
  expect(activeTab(store()).tool).toBeNull();
});

test("on a read-only host the Tools sheet greys Import CSV out with the reason", () => {
  show(true);
  fireEvent.click(screen.getByRole("button", { name: "database.tools.menu" }));
  const row = document.querySelector<HTMLButtonElement>('[data-mobile-db-tool-choice="import"]')!;
  expect(row.disabled).toBe(true);
  expect(within(row).getByText("database.tools.reason.readOnly")).toBeTruthy();
});

test("a table's action sheet opens Import CSV preset to that table", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "database.export.tableActions: orders" }));
  fireEvent.click(document.querySelector('[data-mobile-db-table-action="import"]')!);

  expect(toolHeader().getByText("public.orders")).toBeTruthy();
  expect(activeTab(store()).tool).toEqual({ kind: "import", table: { schema: "public", table: "orders" }, schema: null });
});

test("a table's action sheet offers the dump preset to that table, and never the restore", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "database.export.tableActions: orders" }));
  expect(document.querySelector('[data-mobile-db-table-action="restore"]')).toBeNull();
  fireEvent.click(document.querySelector('[data-mobile-db-table-action="dump"]')!);

  const dump = document.querySelector<HTMLElement>('[data-mobile-db-tool="dump"]')!;
  expect(dump.querySelector("[data-db-dump]")).toBeTruthy();
  expect(activeTab(store()).tool).toEqual({ kind: "dump", table: { schema: "public", table: "orders" }, schema: null });
});

test("Tools targets the database the Tables view browses, every tool listed", () => {
  useDatabaseStore.setState((s) => ({
    sessions: { ...s.sessions, [ID]: { ...s.sessions[ID], databases: { default: "crm", names: ["crm", "archive"], complete: true } } },
  }));
  show();
  fireEvent.click(screen.getByRole("button", { name: "database.workspace.toolbar.database" }));
  fireEvent.click(document.querySelector('[data-mobile-db-database="archive"]')!);
  fireEvent.click(screen.getByRole("button", { name: "database.tools.menu" }));
  const sheet = screen.getByRole("dialog", { name: "database.tools.menu" });
  expect([...sheet.querySelectorAll("[data-mobile-db-tool-choice]")].map((row) => row.getAttribute("data-mobile-db-tool-choice"))).toEqual(["import", "dump", "restore", "schema-diff", "data-diff", "copy-table", "new-table", "users", "er-diagram", "monitor"]);
  fireEvent.click(sheet.querySelector('[data-mobile-db-tool-choice="restore"]')!);
  expect(activeTab(store()).tool).toEqual({ kind: "restore", table: null, schema: null });
  expect(activeTab(store()).database).toBe("archive");
});

test("an active tool tab never gets the SQL editor or the Run button, and the tabs sheet reopens it", () => {
  act(() => useDatabaseStore.getState().openTool(ID, "import"));
  show();
  expect(toolScreen()).toBeTruthy();
  fireEvent.click(document.querySelector('[data-mobile-db-view="query"]')!);
  expect(screen.queryByTestId("sql-editor")).toBeNull();
  expect(document.querySelector("[data-mobile-db-run]")).toBeNull();

  fireEvent.click(toolScreen()!.querySelector("[data-mobile-back]")!);
  expect(screen.getByTestId("sql-editor")).toBeTruthy();
  const toolTab = store().tabs.find((tab) => tab.tool)!;
  fireEvent.click(screen.getByRole("button", { name: "database.tabs.label" }));
  fireEvent.click(document.querySelector(`[data-mobile-db-tab="${toolTab.id}"] button`)!);
  expect(toolScreen()).toBeTruthy();
  expect(screen.queryByTestId("sql-editor")).toBeNull();
});

test("a table the tool opens shows in Results", () => {
  useSessionStore.setState({ sessions: [{ id: ID, connectionId: "c1", connectionName: "crm", status: "disconnected", type: "database" }] });
  act(() => useDatabaseStore.getState().openTool(ID, "import"));
  show();
  act(() => { useDatabaseStore.getState().addTab(ID, { name: "orders", table: { schema: "public", table: "orders" } }); });
  expect(toolScreen()).toBeNull();
  expect(document.querySelector("[data-mobile-db-table-views]")).toBeTruthy();
});

test("tapping the greyed Relations pill of a database view shows why", () => {
  useSessionStore.setState({ sessions: [{ id: ID, connectionId: "c1", connectionName: "crm", status: "disconnected", type: "database" }] });
  act(() => useDatabaseStore.getState().openTool(ID, "import"));
  show();
  act(() => {
    useDatabaseStore.setState((s) => ({
      sessions: { ...s.sessions, [ID]: { ...s.sessions[ID], schemas: loadedSchemas([schemaNode({ tables: [tableNode("orders", { kind: "view" })] })]) } },
    }));
    useDatabaseStore.getState().addTab(ID, { name: "orders", table: { schema: "public", table: "orders" } });
  });
  const bar = within(document.querySelector<HTMLElement>("[data-mobile-db-table-views]")!);
  const pill = bar.getByRole("button", { name: "database.table.views.relations" });
  expect(pill.getAttribute("aria-disabled")).toBe("true");
  expect(pill.getAttribute("title")).toBe("database.table.relations.viewHasNone");
  const uninstall = installGreyedTapReasons(document);
  touchTap(pill);
  fireEvent.click(pill);
  uninstall();
  expect(toastMessages()).toEqual(["database.table.relations.viewHasNone"]);
  expect(activeTab(store()).view).toBe("data");
});

test("tapping Show in ER diagram on a table's Relations says it is for desktop and opens nothing", () => {
  useSessionStore.setState({ sessions: [{ id: ID, connectionId: "c1", connectionName: "crm", status: "disconnected", type: "database" }] });
  act(() => useDatabaseStore.getState().openTool(ID, "import"));
  show();
  act(() => {
    useDatabaseStore.getState().addTab(ID, { name: "orders", table: { schema: "public", table: "orders" } });
    useDatabaseStore.setState((s) => ({
      sessions: {
        ...s.sessions,
        [ID]: {
          ...s.sessions[ID],
          tabs: s.sessions[ID].tabs.map((t) => (t.id === s.sessions[ID].activeTabId
            ? { ...t, view: "relations" as const, details: { columns: [], indexes: [], constraints: [], comment: null, ddl: "" }, references: [] }
            : t)),
        },
      },
    }));
  });
  const bar = within(document.querySelector<HTMLElement>("[data-mobile-db-table-views]")!);
  expect(document.querySelector("[data-db-relations-summary]")?.textContent).toBe("database.table.relations.summary");
  const er = bar.getByRole("button", { name: "database.tools.er.show" });
  expect(er.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(er);
  expect(toastMessages()).toEqual(["database.tools.reason.desktopOnly"]);
  expect(activeTab(store()).tool).toBeNull();
});
