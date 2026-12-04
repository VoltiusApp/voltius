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

import type { DbQueryTab } from "@/stores/databaseStore";
import { MobileFilterChips } from "./MobileFilterChips";
import {
  ID, applied, button, connect, filterOf, paid, resetFilterStores, setResultsFilter, setTableBrowse, tableTab,
} from "../shared/filterTestFixtures";

const show = (tab: DbQueryTab) => render(<MobileFilterChips sessionId={ID} tab={tab} search={<input aria-label="search" />} />);
const sheet = (name: string) => within(screen.getByRole("dialog", { name }));

afterEach(cleanup);
beforeEach(resetFilterStores);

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

test("Enter in the search box searches all rows when the offer shows", () => {
  const { unmount } = show(tableTab());
  fireEvent.keyDown(screen.getByRole("textbox", { name: "search" }), { key: "Enter" });
  expect(setTableBrowse).not.toHaveBeenCalled();
  unmount();

  show(tableTab({ resultsFilter: "door" }));
  fireEvent.keyDown(screen.getByRole("textbox", { name: "search" }), { key: "Enter" });
  expect(setResultsFilter).toHaveBeenCalledWith(ID, "");
  applied(filterOf([{ kind: "search", id: expect.any(String), text: "door" }]));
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
