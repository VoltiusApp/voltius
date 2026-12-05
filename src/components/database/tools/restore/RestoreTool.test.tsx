// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, v?: { database?: string }) => (v?.database ? `${k} ${v.database}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
const db = vi.hoisted(() => ({
  dbRestoreInspect: vi.fn(),
  dbRestore: vi.fn(),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({ schemas: [] })),
}));
vi.mock("@/services/database", () => db);
const files = vi.hoisted(() => ({ pickLocalFile: vi.fn() }));
vi.mock("@/services/importFile", () => files);

import type { Connection, DatabaseEngine, DatabaseSettings } from "@/types";
import type { DbDatabases, DbRestorePreview, DbRestoreSummary } from "@/services/database";
import { BackendError } from "@/services/backendErrors";
import { activeTab, useDatabaseStore, useDbSession } from "@/stores/databaseStore";
import { useDatabaseRestoreStore } from "@/stores/databaseRestoreStore";
import { RestoreTool } from "./RestoreTool";

const ID = "s1";
const preview: DbRestorePreview = {
  statements: 42,
  first: ["CREATE TABLE orders (id int);", "INSERT INTO orders VALUES (1);"],
  managesTransactions: null,
  usesDatabase: null,
  drops: 0,
  dumpEngine: null,
  dumpDatabase: null,
  encoding: "UTF-8",
  size: 2048,
};

function Tool({ engine, settings }: { engine: DatabaseEngine; settings: Partial<DatabaseSettings> }) {
  const session = useDbSession(ID);
  if (!session) return null;
  const connection = { id: "c1", name: "crm", host: "db", port: 5432, database: { engine, ...settings } } as Connection;
  return <RestoreTool sessionId={ID} session={session} tab={activeTab(session)} connection={connection} connected layout="desktop" />;
}

const show = (settings: Partial<DatabaseSettings> = {}, engine: DatabaseEngine = "postgres", databases: DbDatabases | null = null) => {
  useDatabaseStore.getState().ensure(ID, engine);
  useDatabaseStore.setState((s) => ({ sessions: { ...s.sessions, [ID]: { ...s.sessions[ID], databases } } }));
  useDatabaseStore.getState().openTool(ID, "restore");
  render(<Tool engine={engine} settings={settings} />);
};
const runButton = () => document.querySelector<HTMLButtonElement>("[data-restore-run]")!;
const transaction = () => document.querySelector<HTMLButtonElement>('[data-restore-option="transaction"]')!;
const choose = async () => {
  fireEvent.click(screen.getByRole("button", { name: "database.tools.file.choose" }));
  await waitFor(() => expect(document.querySelector("[data-restore-preview]")).toBeTruthy());
};

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  db.dbRestore.mockReset();
  useDatabaseRestoreStore.setState({ restores: {} });
  useDatabaseStore.setState({ sessions: {} });
  files.pickLocalFile.mockResolvedValue({ path: "/tmp/crm.sql", name: "crm.sql", release: async () => {} });
  db.dbRestoreInspect.mockResolvedValue(preview);
});

test("on a read-only host Run is greyed out with the read-only reason", async () => {
  show({ read_only: true });
  await choose();
  expect(runButton().getAttribute("aria-disabled")).toBe("true");
  expect(runButton().title).toBe("database.restore.blocked.readOnly");
  fireEvent.click(runButton());
  expect(db.dbRestore).not.toHaveBeenCalled();
});

test("a chosen file previews its statement count and first statements", async () => {
  show();
  await choose();
  const list = document.querySelector<HTMLElement>("[data-restore-preview]")!;
  expect(within(list).getByText("CREATE TABLE orders (id int);")).toBeTruthy();
  expect(within(list).getByText("database.restore.more")).toBeTruthy();
  expect(runButton().getAttribute("aria-disabled")).toBeNull();
});

test("a file without statements greys Run out with the reason", async () => {
  db.dbRestoreInspect.mockResolvedValueOnce({ ...preview, statements: 0, first: [] });
  show();
  fireEvent.click(screen.getByRole("button", { name: "database.tools.file.choose" }));
  await waitFor(() => expect(runButton().title).toBe("database.restore.blocked.empty"));
});

