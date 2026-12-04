// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: { n?: string }) => (o?.n ? `${k} ${o.n}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({
  Icon: ({ icon, role, "aria-label": label }: { icon: string; role?: string; "aria-label"?: string }) => <i data-icon={icon} role={role} aria-label={label} />,
}));
const whole = vi.hoisted(() => vi.fn<(key: string) => Promise<string | null>>());
vi.mock("./tableScroll", async (importOriginal) => ({ ...(await importOriginal<typeof import("./tableScroll")>()), useWholeRow: () => whole }));

import type { DbValue } from "@/services/database";
import type { DbQueryTab } from "@/stores/databaseStore";
import type { GridRow } from "@/lib/database/editing";
import { RowInspector } from "./RowInspector";
import type { ResultEditing } from "./useResultEditing";

afterEach(() => {
  cleanup();
  whole.mockReset();
});

const columns = [{ name: "id", type_name: "int4" }, { name: "total", type_name: "numeric" }, { name: "note", type_name: "text" }];
const gridRow = (key: string, note: DbValue, state: GridRow["state"] = "clean"): GridRow => {
  const cells: DbValue[] = [{ t: "int", v: 1 }, { t: "int", v: 9 }, note];
  return { key, cells, original: key.startsWith("n") ? [] : cells, state, edited: new Set(), unset: new Set() };
};
const r4 = gridRow("r4", { t: "text", v: "four" });
const r9 = gridRow("r9", { t: "text", v: "nine" });

const setup = (blocked: string | null = null) => {
  const editing = {
    blocked,
    rows: [r4, r9],
    cells: { columnEditable: [true, true, true], nullable: [false, true, true], blocked },
    setCells: vi.fn(),
    dispatch: vi.fn(),
  } as unknown as ResultEditing;
  const onHint = vi.fn();
  const onClose = vi.fn();
  const view = (row: GridRow | null, tab = {} as DbQueryTab) => (
    <RowInspector sessionId="s" tab={tab} row={row} columns={columns} editing={editing} onHint={onHint} onClose={onClose} />
  );
  return { editing, onHint, onClose, view };
};
const fields = () => screen.getAllByRole("textbox") as HTMLTextAreaElement[];

test("titles a result row by its place in the result", () => {
  const { view } = setup();
  render(view(r9));
  expect(screen.getByRole("heading").textContent).toBe("database.workspace.inspector.title 10");
  expect(fields().map((f) => f.value)).toEqual(["1", "9", "nine"]);
});

test("a new row is titled as one, and a deleted row says so", () => {
  const { view } = setup();
  const { rerender } = render(view(gridRow("n0", { t: "text", v: "x" }, "added")));
  expect(screen.getByRole("heading").textContent).toBe("database.workspace.edit.newRow");
  rerender(view(gridRow("r9", { t: "text", v: "nine" }, "deleted")));
  expect(screen.getByText("database.workspace.inspector.deleted")).toBeTruthy();
  expect(screen.getByRole("button", { name: "database.workspace.edit.restoreRow" })).toBeTruthy();
});

test("with no active row, says to select one", () => {
  const { view } = setup();
  render(view(null));
  expect(screen.getByText("database.workspace.inspector.empty")).toBeTruthy();
  expect(screen.queryAllByRole("textbox")).toHaveLength(0);
});

test("a field typed into and blurred stages a set on that row", () => {
  const { editing, view } = setup();
  render(view(r9));
  fireEvent.change(fields()[2], { target: { value: "b" } });
  expect(editing.setCells).not.toHaveBeenCalled();
  fireEvent.blur(fields()[2]);
  expect(editing.setCells).toHaveBeenCalledExactlyOnceWith(r9, { 2: "b" });
});

test("a field typed into r9 still lands on r9 when the row changes to r4 before blur", () => {
  const { editing, view } = setup();
  const { rerender } = render(view(r9));
  fireEvent.change(fields()[2], { target: { value: "b" } });
  rerender(view(r4));
  expect(editing.setCells).toHaveBeenCalledExactlyOnceWith(r9, { 2: "b" });
  expect(fields()[2].value).toBe("four");
  fireEvent.blur(fields()[2]);
  expect(editing.setCells).toHaveBeenCalledTimes(1);
});

