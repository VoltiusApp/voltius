import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PendingChanges } from "@/components/database/grid/pendingChanges";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@iconify/react", () => ({ Icon: () => <span /> }));
vi.mock("@/i18n", () => ({ default: { t: (key: string) => key, language: "en" } }));
vi.mock("@/lib/database/client", () => ({
  query: vi.fn(),
  transaction: vi.fn(),
  cancel: vi.fn(),
  applyEdits: vi.fn(),
  MAX_ROWS_LIMIT: 10_000,
}));
vi.mock("./useEditableResult", () => ({
  useEditableResult: () => ({
    status: "editable",
    table: { schema: "public", name: "orders", columns: [], key: [0] },
    columns: [
      { name: "id", type: "bigint", writable: false },
      { name: "total", type: "integer", writable: true },
    ],
  }),
}));
vi.mock("./ExportMenu", () => ({ ExportMenu: () => null }));
vi.mock("@/components/database/grid/DataGrid", async () => {
  const { setCell } = await import("@/components/database/grid/pendingChanges");
  return {
    DataGrid: ({ changes, onChangesChange }: { changes: PendingChanges; onChangesChange: (next: PendingChanges) => void }) => (
      <button type="button" onClick={() => onChangesChange(setCell(changes, [[1, 10]], 0, 1, 99))}>edit</button>
    ),
  };
});

import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { ResultGrid } from "./ResultGrid";
import type { ExecutedResult } from "./executedResult";
import { hasUnsavedChanges, hasUnsavedResults } from "../table/unsavedRegistry";

const set = { columns: ["id", "total"], rows: [[1, 10]], affected: null, truncated: false };
const result: ExecutedResult = {
  id: "r1",
  statement: "SELECT id, total FROM orders",
  bound: { sql: "SELECT id, total FROM orders", parameters: [] },
  sets: [set],
  elapsedMs: 3,
  maxRows: 500,
  readOnly: true,
  kind: "query",
  at: 0,
};
const session = { id: "s1", engine: "postgresql", writable: true, database: "shop", transaction: { mode: "auto", open: false, statements: 0 } } as unknown as WorkbenchSession;

function grid() {
  return <ResultGrid session={session} tabId="q1" gridKey="r1:0" result={result} set={set} index={1} running={false} />;
}

afterEach(cleanup);

describe("ResultGrid", () => {
  test("pending edits mark the query tab unsaved until they are discarded", () => {
    render(grid());
    expect(hasUnsavedResults("q1")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "edit" }));
    expect(hasUnsavedResults("q1")).toBe(true);
    expect(hasUnsavedChanges("q1")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "database.results.grid.discard" }));
    expect(hasUnsavedResults("q1")).toBe(false);
  });

  test("unmounting the grid (results replaced, tab closed) clears its marker", () => {
    const view = render(grid());
    fireEvent.click(screen.getByRole("button", { name: "edit" }));
    expect(hasUnsavedResults("q1")).toBe(true);
    view.unmount();
    expect(hasUnsavedResults("q1")).toBe(false);
  });
});
