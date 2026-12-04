// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: { n?: string }) => (o?.n ? `${k}:${o.n}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

import { useDatabaseStore, type DbBrowse, type DbQueryTab } from "@/stores/databaseStore";
import { useSessionStore } from "@/stores/sessionStore";
import type { DbCondition, DbRowFilter } from "@/services/database";
import type { TerminalSession } from "@/types";
import { FilterBar, SearchAllOffer } from "./FilterBar";

const ID = "s1";
const setTableBrowse = vi.fn(async () => {});
const setResultsFilter = vi.fn();
const original = useDatabaseStore.getState();

const columns = [
  { name: "id", type_name: "int4" },
  { name: "status", type_name: "text" },
  { name: "total", type_name: "numeric" },
  { name: "blob", type_name: "bytea" },
  { name: "gift", type_name: "bool" },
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
const range: DbCondition = { kind: "column", id: "c2", column: "total", op: "between", values: ["10", "50"] };
const connect = (status: TerminalSession["status"]) =>
  useSessionStore.setState({ sessions: [{ id: ID, connectionId: "c1", connectionName: "db", status, type: "database" }] });

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const field = (name: string) => screen.getByRole("textbox", { name }) as HTMLInputElement;
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const operators = () => within(screen.getByRole("group", { name: "database.filter.operator" })).getAllByRole("button");
const applied = (filter: DbRowFilter) => expect(setTableBrowse).toHaveBeenLastCalledWith(ID, { filter });

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  connect("connected");
  useDatabaseStore.setState({ ...original, sessions: {}, setTableBrowse, setResultsFilter });
  useDatabaseStore.getState().ensure(ID, "postgres");
});