test("a draft typed into a result that is then replaced is dropped, not staged", () => {
  const { editing, view } = setup();
  const loaded = { result: { columns: [...columns], rows: [] } } as unknown as DbQueryTab;
  const { rerender } = render(view(r9, loaded));
  fireEvent.change(fields()[2], { target: { value: "b" } });
  rerender(view(r9, { result: { ...loaded.result, rows: [[]] } } as unknown as DbQueryTab));
  expect(fields()[2].value).toBe("b");
  rerender(view(r9, { result: { columns: [...columns], rows: [] } } as unknown as DbQueryTab));
  expect(fields()[2].value).toBe("nine");
  fireEvent.blur(fields()[2]);
  expect(editing.setCells).not.toHaveBeenCalled();
});

test("Esc in a field drops its draft without staging, and a second Esc closes the panel", () => {
  const { editing, onClose, view } = setup();
  render(view(r9));
  fireEvent.change(fields()[2], { target: { value: "b" } });
  fields()[2].focus();
  fireEvent.keyDown(fields()[2], { key: "Escape" });
  expect(fields()[2].value).toBe("nine");
  expect(editing.setCells).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  const panel = document.querySelector("[data-db-inspector]");
  expect(document.activeElement).toBe(panel);
  fireEvent.keyDown(panel!, { key: "Escape" });
  expect(onClose).toHaveBeenCalledOnce();
});

test("Esc elsewhere in the panel closes it", () => {
  const { onClose, view } = setup();
  render(view(r9));
  fireEvent.keyDown(screen.getByRole("button", { name: "database.workspace.edit.deleteRow" }), { key: "Escape" });
  expect(onClose).toHaveBeenCalledOnce();
});

test("turning NULL on stages right away", () => {
  const { editing, view } = setup();
  render(view(r9));
  fireEvent.click(screen.getAllByRole("button", { name: "database.workspace.results.null" })[2]);
  expect(editing.setCells).toHaveBeenCalledExactlyOnceWith(r9, { 2: null });
});

test("turning NULL off empties and focuses the field, staging only on commit", () => {
  const { editing, view } = setup();
  render(view(gridRow("r9", { t: "null" })));
  fireEvent.click(screen.getAllByRole("button", { name: "database.workspace.results.null" })[2]);
  expect(editing.setCells).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(fields()[2]);
  expect(fields()[2].value).toBe("");
  fireEvent.keyDown(fields()[2], { key: "Enter" });
  expect(editing.setCells).toHaveBeenCalledExactlyOnceWith(r9, { 2: "" });
});

test("Delete row toggles the shown row's delete", () => {
  const { editing, view } = setup();
  render(view(r9));
  fireEvent.click(screen.getByRole("button", { name: "database.workspace.edit.deleteRow" }));
  expect(editing.dispatch).toHaveBeenCalledWith({ type: "toggleDelete", rows: ["r9"] });
});

test("a read-only result shows why, with its fields and Delete greyed out", () => {
  const { editing, view } = setup("Editing is off: this connection is read-only");
  render(view(r9));
  expect(screen.getByText("Editing is off: this connection is read-only")).toBeTruthy();
  expect(fields().every((f) => f.disabled)).toBe(true);
  const del = screen.getByRole("button", { name: "database.workspace.edit.deleteRow" });
  expect(del.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(del);
  expect(editing.dispatch).not.toHaveBeenCalled();
});

test("a row with a preview value loads it whole once and shows why when it can't", async () => {
  whole.mockResolvedValue("database.table.previewsKept");
  const { onHint, view } = setup();
  const preview = gridRow("r9", { t: "text_preview", v: { len: 5000, text: "abc" } });
  const { rerender } = render(view(preview));
  rerender(view({ ...preview }));
  await waitFor(() => expect(onHint).toHaveBeenCalledWith("database.table.previewsKept"));
  expect(whole).toHaveBeenCalledExactlyOnceWith("r9");
});

test("a row without previews loads nothing", () => {
  const { view } = setup();
  render(view(r9));
  expect(whole).not.toHaveBeenCalled();
});
