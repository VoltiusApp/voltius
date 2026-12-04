// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: { n?: string }) => (o?.n ? `${k}:${o.n}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
const appToast = vi.hoisted(() => vi.fn());
vi.mock("@/services/appToast", () => ({ appToast }));
vi.mock("@/components/mobile/sheets/BottomSheet", () => ({
  default: ({ title, children }: { title?: string; children: ReactNode }) => <div role="dialog" aria-label={title}>{children}</div>,
}));

import { useDatabaseStore, type DbBrowse, type DbQueryTab } from "@/stores/databaseStore";
import { useSessionStore } from "@/stores/sessionStore";
import type { DbCondition, DbRowFilter } from "@/services/database";
import type { TerminalSession } from "@/types";
import { MobileFilterChips } from "./MobileFilterChips";

const ID = "s1";
const setTableBrowse = vi.fn(async () => {});
const setResultsFilter = vi.fn();
const original = useDatabaseStore.getState();

const columns = [
  { name: "id", type_name: "int4" },
  { name: "status", type_name: "text" },
  { name: "created_at", type_name: "timestamptz" },
];
const browse = (over: Partial<DbBrowse> = {}): DbBrowse =>
  ({ key: ["id"], more: true, after: null, loadingSince: null, error: null, estimate: null, exact: null, ...over });
const tableTab = (over: Partial<DbQueryTab> = {}): DbQueryTab => ({
  ...useDatabaseStore.getState().sessions[ID].tabs[0],
  table: { schema: "public", table: "orders" },
  view: "data",
  result: { columns, rows: [], summary: null },
  browse: browse(),
  ...over,
});
const filterOf = (conditions: DbCondition[], whereText = ""): DbRowFilter => ({ conditions, whereText });
const paid: DbCondition = { kind: "column", id: "c1", column: "status", op: "eq", values: ["paid"] };
const connect = (status: TerminalSession["status"]) =>
  useSessionStore.setState({ sessions: [{ id: ID, connectionId: "c1", connectionName: "db", status, type: "database" }] });
const show = (tab: DbQueryTab) => render(<MobileFilterChips sessionId={ID} tab={tab} />);

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const sheet = (name: string) => within(screen.getByRole("dialog", { name }));
const applied = (filter: DbRowFilter) => expect(setTableBrowse).toHaveBeenLastCalledWith(ID, { filter });

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  connect("connected");
  useDatabaseStore.setState({ ...original, sessions: {}, setTableBrowse, setResultsFilter });
  useDatabaseStore.getState().ensure(ID, "postgres");
});

test("adds a filter through the sheet: column, then a between with two values", () => {
  show(tableTab({ filter: filterOf([paid]) }));
  fireEvent.click(button("database.filter.add"));
  const steps = sheet("database.filter.add");
  fireEvent.change(steps.getByRole("textbox", { name: "database.filter.searchColumns" }), { target: { value: "created" } });
  fireEvent.click(steps.getByRole("button", { name: /^created_at/ }));
  fireEvent.click(steps.getByRole("button", { name: "database.filter.between" }));
  const [from, to] = steps.getAllByRole("textbox", { name: "database.filter.value" });
  fireEvent.change(from, { target: { value: "2026-11-01" } });
  fireEvent.change(to, { target: { value: "2026-12-01" } });
  fireEvent.click(steps.getByRole("button", { name: "database.filter.apply" }));
  applied(filterOf([paid, { kind: "column", id: expect.any(String), column: "created_at", op: "between", values: ["2026-11-01", "2026-12-01"] }]));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("tapping a chip edits it in place; × removes it", () => {
  show(tableTab({ filter: filterOf([paid]) }));
  fireEvent.click(button("status = paid"));
  const steps = sheet("database.filter.edit");
  fireEvent.change(steps.getByRole("textbox", { name: "database.filter.value" }), { target: { value: "shipped" } });
  fireEvent.click(steps.getByRole("button", { name: "database.filter.apply" }));
  applied(filterOf([{ ...paid, values: ["shipped"] }]));
  fireEvent.click(button("database.filter.remove"));
  applied(filterOf([]));
});

test("the WHERE sheet applies its condition, and its chip reopens it filled in", () => {
  const { unmount } = show(tableTab());
  fireEvent.click(button("WHERE…"));
  const where = sheet("WHERE");
  const apply = where.getByRole("button", { name: "database.filter.apply" }) as HTMLButtonElement;
  expect(apply.disabled).toBe(true);
  fireEvent.change(where.getByRole("textbox", { name: "WHERE" }), { target: { value: "  total > 50\n  AND gift " } });
  fireEvent.click(apply);
  applied(filterOf([], "total > 50\n  AND gift"));
  unmount();

  show(tableTab({ filter: filterOf([paid], "total > 50") }));
  fireEvent.click(button("WHERE total > 50"));
  expect((sheet("WHERE").getByRole("textbox", { name: "WHERE" }) as HTMLTextAreaElement).value).toBe("total > 50");
  fireEvent.click(screen.getAllByRole("button", { name: "database.filter.remove" })[1]);
  applied(filterOf([paid]));
});

test("Clear empties the chips and the WHERE", () => {
  show(tableTab({ filter: filterOf([paid], "total > 1") }));
  fireEvent.click(button("database.filter.clear"));
  applied(filterOf([]));
});

test("the search row adds a search chip and empties the search box", () => {
  const { unmount } = show(tableTab());
  expect(screen.queryByRole("button", { name: /database\.table\.searchAll/ })).toBeNull();
  unmount();

  show(tableTab({ resultsFilter: " door ", filter: filterOf([paid]) }));
  fireEvent.click(button("database.table.searchAllNoCount"));
  expect(setResultsFilter).toHaveBeenCalledWith(ID, "");
  applied(filterOf([paid, { kind: "search", id: expect.any(String), text: "door" }]));
});

test("while disconnected everything stays in view, greyed out, and a tap tells why", () => {
  connect("disconnected");
  show(tableTab({ resultsFilter: "door", filter: filterOf([paid], "total > 1") }));
  const greyed = [
    button("database.filter.add"),
    button("status = paid"),
    button("WHERE total > 1"),
    button("database.filter.clear"),
    button("database.table.searchAllNoCount"),
    ...screen.getAllByRole("button", { name: "database.filter.remove" }),
  ];
  for (const b of greyed) {
    expect(b.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(b);
  }
  expect(appToast).toHaveBeenCalledTimes(greyed.length);
  expect(appToast).toHaveBeenLastCalledWith("info", "database.table.needsConnection");
  expect(setTableBrowse).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});
