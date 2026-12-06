// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
const db = vi.hoisted(() => ({
  dbImportInspect: vi.fn(),
  dbImportTable: vi.fn(),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({ schemas: [] })),
  dbWriteEffects: vi.fn(async (): Promise<DbWriteEffects> => ({ cascades: [], noRollback: null })),
}));
vi.mock("@/services/database", () => db);
const files = vi.hoisted(() => ({ pickImportFile: vi.fn() }));
vi.mock("@/services/importFile", () => files);

import type { Connection, DatabaseSettings } from "@/types";
import type { DbCsvPreview, DbImportSummary, DbWriteEffects } from "@/services/database";
import { activeTab, useDatabaseStore, useDbSession } from "@/stores/databaseStore";
import { useDatabaseImportStore } from "@/stores/databaseImportStore";
import { loadedSchemas, schemaNode, tableNode } from "@/lib/database/schemaTestFixtures";
import { ImportTool } from "./ImportTool";

const ID = "s1";
const ORDERS = { schema: "public", table: "orders" };
const schema = schemaNode({
  tables: [tableNode("orders", {
    columns: [
      { name: "id", type_name: "int4", nullable: false, primary_key: true, generated: false, comparable: true },
      { name: "note", type_name: "text", nullable: true, primary_key: false, generated: false, comparable: true },
    ],
  })],
});
const preview: DbCsvPreview = { columns: ["id", "note"], rows: [["abc", "x"], ["2", null]], delimiter: "comma", encoding: "UTF-8", size: 64 };

function Tool({ settings, connected = true }: { settings: Partial<DatabaseSettings>; connected?: boolean }) {
  const session = useDbSession(ID);
  if (!session) return null;
  const connection = { id: "c1", name: "crm", host: "db", port: 5432, database: { engine: "postgres", ...settings } } as Connection;
  return <ImportTool sessionId={ID} session={session} tab={activeTab(session)} connection={connection} connected={connected} layout="desktop" />;
}

const runButton = () => document.querySelector<HTMLButtonElement>("[data-import-run]")!;
const choose = async () => {
  fireEvent.click(screen.getByRole("button", { name: "database.tools.file.choose" }));
  await waitFor(() => expect(document.querySelector("[data-import-preview]")).toBeTruthy());
};
const targetOf = (column: string) => document.querySelector(`[data-import-column="${column}"] [data-form-select]`)?.textContent;

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  db.dbImportTable.mockReset();
  db.dbWriteEffects.mockResolvedValue({ cascades: [], noRollback: null });
  useDatabaseImportStore.setState({ imports: {} });
  useDatabaseStore.setState({ sessions: {} });
  const store = useDatabaseStore.getState();
  store.ensure(ID, "postgres");
  store.addTab(ID, { name: "Import", tool: { kind: "import", table: ORDERS, schema: null } });
  useDatabaseStore.setState((s) => ({ sessions: { ...s.sessions, [ID]: { ...s.sessions[ID], schemas: loadedSchemas([schema]) } } }));
  files.pickImportFile.mockResolvedValue({ path: "/tmp/orders.csv", name: "orders.csv", release: async () => {} });
  db.dbImportInspect.mockResolvedValue(preview);
});

test("without a file, Import is greyed out with the reason", () => {
  render(<Tool settings={{}} />);
  expect(runButton().getAttribute("aria-disabled")).toBe("true");
  expect(runButton().title).toBe("database.import.blocked.noFile");
  fireEvent.click(runButton());
  expect(db.dbImportTable).not.toHaveBeenCalled();
});

test("a picked file maps its columns and marks values that can't fit", async () => {
  render(<Tool settings={{}} />);
  await choose();
  expect(targetOf("id")).toBe("id");
  expect(targetOf("note")).toBe("note");
  const problems = [...document.querySelectorAll("[data-import-preview] [data-import-problem]")];
  expect(problems.map((p) => [p.textContent, p.getAttribute("title")])).toEqual([["abc", "database.filter.problem.wholeNumber"]]);
  expect(runButton().getAttribute("aria-disabled")).toBeNull();
});

