// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: { n?: string }) => (o?.n ? `${k}:${o.n}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

import { useDatabaseStore, type DbBrowse, type DbQueryTab } from "@/stores/databaseStore";
import type { DbRowFilter, DbValue } from "@/services/database";
import type { GridRow } from "@/lib/database/editing";
import { ResultsGrid } from "./ResultsGrid";
import { RowsSummary, TableRowsFooter, nearEnd } from "./tableScroll";

const ID = "s1";
const countRows = vi.fn(async () => {});
const loadMoreRows = vi.fn(async () => {});
const original = useDatabaseStore.getState();

const browse = (over: Partial<DbBrowse> = {}): DbBrowse =>
  ({ key: ["id"], more: true, after: null, loadingSince: null, error: null, estimate: null, exact: null, ...over });
const rows = (n: number): DbValue[][] => Array.from({ length: n }, (_, i) => [{ t: "int", v: i }]);
const tableTab = (over: Partial<DbQueryTab> = {}): DbQueryTab => ({
  ...useDatabaseStore.getState().sessions[ID].tabs[0],
  table: { schema: "public", table: "orders" },
  result: { columns: [{ name: "id", type_name: "int4" }], rows: rows(1000), summary: null },
  browse: browse(),
  ...over,
});

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  useDatabaseStore.setState({ ...original, sessions: {}, countRows, loadMoreRows });
  useDatabaseStore.getState().ensure(ID, "postgres");
});

test("asks for more about one screen before the end", () => {
  expect(nearEnd({ startIndex: 0, endIndex: 19 }, 500)).toBe(false);
  expect(nearEnd({ startIndex: 450, endIndex: 470 }, 500)).toBe(false);
  expect(nearEnd({ startIndex: 461, endIndex: 480 }, 500)).toBe(true);
  expect(nearEnd(null, 500)).toBe(false);
  expect(nearEnd({ startIndex: 0, endIndex: 0 }, 0)).toBe(false);
});

test("shows the estimate, which counts every row when clicked", () => {
  const tab = tableTab({ browse: browse({ estimate: 2_300_000 }) });
  render(<RowsSummary sessionId={ID} tab={tab} shown={1000} className="" />);
  screen.getByText(/database\.table\.rows\.loaded:1,000/);
  fireEvent.click(screen.getByRole("button", { name: "database.table.rows.estimate:2.3M" }));
  expect(countRows).toHaveBeenCalledWith(ID);
});

test("with a filter, counts the matches and never shows the table's estimate", () => {
  const filter: DbRowFilter = { conditions: [{ kind: "search", id: "c1", text: "ada" }], whereText: "" };
  const { unmount } = render(<RowsSummary sessionId={ID} tab={tableTab({ filter, browse: browse({ estimate: 2_300_000 }) })} shown={1000} className="" />);
  expect(screen.queryByText(/database\.table\.rows\.estimate/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "database.table.rows.countMatches" }));
  expect(countRows).toHaveBeenCalledWith(ID);
  unmount();
  render(<RowsSummary sessionId={ID} tab={tableTab({ filter, browse: browse({ exact: 1234 }) })} shown={1000} className="" />);
  screen.getByText(/database\.table\.rows\.matches:1,234/);
});

test("an estimate below the loaded rows is not shown", () => {
  const tab = tableTab({ browse: browse({ estimate: 0 }) });
  render(<RowsSummary sessionId={ID} tab={tab} shown={1000} className="" />);
  screen.getByRole("button", { name: "database.table.rows.count" });
});

test("an exact count replaces the estimate", () => {
  const tab = tableTab({ browse: browse({ estimate: 2_300_000, exact: 2_301_554 }) });
  render(<RowsSummary sessionId={ID} tab={tab} shown={1000} className="" />);
  screen.getByText(/database\.table\.rows\.exact:2,301,554/);
  expect(screen.queryByRole("button")).toBeNull();
});

test("the footer retries a failed chunk and notes the cap", () => {
  const failed = tableTab({ browse: browse({ error: new Error("timeout") }) });
  const { unmount } = render(<TableRowsFooter sessionId={ID} tab={failed} />);
  fireEvent.click(screen.getByRole("button", { name: "common.action.retry" }));
  expect(loadMoreRows).toHaveBeenCalledWith(ID, failed.id, true);
  unmount();
  const capped = tableTab({ result: { columns: [{ name: "id", type_name: "int4" }], rows: rows(50_000), summary: null } });
  render(<TableRowsFooter sessionId={ID} tab={capped} />);
  screen.getByText(/database\.table\.rowCap:50,000/);
});

test("sortable headers show the order and cycle it", () => {
  const onSort = vi.fn();
  const columns = [{ name: "id", type_name: "int4" }, { name: "name", type_name: "text" }];
  const grid: GridRow[] = rows(2).map((cells, i) => {
    const all: DbValue[] = [...cells, { t: "text", v: "x" }];
    return { key: `r${i}`, cells: all, original: all, state: "clean", edited: new Set(), unset: new Set() };
  });
  render(
    <ResultsGrid
      columns={columns}
      measured={grid.map((r) => [...r.cells])}
      rows={grid}
      kinds={["number", "text"]}
      query=""
      sort={{ value: { column: "name", descending: false }, onSort }}
    />,
  );
  const [id, name] = screen.getAllByRole("columnheader");
  expect(name.getAttribute("aria-sort")).toBe("ascending");
  expect(id.getAttribute("aria-sort")).toBe("none");
  fireEvent.click(id);
  expect(onSort).toHaveBeenCalledWith("id");
});

test("editing a preview waits for the whole value, then opens the editor on it", async () => {
  const columns = [{ name: "id", type_name: "int4" }, { name: "note", type_name: "text" }];
  const gridRow = (note: DbValue): GridRow => {
    const cells: DbValue[] = [{ t: "int", v: 1 }, note];
    return { key: "r0", cells, original: cells, state: "clean", edited: new Set(), unset: new Set() };
  };
  let answer = (_: string | null) => {};
  const wholeValue = vi.fn(() => new Promise<string | null>((r) => { answer = r; }));
  const editor = {
    columnEditable: [true, true], nullable: [false, true], blocked: null,
    selected: new Set<string>(), onSelect: vi.fn(), onSet: vi.fn(), onUndo: vi.fn(), wholeValue,
  };
  const grid = (row: GridRow) => (
    <ResultsGrid columns={columns} measured={[[...row.cells]]} rows={[row]} kinds={["number", "text"]} query="" editor={editor} />
  );
  const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
  const preview = gridRow({ t: "text_preview", v: { len: 5000, text: "abc" } });
  const { rerender } = render(grid(preview));
  fireEvent.doubleClick(screen.getByText("abc…"));
  expect(wholeValue).toHaveBeenCalledWith(preview);
  expect(screen.queryByRole("textbox")).toBeNull();
  answer(null);
  await Promise.resolve();
  rerender(grid(gridRow({ t: "text", v: "abc".repeat(2000) })));
  expect((await screen.findByRole("textbox") as HTMLInputElement).value).toBe("abc".repeat(2000));
  width.mockRestore();
  height.mockRestore();
});
