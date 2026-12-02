import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ query: vi.fn(), storeGet: vi.fn(), storeSet: vi.fn() }));
vi.mock("@/lib/database/client", () => ({
  query: h.query,
  transaction: vi.fn(),
  cancel: vi.fn(),
  applyEdits: vi.fn(),
  storeGet: h.storeGet,
  storeSet: h.storeSet,
  DEFAULT_MAX_ROWS: 500,
  MAX_ROWS_LIMIT: 10_000,
}));
vi.mock("@/lib/database/sqlText", () => ({
  analyzeSql: (_engine: string, sql: string) => ({
    readOnly: /^\s*select/i.test(sql),
    dangerous: [],
    kinds: [sql.trim().split(/\s+/)[0].toUpperCase()],
  }),
  parameterNames: () => [],
  bindParameters: vi.fn(),
  splitStatements: (_engine: string, sql: string) => [{ from: 0, to: sql.length, text: sql }],
  statementAt: (_engine: string, sql: string) => ({ from: 0, to: sql.length, text: sql }),
  errorOffset: () => null,
  formatSql: (_engine: string, sql: string) => sql,
  explainStatements: vi.fn(),
}));
vi.mock("@/stores/databaseCatalogStore", () => ({
  useAllColumns: () => ({ status: "idle", reload: vi.fn() }),
  useSchemas: () => ({ status: "idle", reload: vi.fn() }),
  fetchAllColumns: () => Promise.resolve({ "public.t": ["id"] }),
  fetchSchemas: () => Promise.resolve([{ name: "public", isDefault: true }]),
  fetchTableDetails: () => Promise.reject(new Error("no table")),
  invalidateCatalog: vi.fn(),
}));
vi.mock("@/lib/database/files", () => ({ exportTable: vi.fn(), saveExport: vi.fn() }));
vi.mock("@/services/sftp", () => ({ fsReadFile: vi.fn(), fsWriteFile: vi.fn() }));
vi.mock("@/services/systemDialog", () => ({ openSystemDialog: vi.fn(), saveSystemDialog: vi.fn() }));
vi.mock("@uiw/react-codemirror", () => ({
  default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea aria-label="SQL" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock("@/components/database/grid/DataGrid", () => ({
  DataGrid: ({ columns, rows }: { columns: { name: string }[]; rows: unknown[][] }) => (
    <table role="grid">
      <thead>
        <tr>{columns.map((c) => <th key={c.name}>{c.name}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={i}>{row.map((cell, j) => <td key={j}>{String(cell)}</td>)}</tr>
        ))}
      </tbody>
    </table>
  ),
}));

import "@/i18n";
import { useDatabaseWorkbench, type QueryTab, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { QueryTabView } from "./QueryTabView";

function mount(sql = "") {
  useDatabaseWorkbench.setState({ sessions: [], activeSessionId: "" });
  useDatabaseWorkbench.getState().addSession(
    { id: "s1", name: "shop", engine: "postgresql", writable: true, database: "shop", serverVersion: "16", saved: { scope: "vault", id: "p1" } },
    { environment: "development" },
  );
  const session = useDatabaseWorkbench.getState().sessions[0] as WorkbenchSession;
  const tab = { ...(session.tabs[0] as QueryTab), sql };
  return render(<QueryTabView session={session} tab={tab} />);
}

beforeEach(() => {
  h.query.mockReset();
  h.storeGet.mockReset().mockResolvedValue(null);
  h.storeSet.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("QueryTabView", () => {
  it("renders the toolbar, editor and empty result hint", () => {
    mount();
    expect(screen.getByRole("toolbar", { name: "Query toolbar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Run statement at cursor or selection" }).getAttribute("title")).toMatch(
      /\(Ctrl\+Enter\)$/,
    );
    expect(screen.getByLabelText("SQL")).toBeTruthy();
    expect(screen.getByText(/runs the statement at the cursor/)).toBeTruthy();
  });

  it("runs the statement and shows a result tab with the rows", async () => {
    h.query.mockResolvedValue([{ columns: ["id", "name"], rows: [[1n, "a"], [2n, "b"]], affected: null, truncated: false }]);
    mount("SELECT id, name FROM t");
    fireEvent.click(screen.getByRole("button", { name: "Run statement at cursor or selection" }));
    expect(await screen.findByRole("tab", { name: /Result 1 · 2 rows/ })).toBeTruthy();
    expect(screen.getByRole("grid")).toBeTruthy();
    expect(screen.getByText("b")).toBeTruthy();
    expect(h.query).toHaveBeenCalledWith("s1", { sql: "SELECT id, name FROM t", parameters: [] }, { maxRows: 500 });
    await waitFor(() => expect(h.storeSet).toHaveBeenCalledWith("vault", "history", expect.stringContaining("SELECT id, name FROM t")), {
      timeout: 2000,
    });
  });

  it("shows errors in the Messages tab", async () => {
    h.query.mockRejectedValue(new Error('relation "t" does not exist'));
    mount("SELECT * FROM t");
    fireEvent.keyDown(screen.getByRole("toolbar", { name: "Query toolbar" }), { key: "Enter", ctrlKey: true });
    expect(await screen.findByText('relation "t" does not exist')).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Messages/ }).getAttribute("aria-selected")).toBe("true");
  });

  it("lists executed statements in the history panel", async () => {
    h.query.mockResolvedValue([{ columns: ["n"], rows: [[42n]], affected: null, truncated: false }]);
    mount("SELECT 42 AS n");
    fireEvent.click(screen.getByRole("button", { name: "Run statement at cursor or selection" }));
    await screen.findByRole("tab", { name: /Result 1 · 1 row/ });
    fireEvent.click(screen.getByRole("button", { name: "Query history" }));
    const panel = await screen.findByRole("complementary", { name: "History" });
    expect(panel.textContent).toContain("SELECT 42 AS n");
    fireEvent.click(screen.getByRole("button", { name: "Query history" }));
    expect(screen.queryByRole("complementary", { name: "History" })).toBeNull();
  });
});
