// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
const db = vi.hoisted(() => ({
  dbCopyPlan: vi.fn(),
  dbCopyTable: vi.fn(),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbSchema: vi.fn(async (): Promise<DbSchemaTree> => ({ schemas: [] })),
  dbDatabases: vi.fn(async () => ({ default: "crm", names: ["crm"], complete: true })),
  dbTableRows: vi.fn(async () => ({ columns: [], rows: [], more: false, after: null })),
  dbTableCount: vi.fn(async () => 2),
  dbDescribeTable: vi.fn(async () => { throw new Error("not described here"); }),
}));
vi.mock("@/services/database", () => db);
const tabs = vi.hoisted(() => ({ revealSession: vi.fn() }));
vi.mock("@/services/tabActivation", () => tabs);

import type { Connection, TerminalSession } from "@/types";
import type { DbCopyPlan, DbSchemaTree, DbTableNode } from "@/services/database";
import { activeTab, useDatabaseStore, useDbSession } from "@/stores/databaseStore";
import { useDatabaseCopyStore, type CopyProgress } from "@/stores/databaseCopyStore";
import { useConnectionStore } from "@/stores/connectionStore";
import { useSessionStore } from "@/stores/sessionStore";
import { BackendError } from "@/services/backendErrors";
import { loaded, schemaNode, tableNode } from "@/lib/database/schemaTestFixtures";
import { CopyTool } from "./CopyTool";

const ID = "s1";
const OTHER = "s2";
const orders: DbTableNode = tableNode("orders", {
  columns: [
    { name: "id", type_name: "int4", nullable: false, primary_key: true, generated: false, comparable: true },
    { name: "total", type_name: "money", nullable: true, primary_key: false, generated: false, comparable: true },
  ],
});
const tree: DbSchemaTree = { schemas: [schemaNode({ tables: [orders] })] };
const session = (id: string, name: string): TerminalSession => ({ id, connectionId: `c-${id}`, connectionName: name, status: "connected", type: "database" });
const host = (id: string, name: string, { readOnly = false, environment }: { readOnly?: boolean; environment?: string } = {}) =>
  ({ id, name, host: "db", port: 5432, connection_type: "database", database: { engine: "postgres", read_only: readOnly, environment } }) as unknown as Connection;

const plan = (over: Partial<DbCopyPlan> = {}): DbCopyPlan => ({
  mode: "create",
  targetExists: false,
  create: "CREATE TABLE \"public\".\"orders\" (\"id\" int4 NOT NULL, \"total\" numeric(19,2), PRIMARY KEY (\"id\"));",
  columns: [
    { source: "id", sourceType: "int4", target: "id", targetType: "int4", notes: [] },
    { source: "total", sourceType: "money", target: "total", targetType: "numeric(19,2)", notes: [{ kind: "losesPrecision" }] },
  ],
  skipped: [],
  notes: [{ kind: "foreignKeyNotCopied", columns: ["customer_id"], references: "customers" }],
  refused: null,
  ...over,
});

let own = host("c-s1", "prod");
function Tool() {
  const s = useDbSession(ID);
  if (!s) return null;
  return <CopyTool sessionId={ID} session={s} tab={activeTab(s)} connection={own} connected layout="desktop" />;
}

const PLAN_DELAY_MS = 300;
const tabId = () => activeTab(useDatabaseStore.getState().sessions[ID]).id;
const runButton = () => document.querySelector<HTMLButtonElement>("[data-copy-run]")!;
const mode = (name: string) => document.querySelector<HTMLButtonElement>(`[data-copy-mode="${name}"]`)!;
const target = (sessionId: string) => act(() => useDatabaseCopyStore.getState().setOther(tabId(), { sessionId, database: null }));
/** Runs the timers due within `ms`, and the promises they settle. */
const flush = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const open = async (result: DbCopyPlan, to = OTHER) => {
  db.dbCopyPlan.mockResolvedValue(result);
  render(<Tool />);
  target(to);
  await flush(PLAN_DELAY_MS);
  expect(db.dbCopyPlan).toHaveBeenCalledTimes(1);
  expect(document.querySelector("[data-copy-plan]")).toBeTruthy();
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  db.dbCopyPlan.mockReset();
  db.dbCopyTable.mockReset();
  db.dbSchema.mockImplementation(async () => tree);
  own = host("c-s1", "prod");
  useDatabaseCopyStore.setState({ copies: {} });
  useConnectionStore.setState({ connections: [own, host("c-s2", "staging")], teamConnections: {} });
  useSessionStore.setState({ sessions: [session(ID, "prod"), session(OTHER, "staging")], activeSessionId: ID });
  useDatabaseStore.setState({ sessions: {} });
  for (const id of [ID, OTHER]) useDatabaseStore.getState().ensure(id, "postgres");
  useDatabaseStore.setState((s) => ({
    sessions: {
      ...s.sessions,
      [ID]: { ...s.sessions[ID], databases: { default: "crm", names: ["crm"], complete: true }, schemas: { "": loaded(tree) } },
      [OTHER]: { ...s.sessions[OTHER], databases: { default: "crm", names: ["crm"], complete: true }, schemas: { "": loaded(tree) } },
    },
  }));
  useDatabaseStore.getState().openTool(ID, "copy-table", { table: { schema: "public", table: "orders" } });
});

