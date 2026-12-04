// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ReactNode } from "react";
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

const saved = rows.slice(0, 2);
const grid = (editor?: GridEditor, shown = rows, footer?: ReactNode) => (
  <ResultsGrid
    columns={columns}
    measured={shown.map((r) => [...r.cells])}
    rows={shown}
    kinds={["number", "number", "mono"]}
    query=""
    marks={["primary", "foreign", null]}
    editor={editor}
    footer={footer}
  />
);

const editorWith = (extra: Partial<GridEditor> = {}) => ({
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
});
const renderEditable = (extra: Partial<GridEditor> = {}, shown = saved, footer?: ReactNode) => {
  const editor = editorWith(extra);
  render(grid(editor, shown, footer));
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

test("Ctrl+C with text selected in a cell leaves the browser's copy", () => {
  const editor = renderEditable();
  fireEvent.click(cellAt(0, 1));
  const range = document.createRange();
  range.selectNodeContents(cellAt(0, 1));
  window.getSelection()?.addRange(range);
  try {
    expect(fireEvent.keyDown(screen.getByRole("grid"), chord("c"))).toBe(true);
    expect(editor.onCopy).not.toHaveBeenCalled();
  } finally {
    window.getSelection()?.removeAllRanges();
  }
});

test("Space, Ctrl+V and Ctrl+C on a footer button keep the button's meaning", () => {
  const editor = renderEditable({}, saved, <button type="button">Retry</button>);
  fireEvent.click(cellAt(0, 0));
  const retry = screen.getByRole("button", { name: "Retry" });
  expect(fireEvent.keyDown(retry, { key: " " })).toBe(true);
  expect(fireEvent.keyDown(retry, chord("v"))).toBe(true);
  expect(fireEvent.keyDown(retry, chord("c"))).toBe(true);
  expect(editor.onInspect).not.toHaveBeenCalled();
  expect(editor.onPaste).not.toHaveBeenCalled();
  expect(editor.onCopy).not.toHaveBeenCalled();
});

test("with onHint, the grid's hints go there instead of its own pill", () => {
  const onHint = vi.fn();
  renderEditable({ onHint });
  fireEvent.keyDown(screen.getByRole("grid"), chord("v"));
  expect(onHint).toHaveBeenCalledWith("database.workspace.paste.pickCell");
  expect(screen.queryByText("database.workspace.paste.pickCell")).toBeNull();
});

test("a new row becomes active only when Add row asks for it", () => {
  const editor = editorWith();
  const { rerender } = render(grid(editor));
  expect(editor.onSelect).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole("grid"), chord("v"));
  expect(editor.onPaste).not.toHaveBeenCalled();
  rerender(grid({ ...editor, reveal: "n0" }));
  expect(editor.onSelect).toHaveBeenCalledExactlyOnceWith(new Set(["n0"]));
  fireEvent.keyDown(screen.getByRole("grid"), chord("v"));
  expect(editor.onPaste).toHaveBeenCalledWith({ row: "n0", col: 0 });
});

test("the same new row key is shown again after the caller clears it", () => {
  const editor = editorWith();
  const onRevealed = vi.fn();
  const { rerender } = render(grid({ ...editor, reveal: "n0", onRevealed }));
  rerender(grid({ ...editor, reveal: null, onRevealed }));
  rerender(grid({ ...editor, reveal: "n0", onRevealed }));
  expect(editor.onSelect).toHaveBeenCalledTimes(2);
  expect(onRevealed).toHaveBeenCalledTimes(2);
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