test("a script that manages its own transactions greys the one-transaction option out, off, with the reason", async () => {
  db.dbRestoreInspect.mockResolvedValueOnce({ ...preview, managesTransactions: 7 });
  show();
  await choose();
  expect(transaction().getAttribute("aria-checked")).toBe("false");
  expect(transaction().getAttribute("aria-disabled")).toBe("true");
  expect(transaction().title).toBe("database.restore.managesTransactions");
});

test("on MySQL the transaction option notes that structure changes commit, only while it is on", () => {
  show({}, "mysql");
  expect(document.querySelector('[data-restore-note="implicit-commit"]')).toBeTruthy();
  fireEvent.click(transaction());
  expect(document.querySelector('[data-restore-note="implicit-commit"]')).toBeNull();
});

test("on PostgreSQL continuing past errors inside the transaction notes the savepoints", () => {
  show();
  expect(document.querySelector('[data-restore-note="implicit-commit"]')).toBeNull();
  expect(document.querySelector('[data-restore-note="savepoint"]')).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "database.restore.onError" }));
  fireEvent.click(screen.getAllByText("database.restore.continue").slice(-1)[0].closest("button")!);
  expect(document.querySelector('[data-restore-note="savepoint"]')).toBeTruthy();
});

test("without a transaction Run always asks first, and runs once confirmed", async () => {
  db.dbRestore.mockResolvedValue({ done: 42, failed: 0, errors: [], elapsedMs: 5 } satisfies DbRestoreSummary);
  show();
  await choose();
  fireEvent.click(transaction());
  fireEvent.click(runButton());
  expect(screen.getByText("database.restore.noTransactionTitle")).toBeTruthy();
  expect(db.dbRestore).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "database.restore.button" }));
  await waitFor(() => expect(db.dbRestore).toHaveBeenCalledTimes(1));
  expect(db.dbRestore.mock.calls[0][0]).toMatchObject({ options: { transaction: false, stopOnError: true } });
});

test("on a production host Run asks first", async () => {
  show({ environment: "production" });
  await choose();
  fireEvent.click(runButton());
  expect(screen.getByText("database.restore.productionTitle")).toBeTruthy();
  expect(db.dbRestore).not.toHaveBeenCalled();
});

test("a restore that kept going lists each failed statement with its number, first line and message", async () => {
  db.dbRestore.mockResolvedValue({
    done: 40,
    failed: 2,
    errors: [
      { statement: 3, firstLine: "INSERT INTO orders VALUES (1);", message: "duplicate key value violates unique constraint" },
      { statement: 9, firstLine: "ALTER TABLE orders ADD CONSTRAINT fk", message: "relation \"customers\" does not exist" },
    ],
    elapsedMs: 12,
  } satisfies DbRestoreSummary);
  show();
  await choose();
  fireEvent.click(runButton());
  await waitFor(() => expect(document.querySelector("[data-restore-errors]")).toBeTruthy());
  const errors = document.querySelector<HTMLElement>("[data-restore-errors]")!;
  expect(within(errors).getByText("3")).toBeTruthy();
  expect(within(errors).getByText("ALTER TABLE orders ADD CONSTRAINT fk")).toBeTruthy();
  expect(within(errors).getByText("duplicate key value violates unique constraint")).toBeTruthy();
  expect(screen.getByText("database.restore.doneErrors")).toBeTruthy();
});

test("a cancelled restore says so and what stayed applied", async () => {
  db.dbRestore.mockRejectedValueOnce(new BackendError("db-cancelled", "Restore cancelled; the transaction was rolled back"));
  show();
  await choose();
  fireEvent.click(runButton());
  const alert = await screen.findByRole("alert");
  expect(within(alert).getByText("database.restore.cancelled")).toBeTruthy();
  expect(within(alert).getByText("database.restore.rolledBack")).toBeTruthy();
});