test("the plan is asked for the tab's table into the target, and lists each column's mapping, the notes and the CREATE script", async () => {
  await open(plan());
  expect(db.dbCopyPlan).toHaveBeenCalledWith(
    { sessionId: ID, database: null },
    { sessionId: OTHER, database: null },
    { source: { schema: "public", table: "orders", qualify: true }, target: { schema: "public", table: "orders", qualify: true }, mode: null },
    expect.any(Function),
  );
  expect([...document.querySelectorAll("[data-copy-column]")].map((row) => row.getAttribute("data-copy-column"))).toEqual(["id", "total"]);
  expect(document.querySelector("[data-copy-column='total'] [data-copy-column-note='losesPrecision']")?.textContent).toBe("database.copy.note.losesPrecision");
  expect(document.querySelector("[data-copy-note='foreignKeyNotCopied']")).toBeTruthy();
  expect(document.querySelector("[data-copy-create]")?.textContent).toContain("CREATE TABLE");
  expect(mode("create").getAttribute("aria-checked")).toBe("true");
  expect(mode("append").getAttribute("aria-disabled")).toBe("true");
  expect(mode("append").title).toBe("database.copy.refused.tableMissing");
  expect(runButton().getAttribute("aria-disabled")).toBeNull();
});

test("the sides speak of copying, not comparing", () => {
  render(<Tool />);
  expect(screen.getByRole("button", { name: "database.copy.copyTo" })).toBeTruthy();
  expect(runButton().title).toBe("database.copy.blocked.noOther");
  target(OTHER);
  act(() => useDatabaseCopyStore.setState((s) => ({ copies: { ...s.copies, [tabId()]: { ...s.copies[tabId()], phase: "running", runId: "r" } } })));
  expect(document.querySelector<HTMLInputElement>("[data-copy-target-name]")!.title).toBe("database.copy.blocked.running");
});

test("a new target name plans again only after a pause, trimmed", async () => {
  await open(plan());
  fireEvent.change(document.querySelector("[data-copy-target-name]")!, { target: { value: "  orders_copy " } });
  await flush(PLAN_DELAY_MS - 1);
  expect(db.dbCopyPlan).toHaveBeenCalledTimes(1);
  await flush(1);
  expect(db.dbCopyPlan).toHaveBeenCalledTimes(2);
  expect(db.dbCopyPlan.mock.calls[1][2].target).toEqual({ schema: "public", table: "orders_copy", qualify: true });
});

test("a plan's refusal greys Run with its reason, as copying a table onto itself", async () => {
  await open(plan({ refused: { kind: "sameTable" } }), ID);
  expect(db.dbCopyPlan.mock.calls[0][1]).toEqual({ sessionId: ID, database: null });
  expect(document.querySelector("[data-copy-refused='sameTable']")).toBeTruthy();
  expect(runButton().getAttribute("aria-disabled")).toBe("true");
  expect(runButton().title).toBe("database.copy.refused.sameTable");
  fireEvent.click(runButton());
  expect(db.dbCopyTable).not.toHaveBeenCalled();
});