test("adds a filter through column, operator and value", () => {
  render(<FilterBar sessionId={ID} tab={tableTab()} />);
  fireEvent.click(button("database.filter.add"));
  type("database.filter.searchColumns", "sta");
  expect(screen.queryByRole("button", { name: /^id/ })).toBeNull();
  fireEvent.click(button(/^status/));
  expect(operators()[0].getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(button("database.filter.op.contains"));
  expect((button("database.filter.apply") as HTMLButtonElement).disabled).toBe(true);
  type("database.filter.value", "pa");
  fireEvent.click(button("database.filter.apply"));
  applied(filterOf([{ kind: "column", id: expect.any(String), column: "status", op: "contains", values: ["pa"] }]));
});

test("a binary column offers only the null checks, which need no value", () => {
  render(<FilterBar sessionId={ID} tab={tableTab()} />);
  fireEvent.click(button("database.filter.add"));
  fireEvent.click(button(/^blob/));
  expect(operators().map((b) => b.textContent)).toEqual(["database.filter.op.isNull", "database.filter.op.isNotNull"]);
  expect(screen.queryByRole("textbox", { name: "database.filter.value" })).toBeNull();
  fireEvent.click(button("database.filter.apply"));
  applied(filterOf([{ kind: "column", id: expect.any(String), column: "blob", op: "isNull", values: [] }]));
});

test("a boolean column picks true or false as the engine spells it", () => {
  render(<FilterBar sessionId={ID} tab={tableTab()} />);
  fireEvent.click(button("database.filter.add"));
  fireEvent.click(button(/^gift/));
  fireEvent.click(button("false"));
  fireEvent.click(button("database.filter.apply"));
  applied(filterOf([{ kind: "column", id: expect.any(String), column: "gift", op: "eq", values: ["false"] }]));
});

test("editing a chip opens on its values, refuses a bad number and keeps the chip's place", () => {
  render(<FilterBar sessionId={ID} tab={tableTab({ filter: filterOf([paid, range]) })} />);
  fireEvent.click(button("total database.filter.op.between"));
  expect(button("database.filter.between").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getAllByRole("textbox", { name: "database.filter.value" }).map((i) => (i as HTMLInputElement).value)).toEqual(["10", "50"]);
  const [, upper] = screen.getAllByRole("textbox", { name: "database.filter.value" });
  fireEvent.change(upper, { target: { value: "abc" } });
  expect(screen.getByRole("alert").textContent).toBe("database.filter.problem.number");
  expect((button("database.filter.apply") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(upper, { target: { value: "60" } });
  fireEvent.keyDown(upper, { key: "Enter" });
  applied(filterOf([paid, { ...range, values: ["10", "60"] }]));
});

test("the back link returns to the columns", () => {
  render(<FilterBar sessionId={ID} tab={tableTab({ filter: filterOf([paid]) })} />);
  fireEvent.click(button("status = paid"));
  fireEvent.click(button("database.filter.back"));
  field("database.filter.searchColumns");
});

test("× removes a chip", () => {
  render(<FilterBar sessionId={ID} tab={tableTab({ filter: filterOf([paid, range]) })} />);
  fireEvent.click(screen.getAllByRole("button", { name: "database.filter.remove" })[0]);
  applied(filterOf([range]));
});

test("WHERE applies on Enter or blur, and Escape restores it", () => {
  const { unmount } = render(<FilterBar sessionId={ID} tab={tableTab({ filter: filterOf([], "a = 1") })} />);
  type("WHERE", "b = 2");
  fireEvent.keyDown(field("WHERE"), { key: "Enter" });
  applied(filterOf([], "b = 2"));
  type("WHERE", "c = 3");
  fireEvent.keyDown(field("WHERE"), { key: "Escape" });
  expect(field("WHERE").value).toBe("a = 1");
  fireEvent.blur(field("WHERE"));
  expect(setTableBrowse).toHaveBeenCalledTimes(1);
  unmount();

  render(<FilterBar sessionId={ID} tab={tableTab()} />);
  expect(screen.queryByRole("textbox", { name: "WHERE" })).toBeNull();
  fireEvent.click(button("WHERE…"));
  type("WHERE", "  note IS NULL ");
  fireEvent.blur(field("WHERE"));
  applied(filterOf([], "note IS NULL"));
});

test("Clear empties the chips and the WHERE", () => {
  render(<FilterBar sessionId={ID} tab={tableTab({ filter: filterOf([paid], "total > 1") })} />);
  fireEvent.click(button("database.filter.clear"));
  applied(filterOf([]));
});

test("while disconnected the filters stay in view, greyed out with the reason", () => {
  connect("disconnected");
  render(<FilterBar sessionId={ID} tab={tableTab({ filter: filterOf([paid], "total > 1") })} />);
  for (const b of [button("database.filter.add"), button("status = paid"), button("database.filter.remove"), button("database.filter.clear")]) {
    expect((b as HTMLButtonElement).disabled).toBe(true);
    expect(b.title).toBe("database.table.needsConnection");
  }
  expect(field("WHERE").disabled).toBe(true);
});

test("the search offer adds a search chip and empties the search box", () => {
  const tab = tableTab({ resultsFilter: " door ", browse: browse({ estimate: 2_300_000 }) });
  render(<SearchAllOffer sessionId={ID} tab={tab}><input aria-label="search" /></SearchAllOffer>);
  expect(screen.queryByRole("button", { name: /database\.table\.searchAll/ })).toBeNull();
  fireEvent.focus(field("search"));
  fireEvent.click(button(/^database\.table\.searchAll:database\.table\.approx:2\.3M/));
  expect(setResultsFilter).toHaveBeenCalledWith(ID, "");
  applied(filterOf([{ kind: "search", id: expect.any(String), text: "door" }]));
});

test("Enter takes the offer, which reads without a count when none is known; a query tab has none", () => {
  const { unmount } = render(
    <SearchAllOffer sessionId={ID} tab={tableTab({ resultsFilter: "door", filter: filterOf([paid]) })}><input aria-label="search" /></SearchAllOffer>,
  );
  fireEvent.focus(field("search"));
  button(/^database\.table\.searchAllNoCount/);
  fireEvent.keyDown(field("search"), { key: "Enter" });
  applied(filterOf([paid, { kind: "search", id: expect.any(String), text: "door" }]));
  unmount();

  const query = tableTab({ table: null, browse: null, resultsFilter: "door" });
  render(<SearchAllOffer sessionId={ID} tab={query}><input aria-label="search" /></SearchAllOffer>);
  fireEvent.focus(field("search"));
  expect(screen.queryByRole("button", { name: /database\.table\.searchAll/ })).toBeNull();
});
