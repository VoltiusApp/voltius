import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { TableDetails } from "@/lib/database/types";

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key) }),
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

const details: TableDetails = {
  ref: { schema: "public", name: "people", kind: "table" },
  columns: [
    { name: "id", type: "integer", nullable: false, defaultValue: null, comment: null, collation: null, primaryKeyOrdinal: 1, writable: true, autoIncrement: false },
    { name: "name", type: "text", nullable: true, defaultValue: null, comment: null, collation: null, primaryKeyOrdinal: 0, writable: true, autoIncrement: false },
  ],
  primaryKey: ["id"], indexes: [], foreignKeys: [], referencedBy: [], constraints: [], triggers: [], comment: null,
};

vi.mock("@/stores/databaseCatalogStore", () => ({
  useTableDetails: () => ({ status: "ready", data: details, reload: () => undefined }),
  useSchemas: () => ({ status: "ready", data: [{ name: "public", isDefault: true }], reload: () => undefined }),
  useObjects: () => ({ status: "ready", data: [], reload: () => undefined }),
  invalidateCatalog: vi.fn(),
}));
vi.mock("@/lib/database/catalog", () => ({
  tableInfoFromDetails: (d: TableDetails) => ({
    schema: d.ref.schema, name: d.ref.name,
    columns: d.columns.map((c) => ({ name: c.name, type: c.type, writable: c.writable })),
    primaryKey: [0],
  }),
}));
vi.mock("@/lib/database/transfer", () => ({
  parseImportFile: (_name: string, text: string) => {
    const [header, ...rows] = text.trim().split("\n").map((line) => line.split(","));
    return { header, rows };
  },
  guessMapping: (header: string[]) => header.map((_, i) => ({ source: i, target: i })),
  importEdits: (data: { rows: string[][] }, _table: unknown, mapping: { source: number; target: number }[]) =>
    data.rows.map((row) => {
      if (row[0] === "x") throw new Error("invalid integer: x");
      return { kind: "insert", values: new Map(mapping.map((m) => [m.target, m.target === 0 ? BigInt(row[m.source]) : row[m.source]])) };
    }),
}));
vi.mock("@/lib/database/metadata", () => ({
  qualifiedName: () => '"public"."people"',
  tableActionStatements: () => ['TRUNCATE TABLE "public"."people"'],
}));
vi.mock("@/lib/database/sqlText", () => ({
  analyzeSql: () => ({ readOnly: false, dangerous: [], kinds: ["INSERT"] }),
}));
vi.mock("@/lib/database/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/database/client")>()),
  applyEdits: vi.fn(async () => undefined),
  query: vi.fn(async () => []),
}));

import { applyEdits } from "@/lib/database/client";
import { findSession, useDatabaseWorkbench, type ToolTab } from "@/stores/databaseWorkbenchStore";
import { ImportWizard } from "./ImportWizard";

const tab: ToolTab = {
  id: "tool-import", kind: "tool", tool: "import", title: "Import",
  params: { object: { schema: "public", name: "people", kind: "table" } },
};

function openSession() {
  useDatabaseWorkbench.getState().addSession(
    { id: "s1", name: "crm", engine: "postgresql", writable: true, database: "crm", serverVersion: "PostgreSQL 16" },
    { environment: "" },
  );
  return findSession("s1")!;
}

function pick(name: string, content: string) {
  const file = new File([content], name, { type: "text/csv" });
  fireEvent.change(screen.getByTestId("import-file-input"), { target: { files: [file] } });
}

const next = () => fireEvent.click(screen.getByText("database.tools.common.next"));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  // jsdom's File has no text() in every version.
  if (!File.prototype.text)
    File.prototype.text = function text(this: File) {
      return new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsText(this);
      });
    };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useDatabaseWorkbench.setState({ sessions: [], activeSessionId: "" });
});

describe("ImportWizard", () => {
  it("starts at the file step when the table is preset and refuses unsupported files", async () => {
    render(<ImportWizard session={openSession()} tab={tab} active />);
    expect(screen.getByText("database.tools.import.dropHint")).toBeTruthy();
    expect((screen.getByText("database.tools.common.next").closest("button") as HTMLButtonElement).disabled).toBe(true);
    pick("people.xlsx", "id,name");
    expect(await screen.findByText(/database\.tools\.import\.unsupportedFile/)).toBeTruthy();
  });

  it("walks file → mapping → options → preview and imports in batches", async () => {
    render(<ImportWizard session={openSession()} tab={tab} active />);
    pick("people.csv", "id,name\n1,Ada\n2,Grace\n");
    expect(await screen.findByText(/database\.tools\.import\.parsed/)).toBeTruthy();

    next();
    const mapping = screen.getByRole("table", { name: "database.tools.import.mapping" });
    expect(within(mapping).getByText("id")).toBeTruthy();
    expect(within(mapping).getByText("Ada")).toBeTruthy();

    next();
    expect(screen.getByText("database.tools.import.nullValue")).toBeTruthy();

    next();
    const preview = screen.getByRole("grid", { name: "database.tools.import.preview" });
    expect(within(preview).getByText("Grace")).toBeTruthy();

    fireEvent.click(screen.getByText('database.tools.import.importRows {"count":2}'));
    expect(await screen.findByText("database.tools.import.summaryDone")).toBeTruthy();
    expect(applyEdits).toHaveBeenCalledTimes(1);
    const [, table, edits] = vi.mocked(applyEdits).mock.calls[0];
    expect(table).toMatchObject({ schema: "public", name: "people" });
    expect(edits).toHaveLength(2);
  });

  it("blocks the import when the preview cannot convert a row", async () => {
    render(<ImportWizard session={openSession()} tab={tab} active />);
    pick("people.csv", "id,name\nx,Bad\n");
    await screen.findByText(/database\.tools\.import\.parsed/);
    next();
    next();
    next();
    expect(screen.getByText("invalid integer: x")).toBeTruthy();
    const importButton = screen.getByText('database.tools.import.importRows {"count":1}').closest("button") as HTMLButtonElement;
    expect(importButton.disabled).toBe(true);
  });

  it("asks for confirmation before truncating", async () => {
    render(<ImportWizard session={openSession()} tab={tab} active />);
    pick("people.csv", "id,name\n1,Ada\n");
    await screen.findByText(/database\.tools\.import\.parsed/);
    next();
    next();
    fireEvent.click(screen.getByRole("checkbox", { name: /database\.tools\.import\.truncate/ }));
    next();
    fireEvent.click(screen.getByText('database.tools.import.importRows {"count":1}'));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/database\.tools\.import\.confirmTruncate/)).toBeTruthy();
    expect(applyEdits).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByText("database.tools.import.start"));
    await waitFor(() => expect(applyEdits).toHaveBeenCalledTimes(1));
  });
});