test("a plan that fails shows its error in place, greys Run, and can be asked again", async () => {
  db.dbCopyPlan.mockRejectedValueOnce(new Error("permission denied for table orders"));
  db.dbCopyPlan.mockResolvedValue(plan());
  render(<Tool />);
  target(OTHER);
  await flush(PLAN_DELAY_MS);
  expect(document.querySelector("[data-copy-plan-error] [role='alert']")?.textContent).toBe("permission denied for table orders");
  expect(runButton().title).toBe("database.copy.blocked.planFailed");
  fireEvent.click(document.querySelector("[data-copy-plan-again]")!);
  await flush(PLAN_DELAY_MS);
  expect(db.dbCopyPlan).toHaveBeenCalledTimes(2);
  expect(document.querySelector("[data-copy-plan-error]")).toBeNull();
  expect(runButton().getAttribute("aria-disabled")).toBeNull();
});

test("a read-only target greys Run with the reason, while a read-only source still copies", async () => {
  own = host("c-s1", "prod", { readOnly: true });
  useConnectionStore.setState({ connections: [own, host("c-s2", "staging", { readOnly: true })], teamConnections: {} });
  await open(plan());
  expect(runButton().getAttribute("aria-disabled")).toBe("true");
  expect(runButton().title).toBe("database.copy.blocked.readOnly");

  cleanup();
  useConnectionStore.setState({ connections: [own, host("c-s2", "staging")], teamConnections: {} });
  render(<Tool />);
  expect(runButton().getAttribute("aria-disabled")).toBeNull();
});

test("Run sends the mode the preview planned, not the default", async () => {
  db.dbCopyTable.mockResolvedValue({ rows: 2, mode: "append", replaced: null, elapsedMs: 4 });
  await open(plan({ mode: "append", targetExists: true, create: null }));
  expect(mode("append").getAttribute("aria-checked")).toBe("true");
  expect(mode("create").title).toBe("database.copy.refused.tableExists");
  fireEvent.click(runButton());
  await flush();
  expect(db.dbCopyTable.mock.calls[0][0]).toMatchObject({
    source: { sessionId: ID, database: null },
    target: { sessionId: OTHER, database: null },
    request: { target: { schema: "public", table: "orders" }, mode: "append" },
  });
  expect(document.body.textContent).toContain("database.copy.done");
});

test("Replace always asks first, naming the row deletion, then runs as Replace", async () => {
  db.dbCopyTable.mockResolvedValue({ rows: 2, mode: "replace", replaced: 5, elapsedMs: 4 });
  await open(plan({ mode: "append", targetExists: true, create: null }));
  db.dbCopyPlan.mockResolvedValue(plan({ mode: "replace", targetExists: true, create: null }));
  fireEvent.click(mode("replace"));
  await flush(PLAN_DELAY_MS);
  expect(db.dbCopyPlan.mock.calls[1][2].mode).toBe("replace");
  expect(document.querySelector("[data-copy-plan='replace']")).toBeTruthy();
  fireEvent.click(runButton());
  expect(screen.getByText("database.copy.replaceTitle")).toBeTruthy();
  expect(screen.getByText("database.copy.replaceMessage database.tools.writes.rollsBack")).toBeTruthy();
  expect(db.dbCopyTable).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByRole("button", { name: "database.copy.run.replace" }).slice(-1)[0]);
  await flush();
  expect(db.dbCopyTable.mock.calls[0][0].request.mode).toBe("replace");
  expect(document.body.textContent).toContain("database.copy.doneReplaced");
});

test("a Replace whose deletes cascade into other tables, on a target that never rolls back, warns in the plan and the confirmation", async () => {
  const reaches = plan({
    mode: "replace",
    targetExists: true,
    create: null,
    notes: [{ kind: "deleteCascades", tables: ["public.lines"] }, { kind: "notTransactional", engine: "MyISAM" }],
  });
  await open(reaches);
  expect(document.querySelector("[data-copy-note='deleteCascades']")?.textContent).toBe("database.copy.note.deleteCascades");
  expect(document.querySelector("[data-copy-note='notTransactional']")?.textContent).toBe("database.copy.note.notTransactional");
  fireEvent.click(runButton());
  expect(screen.getByText("database.copy.replaceMessage database.tools.writes.cascades database.tools.writes.noRollback")).toBeTruthy();

  db.dbCopyTable.mockRejectedValueOnce(new Error("disk full"));
  fireEvent.click(screen.getAllByRole("button", { name: "database.copy.run.replace" }).slice(-1)[0]);
  await flush();
  expect(screen.getByRole("alert").textContent).toContain("database.tools.writes.noRollback");
  expect(screen.getByRole("alert").textContent).not.toContain("database.copy.unchanged");
});

