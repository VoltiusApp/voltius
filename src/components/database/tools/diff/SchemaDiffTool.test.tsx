// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
const db = vi.hoisted(() => ({
  dbSchemaDiff: vi.fn(),
  dbSchemaDiffScript: vi.fn(async () => "-- sql"),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbSchema: vi.fn(async (): Promise<DbSchemaTree> => ({ schemas: [] })),
  dbDatabases: vi.fn(async () => ({ default: "crm", names: ["crm"], complete: true })),
}));
vi.mock("@/services/database", () => db);
const files = vi.hoisted(() => ({ saveFileVia: vi.fn(), exportTextFile: vi.fn(async (_name: string, _content: string) => true) }));
vi.mock("@/services/saveFile", () => files);

import type { Connection, TerminalSession } from "@/types";
import type { DbDiffEntry, DbSchemaDiff, DbSchemaTree } from "@/services/database";
import { activeTab, useDatabaseStore, useDbSession } from "@/stores/databaseStore";
import { useDatabaseSchemaDiffStore } from "@/stores/databaseSchemaDiffStore";
import { useSessionStore } from "@/stores/sessionStore";
import { loaded, loadedSchemas, schemaNode } from "@/lib/database/schemaTestFixtures";
import { SchemaDiffTool } from "./SchemaDiffTool";

const ID = "s1";
const OTHER = "s2";
const tree: DbSchemaTree = { schemas: [schemaNode(), schemaNode({ name: "audit" })] };
const session = (id: string, name: string): TerminalSession => ({ id, connectionId: `c-${id}`, connectionName: name, status: "connected", type: "database" });

function Tool() {
  const s = useDbSession(ID);
  if (!s) return null;
  const connection = { id: "c-s1", name: "prod", host: "db", port: 5432, database: { engine: "postgres" } } as Connection;
  return <SchemaDiffTool sessionId={ID} session={s} tab={activeTab(s)} connection={connection} connected layout="desktop" />;
}

const entry = (kind: DbDiffEntry["kind"], table: string): DbDiffEntry => ({
  kind,
  object: { schema: "public", table, qualify: true },
  view: false,
  changes: kind === "alter" ? [{ kind: "columnAdded", column: "note", typeName: "text" }] : [],
  notes: [],
  statements: [{ phase: "columns", rank: 0, sql: `-- ${table}`, shared: false }],
});
const diff = (over: Partial<DbSchemaDiff> = {}): DbSchemaDiff => ({
  sourceEngine: "postgres", targetEngine: "postgres", sqlAvailable: true, reason: null,
  entries: [entry("create", "invoices"), entry("alter", "orders"), entry("drop", "legacy")],
  ...over,
});

const compareButton = () => document.querySelector<HTMLButtonElement>("[data-diff-compare]")!;
const action = (name: string) => document.querySelector<HTMLButtonElement>(`[data-diff-action="${name}"]`)!;
const tick = (key: string) => document.querySelector<HTMLButtonElement>(`[data-diff-tick="${key}"]`)!;
const chooseOther = (label: string) => {
  fireEvent.click(screen.getByRole("button", { name: "database.diff.compareWith" }));
  fireEvent.click(screen.getByRole("button", { name: new RegExp(label) }));
};
const comparedWith = async (result: DbSchemaDiff) => {
  db.dbSchemaDiff.mockResolvedValueOnce(result);
  render(<Tool />);
  chooseOther("archive");
  fireEvent.click(compareButton());
  await waitFor(() => expect(action("save")).toBeTruthy());
};

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  db.dbSchemaDiff.mockReset();
  db.dbSchema.mockImplementation(async () => tree);
  useDatabaseSchemaDiffStore.setState({ diffs: {} });
  useSessionStore.setState({ sessions: [session(ID, "prod"), session(OTHER, "staging"), { ...session("s3", "web"), type: "ssh" }], activeSessionId: ID });
  useDatabaseStore.setState({ sessions: {} });
  for (const id of [ID, OTHER]) useDatabaseStore.getState().ensure(id, "postgres");
  useDatabaseStore.setState((s) => ({
    sessions: {
      ...s.sessions,
      [ID]: { ...s.sessions[ID], databases: { default: "crm", names: ["crm", "archive"], complete: true }, schemas: { "": loaded(tree) } },
      [OTHER]: { ...s.sessions[OTHER], databases: { default: "crm", names: ["crm"], complete: true } },
    },
  }));
  useDatabaseStore.getState().openTool(ID, "schema-diff");
});