test("a restore cancelled outside a transaction names the statement it stopped before", async () => {
  db.dbRestore.mockRejectedValueOnce(
    new BackendError("db-cancelled", "Restore cancelled before statement 12; the ones before it were kept", { statement: "12" }),
  );
  show();
  await choose();
  fireEvent.click(transaction());
  fireEvent.click(runButton());
  fireEvent.click(screen.getByRole("button", { name: "database.restore.button" }));
  const alert = await screen.findByRole("alert");
  expect(within(alert).getByText("database.restore.cancelledBefore")).toBeTruthy();
  expect(within(alert).getByText("database.restore.kept")).toBeTruthy();
});

const CRM: DbDatabases = { default: "crm", names: ["crm"], complete: true };

test("the target names the database and host, and Run names the database", async () => {
  show({}, "postgres", CRM);
  expect(document.querySelector("[data-restore-target]")?.textContent).toBe("database.restore.into crm");
  await choose();
  expect(runButton().textContent).toContain("database.restore.run crm");
  expect(document.querySelector("[data-restore-warning]")).toBeNull();
});

test("a dump from another engine or database, or one that switches database, is warned about", async () => {
  db.dbRestoreInspect.mockResolvedValueOnce({ ...preview, dumpEngine: "mysql", dumpDatabase: "shop", usesDatabase: 3 });
  show({}, "postgres", CRM);
  await choose();
  const warnings = [...document.querySelectorAll("[data-restore-warning]")].map((w) => w.getAttribute("data-restore-warning"));
  expect(warnings).toEqual(["otherEngine", "otherDatabase", "usesDatabase"]);
});

test("a script that drops objects says how many and always asks first, even in a transaction", async () => {
  db.dbRestoreInspect.mockResolvedValueOnce({ ...preview, drops: 2 });
  db.dbRestore.mockResolvedValue({ done: 42, failed: 0, errors: [], elapsedMs: 5 } satisfies DbRestoreSummary);
  show();
  await choose();
  expect(document.querySelector("[data-restore-drops]")?.textContent).toContain("database.restore.drops");
  fireEvent.click(runButton());
  expect(screen.getByText("database.restore.dropsTitle")).toBeTruthy();
  expect(db.dbRestore).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "database.restore.button" }));
  await waitFor(() => expect(db.dbRestore).toHaveBeenCalledTimes(1));
  expect(db.dbRestore.mock.calls[0][0]).toMatchObject({ options: { transaction: true } });
});

test("on a server-level MySQL tab with no database, Run is greyed out with the reason", async () => {
  show({}, "mysql", { default: null, names: ["crm"], complete: true });
  await choose();
  expect(runButton().title).toBe("database.restore.blocked.noDatabase");
  fireEvent.click(runButton());
  expect(db.dbRestore).not.toHaveBeenCalled();
});

test("a failed restore inside a PostgreSQL transaction says it was rolled back", async () => {
  db.dbRestore.mockRejectedValueOnce(new Error("Statement 2 failed: syntax error"));
  show();
  await choose();
  fireEvent.click(runButton());
  const alert = await screen.findByRole("alert");
  expect(within(alert).getByText("Statement 2 failed: syntax error")).toBeTruthy();
  expect(within(alert).getByText("database.restore.rolledBack")).toBeTruthy();
});

test("a running restore shows its progress and Cancel stops it by its run id", async () => {
  db.dbRestore.mockImplementationOnce(() => new Promise(() => {}));
  show();
  await choose();
  fireEvent.click(runButton());
  await waitFor(() => expect(screen.getByRole("progressbar")).toBeTruthy());
  expect(screen.getByRole("button", { name: "database.tools.file.chooseAnother" }).title).toBe("database.restore.blocked.running");
  fireEvent.click(screen.getByRole("button", { name: "common.action.cancel" }));
  const runId = useDatabaseRestoreStore.getState().restores[activeTab(useDatabaseStore.getState().sessions[ID]).id].runId;
  await waitFor(() => expect(db.dbToolCancel).toHaveBeenCalledWith(runId));
});
