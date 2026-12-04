// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: { n?: string }) => (o?.n ? `${k}:${o.n}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

import { useDatabaseStore, type DbBrowse, type DbQueryTab } from "@/stores/databaseStore";
import type { DbValue } from "@/services/database";
import type { GridRow } from "@/lib/database/editing";
import { ResultsGrid } from "./ResultsGrid";
import { TableRowsFooter, TableRowsSummary, nearEnd } from "./tableScroll";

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
  expect(nearEnd({ startIndex: 460, endIndex: 479 }, 500)).toBe(true);
  expect(nearEnd(null, 500)).toBe(false);
  expect(nearEnd({ startIndex: 0, endIndex: 0 }, 0)).toBe(false);
});

test("shows the estimate, which counts every row when clicked", () => {
  const tab = tableTab({ browse: browse({ estimate: 2_300_000 }) });
  render(<TableRowsSummary sessionId={ID} tab={tab} shown={1000} className="" />);
  screen.getByText(/database\.table\.rows\.loaded:1,000/);
  fireEvent.click(screen.getByRole("button", { name: "database.table.rows.estimate:2.3M" }));
  expect(countRows).toHaveBeenCalledWith(ID);
});

test("an estimate below the loaded rows is not shown", () => {
  const tab = tableTab({ browse: browse({ estimate: 0 }) });
  render(<TableRowsSummary sessionId={ID} tab={tab} shown={1000} className="" />);
  screen.getByRole("button", { name: "database.table.rows.count" });
});

test("an exact count replaces the estimate", () => {
  const tab = tableTab({ browse: browse({ estimate: 2_300_000, exact: 2_301_554 }) });
  render(<TableRowsSummary sessionId={ID} tab={tab} shown={1000} className="" />);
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
