// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({
  Icon: ({ icon, role, "aria-label": label }: { icon: string; role?: string; "aria-label"?: string }) => <i data-icon={icon} role={role} aria-label={label} />,
}));

import type { DbValue } from "@/services/database";
import type { CellEdits, GridRow } from "@/lib/database/editing";
import { RowFields } from "./RowFields";
import type { ResultEditing } from "./useResultEditing";

afterEach(cleanup);

const columns = [{ name: "id", type_name: "int4" }, { name: "total", type_name: "numeric" }, { name: "note", type_name: "text" }];
const cells: DbValue[] = [{ t: "int", v: 1 }, { t: "int", v: 9 }, { t: "text", v: "a" }];
const row: GridRow = { key: "r1", cells, original: cells, state: "clean", edited: new Set(), unset: new Set() };
const editing = {
  blocked: null,
  cells: { columnEditable: [true, false, true], nullable: [false, true, true], blocked: null },
} as unknown as ResultEditing;
const shown = ["1", "9", "a"];

const renderFields = (extra: {
  draft?: CellEdits; onToggleNull?: (col: number, v: string | null) => void; onCommit?: (col: number) => void; onRevert?: (col: number) => void; touch?: boolean;
} = {}) => {
  const onChange = vi.fn();
  render(
    <RowFields row={row} columns={columns} editing={editing} marks={["primary", null, null]} draft={{}} onChange={onChange} touch={false} {...extra} />,
  );
  return { onChange, fields: screen.getAllByRole("textbox") };
};

test("renders a field per column with its type and key mark", () => {
  const { fields } = renderFields();
  expect(fields).toHaveLength(3);
  expect(fields.map((f) => (f as HTMLTextAreaElement).value)).toEqual(shown);
  for (const c of columns) expect(screen.getByText(c.type_name)).toBeTruthy();
  expect(screen.getByRole("img", { name: "database.table.kind.primary_key" })).toBeTruthy();
});

test("a generated column's field is disabled with its reason", () => {
  const { fields } = renderFields();
  expect((fields[1] as HTMLTextAreaElement).disabled).toBe(true);
  expect((fields[0] as HTMLTextAreaElement).disabled).toBe(false);
  expect(screen.getByText("database.workspace.edit.readOnlyColumn")).toBeTruthy();
});

test("typing then blur commits that column", () => {
  const onCommit = vi.fn();
  const { onChange, fields } = renderFields({ onCommit });
  fireEvent.change(fields[2], { target: { value: "b" } });
  expect(onChange).toHaveBeenCalledWith(2, "b");
  fireEvent.blur(fields[2]);
  expect(onCommit).toHaveBeenCalledWith(2);
});

test("Enter and Ctrl+Enter commit, Shift+Enter is left to type a newline", () => {
  const onCommit = vi.fn();
  const { fields } = renderFields({ onCommit });
  expect(fireEvent.keyDown(fields[0], { key: "Enter", shiftKey: true })).toBe(true);
  expect(onCommit).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(fields[0], { key: "Enter" })).toBe(false);
  expect(onCommit).toHaveBeenLastCalledWith(0);
  fireEvent.keyDown(fields[2], { key: "Enter", ctrlKey: true });
  expect(onCommit).toHaveBeenLastCalledWith(2);
  expect(onCommit).toHaveBeenCalledTimes(2);
});

test("a draft shows over the row's value", () => {
  const { fields } = renderFields({ draft: { 2: "typed" } });
  expect(fields.map((f) => (f as HTMLTextAreaElement).value)).toEqual(["1", "9", "typed"]);
});

test("Esc reverts the field without committing it", () => {
  const onCommit = vi.fn();
  const onRevert = vi.fn();
  const { fields } = renderFields({ onCommit, onRevert });
  fields[2].focus();
  fireEvent.keyDown(fields[2], { key: "Escape" });
  expect(onRevert).toHaveBeenCalledWith(2);
  expect(document.activeElement).not.toBe(fields[2]);
  expect(onCommit).not.toHaveBeenCalled();
});

test("without onCommit, fields stay drafts and Enter types a newline", () => {
  const onRevert = vi.fn();
  const { fields } = renderFields({ onRevert, touch: true });
  fields[2].focus();
  expect(fireEvent.keyDown(fields[2], { key: "Enter" })).toBe(true);
  fireEvent.keyDown(fields[2], { key: "Escape" });
  fireEvent.blur(fields[2]);
  expect(onRevert).not.toHaveBeenCalled();
});

test("the NULL toggle sets the column to null", () => {
  const { onChange } = renderFields();
  const toggles = screen.getAllByRole("button", { name: "database.workspace.results.null" });
  fireEvent.click(toggles[2]);
  expect(onChange).toHaveBeenCalledWith(2, null);
  fireEvent.click(toggles[0]);
  expect(onChange).toHaveBeenCalledTimes(1);
});

test("with onToggleNull, the NULL toggle goes there instead of onChange", () => {
  const onToggleNull = vi.fn();
  const { onChange } = renderFields({ onToggleNull });
  fireEvent.click(screen.getAllByRole("button", { name: "database.workspace.results.null" })[2]);
  expect(onToggleNull).toHaveBeenCalledWith(2, null);
  expect(onChange).not.toHaveBeenCalled();
});

test("turning NULL off focuses the field when it commits on its own, and only then", () => {
  const onCommit = vi.fn();
  const { onChange, fields } = renderFields({ onCommit, draft: { 2: null } });
  fireEvent.click(screen.getAllByRole("button", { name: "database.workspace.results.null" })[2]);
  expect(onChange).toHaveBeenCalledWith(2, "");
  expect(document.activeElement).toBe(fields[2]);
  expect(onCommit).not.toHaveBeenCalled();
  cleanup();
  const touch = renderFields({ draft: { 2: null }, touch: true });
  fireEvent.click(screen.getAllByRole("button", { name: "database.workspace.results.null" })[2]);
  expect(document.activeElement).not.toBe(touch.fields[2]);
});
