// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
const db = vi.hoisted(() => ({
  dbDump: vi.fn(),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({ schemas: [] })),
}));
vi.mock("@/services/database", () => db);
const files = vi.hoisted(() => ({
  saveFileVia: vi.fn(async (_name: string, write: (path: string) => Promise<unknown>) => (await write("/tmp/crm.sql")) !== false),
  exportTextFile: vi.fn(),
}));
vi.mock("@/services/saveFile", () => files);
const treeRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock("./DumpObjects", async (importOriginal) => {
  const real = await importOriginal<typeof import("./DumpObjects")>();
  return {
    DumpObjects: (props: Parameters<typeof real.DumpObjects>[0]) => {
      treeRenders.count++;
      return real.DumpObjects(props);
    },
  };
});

import type { Connection, DatabaseSettings } from "@/types";
import type { DbDumpProgress } from "@/services/database";
import type { TableRef } from "@/lib/database/sql";
import { dumpKey } from "@/lib/database/dumpModel";
import { loaded, schemaNode, tableNode } from "@/lib/database/schemaTestFixtures";
import { isoDate } from "@/utils/isoDate";
import { activeTab, useDatabaseStore, useDbSession } from "@/stores/databaseStore";
import { useDatabaseDumpStore } from "@/stores/databaseDumpStore";
import { DumpTool } from "./DumpTool";

const ID = "s1";
const ORDERS = { schema: "public", table: "orders" };
const tree = {
  schemas: [
    schemaNode({ tables: [tableNode("orders"), tableNode("totals", { kind: "view" })] }),
    schemaNode({ name: "audit", tables: [tableNode("log")] }),
  ],
};

function Tool({ settings = {} }: { settings?: Partial<DatabaseSettings> }) {
  const session = useDbSession(ID);
  if (!session) return null;
  const connection = { id: "c1", name: "crm", host: "db", port: 5432, database: { engine: "postgres", ...settings } } as Connection;
  return <DumpTool sessionId={ID} session={session} tab={activeTab(session)} connection={connection} connected layout="desktop" />;
}

const open = (table: TableRef | null) => {
  useDatabaseStore.getState().openTool(ID, "dump", { table });
  render(<Tool />);
};
const saveButton = () => document.querySelector<HTMLButtonElement>("[data-dump-save]")!;
const ticked = (selector: string) => document.querySelector(selector)?.getAttribute("aria-checked");
const object = (schema: string, name: string) => `[data-dump-object='${dumpKey(schema, name)}']`;
const option = (name: string) => document.querySelector<HTMLButtonElement>(`[data-dump-option="${name}"]`)!;

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  db.dbDump.mockReset();
  useDatabaseDumpStore.setState({ dumps: {} });
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(ID, "postgres");
  useDatabaseStore.setState((s) => ({
    sessions: {
      ...s.sessions,
      [ID]: { ...s.sessions[ID], databases: { default: "crm", names: ["crm"], complete: true }, schemas: { "": loaded(tree) } },
    },
  }));
});

test("opened from a table's menu, only that table is ticked", () => {
  open(ORDERS);
  expect(ticked(object("public", "orders"))).toBe("true");
  expect(ticked(object("public", "totals"))).toBe("false");
  expect(ticked(object("audit", "log"))).toBe("false");
  expect(ticked("[data-dump-schema='public']")).toBe("mixed");
  expect(ticked("[data-dump-schema='audit']")).toBe("false");
});

test("opened on the database, everything is ticked; None greys Save out with the reason", () => {
  open(null);
  expect([...document.querySelectorAll("[data-dump-object]")].map((row) => row.getAttribute("aria-checked"))).toEqual(["true", "true", "true"]);
  expect(saveButton().getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "database.dump.none" }));
  expect(saveButton().getAttribute("aria-disabled")).toBe("true");
  expect(saveButton().title).toBe("database.dump.blocked.noObjects");
  fireEvent.click(document.querySelector("[data-dump-schema='audit']")!);
  expect(ticked(object("audit", "log"))).toBe("true");
});

test("without Structure or Data, Save is greyed out with the reason, and Drop needs Structure", () => {
  open(null);
  fireEvent.click(option("structure"));
  expect(option("drop").getAttribute("aria-disabled")).toBe("true");
  expect(option("drop").title).toBe("database.dump.dropNeedsStructure");
  fireEvent.click(option("data"));
  expect(saveButton().getAttribute("aria-disabled")).toBe("true");
  expect(saveButton().title).toBe("database.dump.blocked.nothing");
  fireEvent.click(saveButton());
  expect(files.saveFileVia).not.toHaveBeenCalled();
});

