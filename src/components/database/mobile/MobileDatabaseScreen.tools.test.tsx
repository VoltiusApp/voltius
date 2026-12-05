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
  dbImportCancel: vi.fn(async () => {}),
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
}));

import type { Connection } from "@/types";
import { activeTab, useDatabaseStore } from "@/stores/databaseStore";
import { useSessionStore } from "@/stores/sessionStore";
import { MobileDatabaseScreen } from "./MobileDatabaseScreen";

const ID = "s1";
const host = (readOnly: boolean) =>
  ({ id: "c1", name: "crm", host: "db", port: 5432, connection_type: "database", database: { engine: "postgres", read_only: readOnly } }) as unknown as Connection;
const show = (readOnly = false) => render(<MobileDatabaseScreen sessionId={ID} connection={host(readOnly)} />);
const toolScreen = () => document.querySelector<HTMLElement>('[data-mobile-db-tool="import"]');
const toolHeader = () => within(toolScreen()!.querySelector("header")!);
const store = () => useDatabaseStore.getState().sessions[ID];

afterEach(cleanup);
beforeEach(() => {
  useSessionStore.setState({ sessions: [{ id: ID, connectionId: "c1", connectionName: "crm", status: "connected", type: "database" }], activeSessionId: ID });
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(ID, "postgres");
});

test("Tools opens Import CSV full screen, and back returns to Tables keeping the tool's tab", () => {
  show();
  fireEvent.click(screen.getByRole("button", { name: "database.tools.menu" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "database.tools.menu" })).getByText("database.tools.choice"));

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
  expect(activeTab(store()).tool).toEqual({ kind: "import", table: { schema: "public", table: "orders" } });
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
