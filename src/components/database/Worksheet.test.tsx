// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Worksheet } from "./Worksheet";
const h = vi.hoisted(() => ({
  query: vi.fn(),
  transaction: vi.fn(),
  apply: vi.fn(),
  script: vi.fn(),
}));
vi.mock("@/lib/database/client", () => ({
  query: h.query,
  transaction: h.transaction,
  applyEdits: h.apply,
  runScript: h.script,
}));
vi.mock("@/lib/database/files", () => ({
  displayCell: (v: unknown) => String(v),
  exportTable: vi.fn(),
  exportResult: vi.fn(),
  saveSqlFile: vi.fn(),
}));
vi.mock("@uiw/react-codemirror", () => ({
  default: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (s: string) => void;
  }) => (
    <textarea
      aria-label="SQL text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));
const result = (columns: string[], rows: unknown[][]) => [
  { columns, rows, affected: null, truncated: false },
];
const session = {
  id: "test",
  name: "orders",
  engine: "sqlite",
  writable: false,
} as const;
beforeEach(() => {
  vi.resetAllMocks();
  h.query.mockImplementation(async (_id, { sql }) => {
    if (sql.includes("sqlite_schema"))
      return result(
        ["schema", "name", "type", "editable"],
        [["main", "orders", "table", 1n]],
      );
    if (sql.includes("pragma_table_xinfo"))
      return result(
        [],
        [
          ["id", "INTEGER", 1n, 1n],
          ["name", "TEXT", 1n, 0n],
        ],
      );
    if (sql.includes('FROM "main"."orders"'))
      return result(["id", "name"], [[123n, "Ada"]]);
    return result(["value"], [[9n]]);
  });
});
afterEach(cleanup);
test("browse a real catalog shape, preserve read-only mode and run worksheet SQL", async () => {
  render(<Worksheet session={session} close={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "main.orders" }));
  await screen.findByText("Ada");
  expect(screen.queryByText("Insert row")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "SQL editor" }));
  fireEvent.change(screen.getByLabelText("SQL text"), {
    target: { value: "SELECT 9" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Run selection or query" }),
  );
  await screen.findByText("9");
  expect(h.query).toHaveBeenCalledWith("test", {
    sql: "SELECT 9",
    parameters: [],
  });
});
test("a row deletion requires explicit confirmation and uses the original row", async () => {
  render(
    <Worksheet session={{ ...session, writable: true }} close={vi.fn()} />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "main.orders" }));
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.click(screen.getByRole("button", { name: /^Delete row/ }));
  expect(h.apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm deletion" }));
  await screen.findByRole("button", { name: "Insert row" });
  expect(h.apply).toHaveBeenCalledWith(
    expect.objectContaining({ id: "test" }),
    expect.objectContaining({ name: "orders" }),
    [{ kind: "delete", original: [123n, "Ada"] }],
  );
});
