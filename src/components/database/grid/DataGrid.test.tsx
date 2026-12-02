import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode, useState } from "react";
import i18n from "@/i18n";
import type { Cell, SortKey } from "@/lib/database/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
const clipboard = vi.hoisted(() => ({ text: "", writes: [] as string[] }));
vi.mock("@/utils/clipboard", () => ({
  writeClipboard: vi.fn(async (text: string) => void clipboard.writes.push(text)),
  readClipboard: vi.fn(async () => clipboard.text),
}));
const { DataGrid } = await import("./DataGrid");
const { emptyChanges, valueAt, rowStatus } = await import("./pendingChanges");
import type { DataGridHandle } from "./DataGrid";
import type { PendingChanges } from "./pendingChanges";
import type { GridColumn } from "./types";

const columns: GridColumn[] = [
  { name: "id", type: "integer", writable: false, primaryKeyOrdinal: 1 },
  { name: "name", type: "varchar(50)", writable: true },
  { name: "active", type: "boolean", writable: true },
];
const rows: Cell[][] = [
  [1n, "alice", "t"],
  [2n, "bob", "f"],
];

function Harness(props: {
  editable?: boolean;
  onChange?: (next: PendingChanges) => void;
  onSortChange?: (sort: SortKey[]) => void;
  sort?: SortKey[];
  initial?: PendingChanges;
}) {
  const [changes, setChanges] = useState<PendingChanges>(props.initial ?? emptyChanges());
  return (
    <div style={{ height: 400 }}>
      <DataGrid
        columns={columns}
        rows={rows}
        editable={props.editable ?? true}
        changes={changes}
        onChangesChange={(next) => {
          props.onChange?.(next);
          setChanges(next);
        }}
        sort={props.sort}
        onSortChange={props.onSortChange}
        engine="postgresql"
        table={{ schema: "public", name: "people" }}
      />
    </div>
  );
}

const grid = () => screen.getByRole("grid");
const cellOf = (text: string) => screen.getByText(text).closest('[role="gridcell"]') as HTMLElement;
const lastChange = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls[spy.mock.calls.length - 1][0] as PendingChanges;

