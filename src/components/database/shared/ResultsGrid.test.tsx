// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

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
import { ResultsGrid, widestRowNumber, type GridEditor } from "./ResultsGrid";

const columns = [{ name: "id", type_name: "int4" }, { name: "user_id", type_name: "int4" }, { name: "paid", type_name: "bool" }];
const gridRow = (key: string, id: number, paid: boolean, state: GridRow["state"] = "clean"): GridRow => {
  const cells: DbValue[] = [{ t: "int", v: id }, { t: "int", v: 7 }, { t: "bool", v: paid }];
  return { key, cells, original: cells, state, edited: new Set(), unset: new Set() };
};
const rows = [gridRow("r4", 1, true), gridRow("r9", 2, false), gridRow("n0", 3, false, "added")];

const grid = (editor?: GridEditor) => (
  <ResultsGrid
    columns={columns}
    measured={rows.map((r) => [...r.cells])}
    rows={rows}
    kinds={["number", "number", "mono"]}
    query=""
    marks={["primary", "foreign", null]}
    editor={editor}
  />
);

const renderEditable = (extra: Partial<GridEditor> = {}) => {
  const editor = {
    columnEditable: [true, true, true],
    nullable: [false, false, false],
    blocked: null,
    selected: new Set<string>(),
    onSelect: vi.fn(),
    onSet: vi.fn(),
    onUndo: vi.fn(),
    onPaste: vi.fn(),
    onCopy: vi.fn(),
    onInspect: vi.fn(),
    rowMenu: vi.fn(() => [{ label: "Inspect row", onClick: () => {} }]),
    ...extra,
  };
  render(grid(editor));
  return editor;
};
const cellAt = (row: number, col: number) => screen.getAllByRole("row")[row].children[col + 1] as HTMLElement;
const chord = (key: string) => ({ key, ctrlKey: true });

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

test("Ctrl+V on the grid pastes at the active cell", () => {
  const editor = renderEditable();
  fireEvent.click(cellAt(1, 1));
  expect(fireEvent.keyDown(screen.getByRole("grid"), chord("v"))).toBe(false);
  expect(editor.onPaste).toHaveBeenCalledWith({ row: "r9", col: 1 });
});

test("a paste with no active cell asks for one", () => {
  const editor = renderEditable();
  fireEvent.keyDown(screen.getByRole("grid"), chord("v"));
  expect(editor.onPaste).not.toHaveBeenCalled();
  screen.getByText("database.workspace.paste.pickCell");
});

test("a paste into a cell editor is left to the input", async () => {
  const editor = renderEditable();
  fireEvent.doubleClick(cellAt(1, 1));
  const input = await screen.findByRole("textbox", { name: "database.workspace.edit.cellLabel" });
  expect(fireEvent.keyDown(input, chord("v"))).toBe(true);
  expect(editor.onPaste).not.toHaveBeenCalled();
});

test("Ctrl+C copies the selected rows in grid order", () => {
  const editor = renderEditable({ selected: new Set(["r9", "r4"]) });
  expect(fireEvent.keyDown(screen.getByRole("grid"), chord("c"))).toBe(false);
  expect(editor.onCopy).toHaveBeenCalledWith(["r4", "r9"]);
});

test("Ctrl+C with nothing chosen leaves the browser's copy", () => {
  const editor = renderEditable();
  expect(fireEvent.keyDown(screen.getByRole("grid"), chord("c"))).toBe(true);
  expect(editor.onCopy).not.toHaveBeenCalled();
});

test("Space opens the inspector", () => {
  const editor = renderEditable();
  fireEvent.click(cellAt(0, 0));
  fireEvent.keyDown(screen.getByRole("grid"), { key: " " });
  expect(editor.onInspect).toHaveBeenCalledTimes(1);
});

test("right-click selects the row and opens its menu", () => {
  const editor = renderEditable();
  fireEvent.contextMenu(cellAt(1, 1));
  expect(editor.onSelect).toHaveBeenCalledWith(new Set(["r9"]));
  expect(editor.rowMenu).toHaveBeenCalledWith(["r9"], { row: "r9", col: 1 });
  screen.getByText("Inspect row");
});

test("without an editor, right-click keeps the browser menu", () => {
  render(grid());
  expect(fireEvent.contextMenu(cellAt(1, 1))).toBe(true);
});
