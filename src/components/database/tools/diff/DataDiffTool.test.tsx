// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
const db = vi.hoisted(() => ({
  dbDataDiff: vi.fn(),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({ schemas: [] })),
  dbDiffScriptPath: vi.fn(async (runId: string) => `/cache/voltius-diff/${runId}/data-diff.sql`),
  dbDiffScriptClear: vi.fn(async (_runId: string) => {}),
}));
vi.mock("@/services/database", () => db);
vi.mock("@/services/saveFile", () => ({ saveFileVia: vi.fn(), exportTextFile: vi.fn() }));

import type { Connection, TerminalSession } from "@/types";
import type { DbColumnNode, DbDataDiffSummary, DbTableNode } from "@/services/database";
import type { TableRef } from "@/lib/database/sql";
import { activeTab, useDatabaseStore, useDbSession } from "@/stores/databaseStore";
import { useDatabaseDataDiffStore } from "@/stores/databaseDataDiffStore";
import { useSessionStore } from "@/stores/sessionStore";
import { loaded, schemaNode, tableNode } from "@/lib/database/schemaTestFixtures";
import { DataDiffTool } from "./DataDiffTool";

const ID = "s1";
const column = (name: string, primary = false): DbColumnNode =>
  ({ name, type_name: "int4", nullable: !primary, primary_key: primary, generated: false, comparable: true });
const table = (name: string, key: string[]): DbTableNode => tableNode(name, { columns: [...key.map((k) => column(k, true)), column("total")] });
const state = (tables: DbTableNode[], audit: DbTableNode[] = []) =>
  loaded({ schemas: [schemaNode({ tables }), schemaNode({ name: "audit", tables: audit })] });
const session = (id: string, name: string): TerminalSession => ({ id, connectionId: `c-${id}`, connectionName: name, status: "connected", type: "database" });

const summary = (over: Partial<DbDataDiffSummary> = {}): DbDataDiffSummary => ({
  key: ["id"], columns: ["id", "total"], skippedColumns: ["photo"], generatedColumns: [], notUpdatableColumns: [], unmatchedColumns: [],
  compared: 4, inserts: 1, updates: 1, deletes: 0,
  sample: [
    { kind: "update", key: ["2"], columns: ["total"], source: ["20"], target: ["25"] },
    { kind: "insert", key: ["3"], columns: ["id", "total"], source: ["3", null], target: [] },
  ],
  sqlAvailable: true, reason: null, scriptBytes: 120, scriptTooLarge: false, cascades: [], deletesSkipped: false, elapsedMs: 8,
  ...over,
});

function Tool() {
  const s = useDbSession(ID);
  if (!s) return null;
  const connection = { id: "c-s1", name: "prod", host: "db", port: 5432, database: { engine: "postgres" } } as Connection;
  return <DataDiffTool sessionId={ID} session={s} tab={activeTab(s)} connection={connection} connected layout="desktop" />;
}

const row = (name: string) => document.querySelector<HTMLButtonElement>(`[data-data-diff-table="${name}"]`)!;
const compareButton = () => document.querySelector<HTMLButtonElement>("[data-diff-compare]")!;
const action = (name: string) => document.querySelector<HTMLButtonElement>(`[data-diff-action="${name}"]`)!;
const tabId = () => activeTab(useDatabaseStore.getState().sessions[ID]).id;
const open = (table: TableRef | null) => {
  useDatabaseStore.getState().openTool(ID, "data-diff", { table });
  render(<Tool />);
  act(() => useDatabaseDataDiffStore.getState().setOther(tabId(), { sessionId: ID, database: "archive" }));
};

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  db.dbDataDiff.mockReset();
  useDatabaseDataDiffStore.setState({ diffs: {} });
  useSessionStore.setState({ sessions: [session(ID, "prod")], activeSessionId: ID });
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(ID, "postgres");
  useDatabaseStore.setState((s) => ({
    sessions: {
      ...s.sessions,
      [ID]: {
        ...s.sessions[ID],
        databases: { default: "crm", names: ["crm", "archive"], complete: true },
        schemas: {
          "": state([table("orders", ["id"]), table("log", []), table("lines", ["order_id"]), table("only_here", ["id"])], [table("events", ["id"])]),
          archive: state([table("orders", ["id"]), table("log", ["id"]), table("lines", ["code"]), table("only_there", ["id"])], [table("events", ["id"])]),
        },
      },
    },
  }));
});

test("only tables both sides have with the same primary key can be picked; the others are greyed out with the reason", () => {
  open({ schema: "public", table: "orders" });
  expect(row("orders").getAttribute("aria-checked")).toBe("true");
  expect(row("orders").getAttribute("aria-disabled")).toBeNull();
  expect(["log", "lines", "only_here", "only_there"].map((name) => [row(name).getAttribute("aria-disabled"), row(name).title])).toEqual([
    ["true", "database.dataDiff.reason.noKey"],
    ["true", "database.dataDiff.reason.keyDiffers"],
    ["true", "database.dataDiff.reason.missing"],
    ["true", "database.dataDiff.reason.missing"],
  ]);
  fireEvent.click(row("log"));
  expect(activeTab(useDatabaseStore.getState().sessions[ID]).tool?.table).toEqual({ schema: "public", table: "orders" });
});