beforeAll(async () => {
  await i18n.changeLanguage("en");
});
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
  clipboard.writes = [];
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("DataGrid", () => {
  it("renders headers with type subtitles, values and row numbers", () => {
    render(<Harness />);
    const header = screen.getByText("name").closest('[role="columnheader"]') as HTMLElement;
    expect(within(header).getByText("varchar(50)")).toBeTruthy();
    expect(cellOf("alice")).toBeTruthy();
    expect(screen.getAllByRole("rowheader").map((h) => h.textContent)).toEqual(["1", "2"]);
    expect(grid().getAttribute("aria-readonly")).toBe("false");
  });

  it("edits a cell: double-click opens the editor and Enter commits and moves down", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.mouseDown(cellOf("alice"));
    fireEvent.doubleClick(cellOf("alice"));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    expect(input.value).toBe("alice");
    fireEvent.change(input, { target: { value: "alicia" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(valueAt(lastChange(onChange), rows, 0, 1)).toBe("alicia");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(cellOf("alicia").getAttribute("aria-selected")).toBe("false");
    expect(cellOf("bob").getAttribute("aria-selected")).toBe("true");
  });

  it("keeps the editor open under StrictMode (effects run twice)", () => {
    const onChange = vi.fn();
    render(
      <StrictMode>
        <Harness onChange={onChange} />
      </StrictMode>,
    );
    fireEvent.doubleClick(cellOf("alice"));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "al" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(valueAt(lastChange(onChange), rows, 0, 1)).toBe("al");
  });

  it("committing an unchanged value records nothing", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.doubleClick(cellOf("alice"));
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("lets application shortcuts bubble out of an open editor", () => {
    const outer = vi.fn();
    window.addEventListener("keydown", outer);
    render(<Harness />);
    fireEvent.doubleClick(cellOf("alice"));
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "s", ctrlKey: true });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "ArrowLeft" });
    window.removeEventListener("keydown", outer);
    expect(outer.mock.calls.map(([e]) => (e as KeyboardEvent).key)).toEqual(["s"]);
  });

  it("Escape cancels the edit without changing anything", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.doubleClick(cellOf("bob"));
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "robert" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(cellOf("bob")).toBeTruthy();
  });

  it("a previous editor that commits late does not close a newer one", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.doubleClick(screen.getAllByText("✓")[0]);
    expect(screen.getByRole("radiogroup")).toBeTruthy();
    // Without a real blur the boolean editor only commits when it unmounts.
    fireEvent.doubleClick(cellOf("bob"));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    expect(input.value).toBe("bob");
    fireEvent.change(input, { target: { value: "bobby" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(valueAt(lastChange(onChange), rows, 1, 1)).toBe("bobby");
  });

  it("typing on a focused cell starts editing with the typed text", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.mouseDown(cellOf("bob"));
    fireEvent.keyDown(grid(), { key: "z" });
    const input = screen.getByRole("textbox") as HTMLInputElement;
    expect(input.value).toBe("z");
    fireEvent.keyDown(input, { key: "Tab" });
    expect(valueAt(lastChange(onChange), rows, 1, 1)).toBe("z");
  });

  it("blocks editing in read-only mode but still selects and copies", async () => {
    const onChange = vi.fn();
    render(<Harness editable={false} onChange={onChange} />);
    expect(grid().getAttribute("aria-readonly")).toBe("true");
    fireEvent.mouseDown(cellOf("alice"));
    fireEvent.doubleClick(cellOf("alice"));
    fireEvent.keyDown(grid(), { key: "x" });
    fireEvent.keyDown(grid(), { key: "Delete" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(grid(), { key: "c", ctrlKey: true });
    });
    expect(clipboard.writes).toEqual(["alice"]);
  });

  it("does not edit read-only columns", () => {
    render(<Harness />);
    const idCell = screen.getAllByRole("gridcell")[0];
    expect(idCell.textContent).toBe("1");
    fireEvent.doubleClick(idCell);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("header click sorts ascending, then descending; Shift+click adds a key", () => {
    const onSortChange = vi.fn();
    const { rerender } = render(<Harness onSortChange={onSortChange} />);
    const header = () => screen.getByText("name").closest('[role="columnheader"]') as HTMLElement;
    fireEvent.click(header());
    expect(onSortChange).toHaveBeenLastCalledWith([{ column: 1, descending: false }]);
    rerender(<Harness onSortChange={onSortChange} sort={[{ column: 1, descending: false }]} />);
    expect(header().getAttribute("aria-sort")).toBe("ascending");
    fireEvent.click(header());
    expect(onSortChange).toHaveBeenLastCalledWith([{ column: 1, descending: true }]);
    fireEvent.click(screen.getByText("id").closest('[role="columnheader"]') as HTMLElement, { shiftKey: true });
    expect(onSortChange).toHaveBeenLastCalledWith([
      { column: 1, descending: false },
      { column: 0, descending: false },
    ]);
  });

  it("Delete marks the selected row and Ctrl+Z undoes it", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.mouseDown(cellOf("bob"));
    fireEvent.keyDown(grid(), { key: "Delete" });
    expect(rowStatus(lastChange(onChange), rows, 1)).toBe("deleted");
    fireEvent.keyDown(grid(), { key: "z", ctrlKey: true });
    expect(rowStatus(lastChange(onChange), rows, 1)).toBe("clean");
  });

  it("inserts a row with Ctrl+N and shows DEFAULT for its cells", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.mouseDown(cellOf("alice"));
    fireEvent.keyDown(grid(), { key: "n", ctrlKey: true });
    expect(lastChange(onChange).inserted).toHaveLength(1);
    expect(screen.getByText("New")).toBeTruthy();
    expect(screen.getAllByText("DEFAULT").length).toBe(3);
  });

  it("toggles a boolean cell with Space", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.mouseDown(screen.getAllByText("✓")[0]);
    fireEvent.keyDown(grid(), { key: " " });
    expect(valueAt(lastChange(onChange), rows, 0, 2)).toBe("false");
  });

  it("highlights pending changes passed in by the parent", () => {
    const initial: PendingChanges = { ...emptyChanges(), updates: new Map([[1, new Map([[1, "bobby"]])]]) };
    render(<Harness initial={initial} />);
    expect(cellOf("bobby").className).toContain("bg-(--g-changed)");
  });

  it("virtualizes 10 000 × 50 cells in both directions", () => {
    const wide: GridColumn[] = Array.from({ length: 50 }, (_, i) => ({ name: "c" + i, type: "integer", writable: true }));
    const many: Cell[][] = Array.from({ length: 10_000 }, (_, r) => wide.map((_, c) => BigInt(r * 50 + c)));
    const started = performance.now();
    render(
      <DataGrid columns={wide} rows={many} editable changes={emptyChanges()} onChangesChange={() => {}} engine="postgresql" />,
    );
    const elapsed = performance.now() - started;
    const renderedRows = screen.getAllByRole("rowheader").length;
    expect(renderedRows).toBeGreaterThan(10);
    expect(renderedRows).toBeLessThan(80);
    expect(screen.getAllByRole("gridcell").length).toBeLessThan(renderedRows * 30);
    expect(grid().getAttribute("aria-rowcount")).toBe("10001");
    // Generous bound for slow CI machines; virtualization keeps this far below.
    expect(elapsed).toBeLessThan(3000);
  });

  it("offers an imperative handle for toolbars", async () => {
    const onChange = vi.fn();
    const handle = { current: null as DataGridHandle | null };
    render(
      <DataGrid
        ref={handle}
        columns={columns}
        rows={rows}
        editable
        changes={emptyChanges()}
        onChangesChange={onChange}
        engine="postgresql"
      />,
    );
    fireEvent.mouseDown(cellOf("alice"));
    fireEvent.mouseDown(cellOf("bob"), { shiftKey: true });
    expect(handle.current?.selectedRows()).toEqual([0, 1]);
    act(() => handle.current?.deleteSelectedRows());
    expect([...lastChange(onChange).deleted]).toEqual([0, 1]);
    act(() => handle.current?.insertRow());
    expect(lastChange(onChange).inserted).toHaveLength(1);
    await act(async () => handle.current?.copySelection());
    // The selection spans the "name" column of both rows.
    expect(clipboard.writes[0]).toBe("alice\nbob");
  });

  it("reports selected rows for toolbar actions", () => {
    const onRows = vi.fn();
    render(
      <DataGrid columns={columns} rows={rows} editable changes={emptyChanges()} onChangesChange={() => {}} engine="sqlite" onSelectedRowsChange={onRows} />,
    );
    fireEvent.mouseDown(cellOf("alice"));
    fireEvent.mouseDown(cellOf("bob"), { shiftKey: true });
    expect(onRows).toHaveBeenLastCalledWith([0, 1]);
  });

  it("opens the cell context menu with filter and row actions", () => {
    render(<Harness />);
    fireEvent.contextMenu(cellOf("alice"));
    expect(screen.getByText("Set NULL")).toBeTruthy();
    expect(screen.getByText("Delete row")).toBeTruthy();
  });
});