test("a Replace the engine didn't count still says it replaced the rows", async () => {
  db.dbCopyTable.mockResolvedValue({ rows: 2, mode: "replace", replaced: null, elapsedMs: 4 });
  await open(plan({ mode: "replace", targetExists: true, create: null }));
  fireEvent.click(runButton());
  fireEvent.click(screen.getAllByRole("button", { name: "database.copy.run.replace" }).slice(-1)[0]);
  await flush();
  expect(document.body.textContent).toContain("database.copy.doneReplacedAll");
});

test("a target that changed since the plan is refused with the plan's own reason", async () => {
  db.dbCopyTable.mockRejectedValueOnce(new BackendError("db-copy-refused", "This copy can't run: the target table already exists", {
    refusal: JSON.stringify({ kind: "tableExists" }), side: "target",
  }));
  await open(plan());
  fireEvent.click(runButton());
  await flush();
  expect(screen.getByRole("alert").textContent).toContain("database.copy.refused.tableExists");
  expect(screen.getByRole("alert").textContent).toContain("database.copy.unchanged");
});

test("while a side is busy, the plan says it waits for it", async () => {
  db.dbCopyPlan.mockImplementation((_source: unknown, _target: unknown, _request: unknown, onProgress: (p: unknown) => void) => {
    onProgress({ side: "target", waiting: true });
    return new Promise(() => {});
  });
  render(<Tool />);
  target(OTHER);
  await flush(PLAN_DELAY_MS);
  expect(document.body.textContent).toContain("database.diff.waiting");
  expect(document.body.textContent).not.toContain("database.copy.planning");
});

test("a production target asks before writing", async () => {
  useConnectionStore.setState({ connections: [own, host("c-s2", "staging", { environment: "production" })], teamConnections: {} });
  await open(plan());
  fireEvent.click(runButton());
  expect(screen.getByText("database.copy.productionTitle")).toBeTruthy();
  expect(db.dbCopyTable).not.toHaveBeenCalled();
});

test("progress reads the source, then writes the target against what was read", () => {
  render(<Tool />);
  target(OTHER);
  const running = (progress: CopyProgress) => act(() => useDatabaseCopyStore.setState((s) => ({
    copies: { ...s.copies, [tabId()]: { ...s.copies[tabId()], phase: "running", runId: "r", progress } },
  })));
  running({ side: "source", waiting: false, phase: "read", rows: 40, bytes: 2048 });
  expect(screen.getByRole("status").textContent).toContain("database.copy.reading");
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBeNull();
  running({ side: "target", waiting: false, phase: "write", rows: 10, bytes: 512, read: { rows: 40, bytes: 2048 } });
  expect(screen.getByRole("status").textContent).toContain("database.copy.writing");
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
  running({ side: "target", waiting: true });
  expect(screen.getByRole("status").textContent).toContain("database.diff.waiting");
});

test("Open target table opens a table tab on the target's session and shows that session", async () => {
  db.dbCopyTable.mockResolvedValue({ rows: 2, mode: "create", replaced: null, elapsedMs: 4 });
  await open(plan());
  fireEvent.click(runButton());
  await flush();
  expect(document.body.textContent).toContain("database.copy.doneCreated");
  fireEvent.click(document.querySelector("[data-copy-open]")!);
  await flush();
  expect(tabs.revealSession).toHaveBeenCalledWith(OTHER);
  expect(activeTab(useDatabaseStore.getState().sessions[OTHER]).table).toEqual({ schema: "public", table: "orders" });
});

test("a failed copy says nothing was written and offers Try again; a kept table says so instead", async () => {
  db.dbCopyTable.mockRejectedValueOnce(new Error("disk full"));
  await open(plan());
  fireEvent.click(runButton());
  await flush();
  expect(screen.getByRole("alert").textContent).toContain("disk full");
  expect(screen.getByRole("alert").textContent).toContain("database.copy.unchanged");
  expect(runButton().textContent).toContain("database.tools.tryAgain");

  await flush(PLAN_DELAY_MS);
  expect(runButton().getAttribute("aria-disabled")).toBeNull();
  db.dbCopyTable.mockRejectedValueOnce(new BackendError("db-copy-table-kept", "kept", { table: "orders", details: "duplicate key" }));
  fireEvent.click(runButton());
  await flush();
  expect(db.dbCopyTable).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("alert").textContent).toContain("errors.db-copy-table-kept");
  expect(screen.getByRole("alert").textContent).not.toContain("database.copy.unchanged");
});