test("opened on the database, Compare waits for a table with the reason", () => {
  open(null);
  expect(compareButton().getAttribute("aria-disabled")).toBe("true");
  expect(compareButton().title).toBe("database.diff.blocked.noTable");
  fireEvent.click(row("orders"));
  expect(activeTab(useDatabaseStore.getState().sessions[ID]).tool?.table).toEqual({ schema: "public", table: "orders" });
  expect(compareButton().getAttribute("aria-disabled")).toBeNull();
});

test("Compare reads the table on both sides and writes the SQL for the same engine", async () => {
  db.dbDataDiff.mockResolvedValueOnce(summary());
  open({ schema: "public", table: "orders" });
  fireEvent.click(compareButton());
  await waitFor(() => expect(db.dbDataDiff).toHaveBeenCalled());
  expect(db.dbDataDiff.mock.calls[0][0]).toMatchObject({
    source: { sessionId: ID, database: null },
    target: { sessionId: ID, database: "archive" },
    request: {
      source: { schema: "public", table: "orders", qualify: true },
      target: { schema: "public", table: "orders", qualify: true },
      columns: null,
      skipDeletes: false,
    },
  });
  expect(db.dbDataDiff.mock.calls[0][0].path).toMatch(/data-diff\.sql$/);
});

test("Skip deletes goes with the comparison, and deletes that cascade are warned about until it is on", async () => {
  db.dbDataDiff.mockResolvedValueOnce(summary({ deletes: 2, cascades: ["public.order_lines"] }));
  open({ schema: "public", table: "orders" });
  fireEvent.click(compareButton());
  await waitFor(() => expect(document.querySelector("[data-data-diff-note='cascades']")).toBeTruthy());
  const skip = document.querySelector<HTMLButtonElement>("[data-data-diff-option='skip-deletes']")!;
  fireEvent.click(skip);
  expect(skip.getAttribute("aria-checked")).toBe("true");
  expect(document.querySelector("[data-data-diff-note='cascades']")).toBeNull();
  db.dbDataDiff.mockResolvedValueOnce(summary({ deletes: 2, cascades: ["public.order_lines"], deletesSkipped: true }));
  fireEvent.click(compareButton());
  await waitFor(() => expect(document.querySelector("[data-data-diff-note='deletesSkipped']")).toBeTruthy());
  expect(db.dbDataDiff.mock.calls[1][0].request).toMatchObject({ skipDeletes: true });
  expect(document.querySelector("[data-data-diff-note='cascades']")).toBeNull();
});

test("SQL past its size cap greys Open and Save with the reason; generated columns are named apart", async () => {
  db.dbDataDiff.mockResolvedValueOnce(summary({ scriptBytes: null, scriptTooLarge: true, generatedColumns: ["total_tax"] }));
  open({ schema: "public", table: "orders" });
  fireEvent.click(compareButton());
  await waitFor(() => expect(action("save")).toBeTruthy());
  for (const name of ["open", "save"]) expect(action(name).title).toBe("database.diff.blocked.scriptTooLarge");
  expect(document.querySelector("[data-data-diff-note='generated']")).toBeTruthy();
});

test("while the run waits for a busy side it says so", () => {
  open({ schema: "public", table: "orders" });
  act(() => useDatabaseDataDiffStore.setState((s) => ({
    diffs: { ...s.diffs, [tabId()]: { ...s.diffs[tabId()], phase: "running", runId: "r", progress: { side: "target", waiting: true } } },
  })));
  expect(document.body.textContent).toContain("database.diff.waiting");
});

test("the result shows the counts and each difference's values, the changed ones marked", async () => {
  db.dbDataDiff.mockResolvedValueOnce(summary());
  open({ schema: "public", table: "orders" });
  fireEvent.click(compareButton());
  await waitFor(() => expect(document.querySelector("[data-data-diff-sample]")).toBeTruthy());
  expect([...document.querySelectorAll("[data-data-diff-row]")].map((r) => r.getAttribute("data-data-diff-row"))).toEqual(["update", "insert"]);
  const update = document.querySelector("[data-data-diff-row='update']")!;
  expect(update.textContent).toContain("id = 2");
  expect([...update.querySelectorAll("code.font-mono")].map((c) => c.textContent)).toContain("25");
  expect(document.querySelector("[data-data-diff-row='insert']")?.textContent).toContain("database.dataDiff.noRow");
  expect(document.querySelector("[data-data-diff-note='skipped']")).toBeTruthy();
  expect(action("open").getAttribute("aria-disabled")).toBeNull();
});

test("SQL over 1 MB can be saved but not opened as a query, with the reason", async () => {
  db.dbDataDiff.mockResolvedValueOnce(summary({ scriptBytes: 3 * 1024 * 1024 }));
  open({ schema: "public", table: "orders" });
  fireEvent.click(compareButton());
  await waitFor(() => expect(action("open")).toBeTruthy());
  expect(action("open").getAttribute("aria-disabled")).toBe("true");
  expect(action("open").title).toBe("database.diff.blocked.tooLarge");
  expect(action("save").getAttribute("aria-disabled")).toBeNull();
});

test("opened from a table in another schema, the other side compares that schema too", async () => {
  db.dbDataDiff.mockResolvedValueOnce(summary());
  open({ schema: "audit", table: "events" });
  expect(row("events").getAttribute("aria-checked")).toBe("true");
  fireEvent.click(compareButton());
  await waitFor(() => expect(db.dbDataDiff).toHaveBeenCalled());
  expect(db.dbDataDiff.mock.calls[0][0].request).toMatchObject({
    source: { schema: "audit", table: "events" },
    target: { schema: "audit", table: "events" },
  });
});
