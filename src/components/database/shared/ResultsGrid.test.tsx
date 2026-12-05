// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({
  Icon: ({ icon, role, "aria-label": label }: { icon: string; role?: string; "aria-label"?: string }) => <i data-icon={icon} role={role} aria-label={label} />,
}));

import type { DbValue } from "@/services/database";
import type { GridRow } from "@/lib/database/editing";
import { listRowSurface } from "@/components/shared/ListGrid";
import { useToggleSettingsStore } from "@/stores/toggleSettingsStore";
import { ResultsGrid, widestRowNumber } from "./ResultsGrid";

const columns = [{ name: "id", type_name: "int4" }, { name: "user_id", type_name: "int4" }, { name: "paid", type_name: "bool" }];
const gridRow = (key: string, id: number, paid: boolean, state: GridRow["state"] = "clean"): GridRow => {
  const cells: DbValue[] = [{ t: "int", v: id }, { t: "int", v: 7 }, { t: "bool", v: paid }];
  return { key, cells, original: cells, state, edited: new Set(), unset: new Set() };
};
const rows = [gridRow("r4", 1, true), gridRow("r9", 2, false), gridRow("n0", 3, false, "added")];

const grid = () => (
  <ResultsGrid
    columns={columns}
    measured={rows.map((r) => [...r.cells])}
    rows={rows}
    kinds={["number", "number", "mono"]}
    query=""
    marks={["primary", "foreign", null]}
  />
);

const sizes: { mockRestore: () => void }[] = [];
beforeEach(() => {
  sizes.push(vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800));
  sizes.push(vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600));
  useToggleSettingsStore.setState({ values: {} });
});
afterEach(() => {
  cleanup();
  sizes.splice(0).forEach((s) => s.mockRestore());
});

test("numbers rows by their place in the result; a new row has none", () => {
  render(grid());
  const [first, second, added] = screen.getAllByRole("row");
  expect(first.getAttribute("aria-rowindex")).toBe("5");
  expect(first.firstElementChild?.textContent).toBe("5");
  expect(second.firstElementChild?.textContent).toBe("10");
  expect(added.getAttribute("aria-rowindex")).toBeNull();
  expect(added.firstElementChild?.textContent).toBe("");
});

test("the row number column fits a high number left after a search", () => {
  expect(widestRowNumber([gridRow("r123456", 1, true)])).toBe(123457);
  expect(widestRowNumber(rows)).toBe(9999);
});

test("marks key columns in their headers", () => {
  render(grid());
  screen.getByRole("img", { name: "database.table.kind.primary_key" });
  screen.getByRole("img", { name: "database.table.kind.foreign_key" });
});

test("shows booleans as a dot and a word", () => {
  render(grid());
  expect(document.querySelectorAll("[data-db-bool=true]")).toHaveLength(1);
  expect(document.querySelectorAll("[data-db-bool=false]")).toHaveLength(2);
});

test("compact rows follow the setting", () => {
  const { unmount } = render(grid());
  expect(screen.getAllByRole("row")[0].style.paddingTop).toBe("");
  unmount();
  useToggleSettingsStore.setState({ values: { "database-compact-rows": true } });
  render(grid());
  expect(screen.getAllByRole("row")[0].style.paddingTop).toBe("3px");
});

test("a striped row is shaded only while nothing else colours it", () => {
  expect(listRowSurface({ striped: true }).background).not.toBe("transparent");
  expect(listRowSurface({}).background).toBe("transparent");
  expect(listRowSurface({ striped: true, selected: true })).toEqual(listRowSurface({ selected: true }));
});
