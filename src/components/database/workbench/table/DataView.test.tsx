import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Statement, TableDetails } from "@/lib/database/types";
import type { PendingChanges } from "@/components/database/grid/pendingChanges";
import type { PageRunner, TableDataInput } from "./useTableData";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@iconify/react", () => ({ Icon: () => <span /> }));
vi.mock("@/i18n", () => ({ default: { t: (key: string) => key, language: "en" } }));

const h = vi.hoisted(() => ({
  query: vi.fn(),
  reload: vi.fn(),
  inputs: [] as TableDataInput[],
}));
vi.mock("@/lib/database/client", () => ({
  query: h.query,
  transaction: vi.fn(),
  cancel: vi.fn(),
  applyEdits: vi.fn(),
  MAX_ROWS_LIMIT: 10_000,
}));
vi.mock("@/lib/database/sqlText", () => ({
  analyzeSql: (_engine: string, sql: string) => ({
    readOnly: !/openquery|delete/i.test(sql),
    dangerous: [],
    kinds: [],
  }),
}));
// Rows come from a fake loader; the test inspects what the view asks it for.
vi.mock("./useTableData", () => ({
  useTableData: (input: TableDataInput) => {
    h.inputs.push(input);
    return {
      rows: [[1, 10]],
      status: "ready",
      error: null,
      hasMore: false,
      loadingMore: false,
      capped: false,
      total: 1,
      counting: false,
      countError: null,
      countDeferred: false,
      reload: h.reload,
      loadMore: vi.fn(),
      count: vi.fn(),
    };
  },
}));
// The grid exposes one button that edits a cell, enough to create pending edits.
vi.mock("@/components/database/grid/DataGrid", async () => {
  const { setCell } = await import("@/components/database/grid/pendingChanges");
  return {
    DataGrid: ({ changes, onChangesChange, columns }: {
      changes: PendingChanges;
      onChangesChange: (next: PendingChanges) => void;
      columns: { name: string }[];
    }) => (
      <div>
        <p>columns: {columns.map((c) => c.name).join(",")}</p>
        <button type="button" onClick={() => onChangesChange(setCell(changes, [[1, 10]], 0, 1, 99))}>edit</button>
      </div>
    ),
  };
});
vi.mock("./DataToolbar", () => ({ DataToolbar: () => null }));
vi.mock("./FilterBar", () => ({ FilterBar: () => null }));