test("on a production host, Import asks first and runs only once confirmed", async () => {
  db.dbImportTable.mockResolvedValue({ rows: 2, replaced: null, elapsedMs: 5 } satisfies DbImportSummary);
  render(<Tool settings={{ environment: "production" }} />);
  await choose();
  fireEvent.click(runButton());
  expect(screen.getByText("database.import.productionTitle")).toBeTruthy();
  expect(db.dbImportTable).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "database.import.button" }));
  await waitFor(() => expect(db.dbImportTable).toHaveBeenCalledTimes(1));
});

test("replacing rows always asks, and says every row is deleted first", async () => {
  render(<Tool settings={{}} />);
  await choose();
  fireEvent.click(screen.getByRole("checkbox", { name: /database.import.replace/ }));
  fireEvent.click(runButton());
  expect(screen.getByText("database.import.replaceTitle")).toBeTruthy();
  expect(screen.getByText("database.import.replaceMessage database.tools.writes.rollsBack")).toBeTruthy();
  expect(db.dbImportTable).not.toHaveBeenCalled();
});

test("replacing rows of a table whose deletes cascade, on an engine that never rolls back, says both, and a failure says what stays", async () => {
  db.dbWriteEffects.mockResolvedValue({ cascades: ["public.lines"], noRollback: "MyISAM" });
  db.dbImportTable.mockRejectedValueOnce(new Error("disk full"));
  render(<Tool settings={{}} />);
  await choose();
  expect(db.dbWriteEffects).toHaveBeenCalledWith(ID, null, { ...ORDERS, qualify: true });
  fireEvent.click(screen.getByRole("checkbox", { name: /database.import.replace/ }));
  fireEvent.click(runButton());
  expect(screen.getByText("database.import.replaceMessage database.tools.writes.cascades database.tools.writes.noRollback")).toBeTruthy();
  fireEvent.click(screen.getAllByRole("button", { name: "database.import.button" }).slice(-1)[0]);
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("database.tools.writes.noRollback"));
  expect(screen.getByRole("alert").textContent).not.toContain("database.import.unchanged");
});

test("a read-only connection greys Import out with the read-only reason", () => {
  render(<Tool settings={{ read_only: true }} />);
  expect(runButton().getAttribute("aria-disabled")).toBe("true");
  expect(runButton().title).toBe("database.import.blocked.readOnly");
});

test("a running import shows its progress, greys out its settings with the reason, and Cancel stops it by its id", async () => {
  db.dbImportTable.mockImplementationOnce(() => new Promise(() => {}));
  render(<Tool settings={{}} />);
  await choose();
  fireEvent.click(runButton());
  await waitFor(() => expect(screen.getByRole("progressbar")).toBeTruthy());
  const busy = "database.import.blocked.busy";
  expect(document.querySelector('[data-import-column="id"] [data-form-select]')?.getAttribute("title")).toBe(busy);
  expect(screen.getByRole("switch").parentElement?.getAttribute("title")).toBe(busy);
  fireEvent.click(screen.getByRole("button", { name: "common.action.cancel" }));
  const runId = useDatabaseImportStore.getState().imports[activeTab(useDatabaseStore.getState().sessions[ID]).id].runId;
  await waitFor(() => expect(db.dbToolCancel).toHaveBeenCalledWith(runId));
  expect(db.dbCancel).not.toHaveBeenCalled();
});

test("while a picked file is staged, the tool says it is reading it and greys Choose and Import out with the reason", async () => {
  files.pickImportFile.mockImplementationOnce((onStaging: () => void) => {
    onStaging();
    return new Promise(() => {});
  });
  render(<Tool settings={{}} />);
  fireEvent.click(screen.getByRole("button", { name: "database.tools.file.choose" }));
  await waitFor(() => expect(screen.getByText("database.tools.file.reading")).toBeTruthy());
  const reason = "database.import.blocked.inspecting";
  const choose = screen.getByRole("button", { name: "database.tools.file.choose" });
  expect(choose.getAttribute("aria-disabled")).toBe("true");
  expect(choose.title).toBe(reason);
  expect(runButton().title).toBe(reason);
});