test("on a read-only host the dump still runs: it only reads", () => {
  useDatabaseStore.getState().openTool(ID, "dump", { table: null });
  render(<Tool settings={{ read_only: true }} />);
  expect(saveButton().getAttribute("aria-disabled")).toBeNull();
});

test("Save dumps the ticked objects, views marked, to <database>-<date>.sql", async () => {
  db.dbDump.mockResolvedValue({ objects: 2, rows: 5, bytes: 300, elapsedMs: 10 });
  open(null);
  fireEvent.click(document.querySelector(object("audit", "log"))!);
  fireEvent.click(option("drop"));
  fireEvent.click(saveButton());
  await waitFor(() => expect(db.dbDump).toHaveBeenCalled());
  expect(files.saveFileVia).toHaveBeenCalledWith(`crm-${isoDate(new Date())}.sql`, expect.any(Function));
  expect(db.dbDump.mock.calls[0][0]).toMatchObject({
    sessionId: ID,
    database: null,
    path: "/tmp/crm.sql",
    request: {
      objects: [
        { table: { schema: "public", table: "orders", qualify: true }, view: false },
        { table: { schema: "public", table: "totals", qualify: true }, view: true },
      ],
      structure: true,
      data: true,
      dropExisting: true,
    },
  });
  await waitFor(() => expect(screen.getByText("database.dump.done")).toBeTruthy());
});

test("a running dump shows its progress, greys the objects out with the reason, and Cancel stops it by its run id", async () => {
  db.dbDump.mockImplementationOnce(() => new Promise(() => {}));
  open(null);
  fireEvent.click(saveButton());
  await waitFor(() => expect(screen.getByRole("progressbar")).toBeTruthy());
  expect(document.querySelector(object("public", "orders"))?.getAttribute("title")).toBe("database.dump.blocked.running");
  fireEvent.click(screen.getByRole("button", { name: "common.action.cancel" }));
  const runId = useDatabaseDumpStore.getState().dumps[activeTab(useDatabaseStore.getState().sessions[ID]).id].runId;
  await waitFor(() => expect(db.dbToolCancel).toHaveBeenCalledWith(runId));
  expect(db.dbCancel).not.toHaveBeenCalled();
});

test("a running dump names the object it is on", async () => {
  let report: (progress: DbDumpProgress) => void = () => {};
  db.dbDump.mockImplementationOnce(({ onProgress }: { onProgress: (progress: DbDumpProgress) => void }) => {
    report = onProgress;
    return new Promise(() => {});
  });
  open(null);
  fireEvent.click(saveButton());
  await waitFor(() => expect(screen.getByRole("progressbar")).toBeTruthy());
  act(() => report({ objectsDone: 1, objects: 3, rows: 10, current: "public.orders" }));
  expect(document.querySelector("[data-tool-progress-detail]")?.textContent).toBe("public.orders");
  expect(screen.getByText("database.dump.progress")).toBeTruthy();
});

test("on a server-level MySQL tab with no database, Save is greyed out with the reason", () => {
  useDatabaseStore.setState((s) => ({
    sessions: { ...s.sessions, [ID]: { ...s.sessions[ID], engine: "mysql", databases: { default: null, names: ["crm"], complete: true } } },
  }));
  open(null);
  expect(saveButton().getAttribute("aria-disabled")).toBe("true");
  expect(saveButton().title).toBe("database.dump.blocked.noDatabase");
  fireEvent.click(saveButton());
  expect(files.saveFileVia).not.toHaveBeenCalled();
  expect(document.querySelector('[data-dump-note="not-included"]')?.textContent).toBe("database.dump.notIncluded.mysql");
});

test("progress re-renders the footer, never the object tree", async () => {
  let report: (progress: DbDumpProgress) => void = () => {};
  db.dbDump.mockImplementationOnce(({ onProgress }: { onProgress: (progress: DbDumpProgress) => void }) => {
    report = onProgress;
    return new Promise(() => {});
  });
  open(null);
  fireEvent.click(saveButton());
  await waitFor(() => expect(screen.getByRole("progressbar")).toBeTruthy());
  const renders = treeRenders.count;
  act(() => report({ objectsDone: 1, objects: 3, rows: 10, current: "public.orders" }));
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("33");
  expect(treeRenders.count).toBe(renders);
});