test("Compare with lists every database of the connected sessions with their host, the tab's own for another of its schemas", () => {
  render(<Tool />);
  expect(compareButton().getAttribute("aria-disabled")).toBe("true");
  expect(compareButton().title).toBe("database.diff.blocked.noOther");
  fireEvent.click(screen.getByRole("button", { name: "database.diff.compareWith" }));
  const choices = screen.getAllByRole("button").filter((b) => /PostgreSQL/.test(b.textContent ?? ""));
  expect(choices.map((b) => b.textContent)).toEqual(["crmprod · PostgreSQL", "archiveprod · PostgreSQL", "crmstaging · PostgreSQL"]);
});

test("two schemas of the tab's own database compare once they differ, the same one greyed out with the reason", async () => {
  db.dbSchemaDiff.mockResolvedValueOnce(diff());
  render(<Tool />);
  fireEvent.click(screen.getByRole("button", { name: "database.diff.compareWith" }));
  fireEvent.click(screen.getAllByRole("button").find((b) => b.textContent === "crmprod · PostgreSQL")!);
  expect(compareButton().getAttribute("aria-disabled")).toBe("true");
  expect(compareButton().title).toBe("database.diff.blocked.sameSchema");
  act(() => useDatabaseSchemaDiffStore.getState().setSchema(activeTab(useDatabaseStore.getState().sessions[ID]).id, "other", "audit"));
  fireEvent.click(compareButton());
  await waitFor(() => expect(db.dbSchemaDiff).toHaveBeenCalled());
  expect(db.dbSchemaDiff.mock.calls[0][0]).toMatchObject({
    source: { sessionId: ID, database: null },
    target: { sessionId: ID, database: null },
    sourceSchema: "public",
    targetSchema: "audit",
  });
});

test("a side without the default schema reads its first one, and one with no schema greys Compare", async () => {
  useDatabaseStore.setState((s) => ({
    sessions: { ...s.sessions, [ID]: { ...s.sessions[ID], schemas: loadedSchemas([schemaNode({ name: "sales" })]) } },
  }));
  db.dbSchema.mockImplementation(async () => ({ schemas: [] }));
  render(<Tool />);
  chooseOther("archive");
  await waitFor(() => expect(compareButton().title).toBe("database.diff.blocked.noSchema"));
  const sourceRow = document.querySelector("[data-diff-side='source']") as HTMLElement;
  expect(within(sourceRow).getByRole("button", { name: /database.diff.schema/ }).textContent).toContain("sales");
});

test("the tab's database is the source until swapped, and the schemas are pickable on PostgreSQL", () => {
  render(<Tool />);
  chooseOther("archive");
  const sourceRow = document.querySelector("[data-diff-side='source']")!;
  expect(within(sourceRow as HTMLElement).getByText("crm")).toBeTruthy();
  expect(within(sourceRow as HTMLElement).getByRole("button", { name: /database.diff.schema/ }).textContent).toContain("public");
  fireEvent.click(document.querySelector("[data-diff-swap]")!);
  expect(within(document.querySelector("[data-diff-side='target']") as HTMLElement).getByText("crm")).toBeTruthy();
  expect(document.querySelector("[data-diff-direction]")).toBeTruthy();
});

test("Compare reads the tab's database as the source and the chosen one as the target", async () => {
  await comparedWith(diff());
  expect(db.dbSchemaDiff.mock.calls[0][0]).toMatchObject({
    source: { sessionId: ID, database: null },
    target: { sessionId: ID, database: "archive" },
    sourceSchema: "public",
    targetSchema: "public",
  });
});