import { useDatabaseWorkbench, type TableTab, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { ReadOnlyError } from "../sessionActions";
import { DataView } from "./DataView";
import { hasUnsavedChanges } from "./unsavedRegistry";

const details = (second = "total"): TableDetails => ({
  ref: { schema: "public", name: "orders", kind: "table" },
  columns: [
    { name: "id", type: "bigint", nullable: false, defaultValue: null, comment: null, collation: null, primaryKeyOrdinal: 1, writable: false, autoIncrement: true },
    { name: second, type: "integer", nullable: true, defaultValue: null, comment: null, collation: null, primaryKeyOrdinal: 0, writable: true, autoIncrement: false },
  ],
  primaryKey: ["id"],
  indexes: [],
  foreignKeys: [],
  referencedBy: [],
  constraints: [],
  triggers: [],
  comment: null,
});

function sessionAndTab(writable = true): { session: WorkbenchSession; tab: TableTab } {
  const store = useDatabaseWorkbench.getState();
  store.addSession({ id: "s1", name: "shop", engine: "sqlserver", writable, database: "shop", serverVersion: "16" }, { environment: "" });
  store.openTab("s1", { kind: "table", title: "orders", object: details().ref, view: "data" });
  const session = useDatabaseWorkbench.getState().sessions[0];
  const tab = session.tabs.find((t): t is TableTab => t.kind === "table");
  if (!tab) throw Error("no tab");
  return { session, tab };
}

const lastInput = () => h.inputs[h.inputs.length - 1];

beforeEach(() => {
  h.query.mockReset().mockResolvedValue([{ columns: ["id"], rows: [[1]], affected: null, truncated: false }]);
  h.reload.mockReset();
  h.inputs = [];
  useDatabaseWorkbench.setState({ sessions: [], activeSessionId: "" });
});
// Unmounting clears the tab's unsaved marker (useDataEditing cleanup).
afterEach(cleanup);

describe("DataView", () => {
  test("browse and count SQL go through the read-only guard", async () => {
    const { session, tab } = sessionAndTab(false);
    render(<DataView session={session} tab={tab} details={details()} reloadToken={0} />);
    const run: PageRunner = lastInput().run;
    const writing: Statement = { sql: "SELECT * FROM orders WHERE id IN (SELECT id FROM OPENQUERY(l, 'DELETE FROM x'))", parameters: [] };
    await expect(run("page", writing, 10)).rejects.toBeInstanceOf(ReadOnlyError);
    await expect(run("count", writing, 1)).rejects.toBeInstanceOf(ReadOnlyError);
    expect(h.query).not.toHaveBeenCalled();
    await run("page", { sql: "SELECT * FROM orders WHERE id = 1", parameters: [] }, 10);
    expect(h.query).toHaveBeenCalledTimes(1);
  });

  test("a reload request from the table actions asks before dropping pending edits", () => {
    const { session, tab } = sessionAndTab();
    const view = render(<DataView session={session} tab={tab} details={details()} reloadToken={0} />);
    fireEvent.click(screen.getByRole("button", { name: "edit" }));
    expect(hasUnsavedChanges(tab.id, "data")).toBe(true);
    view.rerender(<DataView session={session} tab={tab} details={details()} reloadToken={1} />);
    expect(screen.getByText("database.table.data.discardTitle")).toBeTruthy();
    expect(h.reload).not.toHaveBeenCalled();
    expect(hasUnsavedChanges(tab.id, "data")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "database.table.data.discardConfirm" }));
    expect(h.reload).toHaveBeenCalledTimes(1);
    expect(hasUnsavedChanges(tab.id, "data")).toBe(false);
  });

  test("a reload request without pending edits reloads right away", () => {
    const { session, tab } = sessionAndTab();
    const view = render(<DataView session={session} tab={tab} details={details()} reloadToken={0} />);
    view.rerender(<DataView session={session} tab={tab} details={details()} reloadToken={1} />);
    expect(screen.queryByText("database.table.data.discardTitle")).toBeNull();
    expect(h.reload).toHaveBeenCalledTimes(1);
  });

  test("a column change waits while edits are pending and applies once they are discarded", () => {
    const { session, tab } = sessionAndTab();
    const view = render(<DataView session={session} tab={tab} details={details()} reloadToken={0} />);
    fireEvent.click(screen.getByRole("button", { name: "edit" }));
    view.rerender(<DataView session={session} tab={tab} details={details("amount")} reloadToken={0} />);
    // The edits still address the old columns, so the old structure stays.
    expect(screen.getByText("columns: id,total")).toBeTruthy();
    expect(lastInput().table?.columns.map((c) => c.name)).toEqual(["id", "total"]);
    expect(screen.getByText("database.table.data.structurePending")).toBeTruthy();
    expect(hasUnsavedChanges(tab.id, "data")).toBe(true);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "database.table.data.discardConfirm" }));
    });
    expect(screen.getByText("columns: id,amount")).toBeTruthy();
    expect(lastInput().table?.columns.map((c) => c.name)).toEqual(["id", "amount"]);
    expect(screen.queryByText("database.table.data.structurePending")).toBeNull();
  });

  test("a column change without pending edits is taken over directly", () => {
    const { session, tab } = sessionAndTab();
    const view = render(<DataView session={session} tab={tab} details={details()} reloadToken={0} />);
    view.rerender(<DataView session={session} tab={tab} details={details("amount")} reloadToken={0} />);
    expect(screen.getByText("columns: id,amount")).toBeTruthy();
    expect(screen.queryByText("database.table.data.structurePending")).toBeNull();
  });
});