test("differences come in groups, drops unticked, and the SQL actions name the target", async () => {
  await comparedWith(diff());
  expect([...document.querySelectorAll("[data-diff-group]")].map((g) => g.getAttribute("data-diff-group"))).toEqual(["create", "alter", "drop"]);
  expect(tick("0").getAttribute("aria-checked")).toBe("true");
  expect(tick("1").getAttribute("aria-checked")).toBe("true");
  expect(tick("2").getAttribute("aria-checked")).toBe("false");
  expect(action("open").getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(tick("2"));
  expect(tick("2").getAttribute("aria-checked")).toBe("true");
  fireEvent.click(tick("create"));
  expect(tick("0").getAttribute("aria-checked")).toBe("false");
});

test("a change that drops a column starts unticked, and the SQL asks first when it drops data", async () => {
  const dropping: DbDiffEntry = {
    ...entry("alter", "orders"),
    changes: [{ kind: "columnRemoved", column: "old" }],
    notes: [{ kind: "dropsColumnData", column: "old" }],
  };
  await comparedWith(diff({ entries: [entry("create", "invoices"), dropping, entry("drop", "legacy")] }));
  expect(tick("1").getAttribute("aria-checked")).toBe("false");
  expect(document.querySelector("[data-diff-entry='1'] [aria-expanded]")).toBeTruthy();
  fireEvent.click(tick("1"));
  fireEvent.click(tick("2"));
  fireEvent.click(action("save"));
  expect(screen.getByText("database.schemaDiff.dropsTitle")).toBeTruthy();
  expect(screen.getByText("database.schemaDiff.dropsTables database.schemaDiff.dropsColumns")).toBeTruthy();
  expect(files.exportTextFile).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "database.diff.saveSql" }).slice(-1)[0]); });
  await waitFor(() => expect(files.exportTextFile).toHaveBeenCalled());
  expect(db.dbSchemaDiffScript).toHaveBeenCalledWith(expect.anything(), [0, 1, 2]);
});

test("an entry opens to its changes and SQL", async () => {
  await comparedWith(diff());
  fireEvent.click(document.querySelector("[data-diff-entry='1'] [aria-expanded]")!);
  const details = document.querySelector("[data-diff-entry='1'] [data-diff-details]")!;
  expect(details.textContent).toContain("database.schemaDiff.change.columnAdded");
  expect(details.textContent).toContain("-- orders");
});

test("across engines the differences are listed but the SQL actions and ticks are greyed out with the reason", async () => {
  await comparedWith(diff({ sqlAvailable: false, reason: { kind: "differentEngines", source: "mysql", target: "postgres" }, entries: [entry("alter", "orders")].map((e) => ({ ...e, statements: [] })) }));
  for (const name of ["open", "save"]) {
    expect(action(name).getAttribute("aria-disabled")).toBe("true");
    expect(action(name).title).toBe("database.diff.noSql.differentEngines");
  }
  expect(document.querySelector("[data-diff-script-reason]")?.textContent).toBe("database.diff.noSql.differentEngines");
  expect(tick("0").getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(action("open"));
  expect(db.dbSchemaDiffScript).not.toHaveBeenCalled();
});

test("Open SQL puts the script in a new query tab on the target", async () => {
  await comparedWith(diff());
  await act(async () => { fireEvent.click(action("open")); });
  await waitFor(() => expect(activeTab(useDatabaseStore.getState().sessions[ID]).database).toBe("archive"));
  expect(db.dbSchemaDiffScript).toHaveBeenCalledWith(diff(), [0, 1]);
  expect(activeTab(useDatabaseStore.getState().sessions[ID]).tool).toBeNull();
});

test("Save names the file after the target database alone, even on another host", async () => {
  db.dbSchemaDiff.mockResolvedValueOnce(diff());
  render(<Tool />);
  chooseOther("staging");
  fireEvent.click(compareButton());
  await waitFor(() => expect(action("save")).toBeTruthy());
  expect(db.dbSchemaDiff.mock.calls[0][0].target).toEqual({ sessionId: OTHER, database: null });
  await act(async () => { fireEvent.click(action("save")); });
  await waitFor(() => expect(files.exportTextFile).toHaveBeenCalled());
  expect(files.exportTextFile.mock.calls[0][0]).toMatch(/^crm-schema-diff-\d{4}-\d{2}-\d{2}\.sql$/);
});
