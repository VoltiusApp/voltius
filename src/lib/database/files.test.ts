import { beforeEach, describe, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({
  invoke: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
  save: vi.fn(async (..._args: unknown[]): Promise<string | null> => "/tmp/out"),
}));
vi.mock("@/lib/invoke", () => ({ invoke: h.invoke }));
vi.mock("@/services/systemDialog", () => ({ saveSystemDialog: h.save }));

import {
  chooseTableExportPath,
  createChunkWriter,
  exportTable,
  exportTableTo,
  saveExport,
  saveSqlFile,
  writeFileBytes,
} from "./files";

const calls = (command: string) => h.invoke.mock.calls.filter(([c]) => c === command).map(([, args]) => args);

beforeEach(() => {
  h.invoke.mockReset();
  h.invoke.mockResolvedValue(undefined);
  h.save.mockReset();
  h.save.mockResolvedValue("/tmp/out");
});

describe("saveExport", () => {
  test("writes text exports through fs_write_file and returns the path", async () => {
    await expect(saveExport("csv", "a,b\r\n", "result-1.csv")).resolves.toBe("/tmp/out");
    expect(h.save).toHaveBeenCalledWith({ defaultPath: "result-1.csv", filters: [{ name: "CSV", extensions: ["csv"] }] });
    expect(calls("fs_write_file")).toEqual([{ path: "/tmp/out", content: "a,b\r\n" }]);
  });

  test("writes xlsx bytes as base64 through fs_write_bytes", async () => {
    await saveExport("xlsx", new Uint8Array([0, 255, 1]), "sheet");
    expect(h.save.mock.calls[0][0]).toMatchObject({ defaultPath: "sheet.xlsx" });
    expect(calls("fs_write_bytes")).toEqual([{ path: "/tmp/out", base64: "AP8B" }]);
  });

  test("returns null and writes nothing when the dialog is cancelled", async () => {
    h.save.mockResolvedValue(null);
    await expect(saveExport("markdown", "x", "notes.md")).resolves.toBeNull();
    expect(h.invoke).not.toHaveBeenCalled();
  });

  test("refuses binary content above the backend limit", async () => {
    await expect(writeFileBytes("/x", new Uint8Array(64 * 1024 * 1024 + 1))).rejects.toThrow(/64 MiB/);
  });
});

describe("createChunkWriter", () => {
  test("truncates on the first write, appends afterwards, keeps order", async () => {
    const writer = createChunkWriter("/dump.sql");
    void writer.write("a");
    void writer.write("");
    await writer.write("b");
    await writer.finish();
    expect(calls("fs_append_file")).toEqual([
      { path: "/dump.sql", content: "a", truncate: true },
      { path: "/dump.sql", content: "b", truncate: false },
    ]);
  });

  test("finish creates an empty file when nothing was written", async () => {
    await createChunkWriter("/empty.sql").finish();
    expect(calls("fs_append_file")).toEqual([{ path: "/empty.sql", content: "", truncate: true }]);
  });

  test("a failed write rejects every later write", async () => {
    h.invoke.mockRejectedValueOnce(new Error("disk full"));
    const writer = createChunkWriter("/x");
    await expect(writer.write("a")).rejects.toThrow("disk full");
    await expect(writer.write("b")).rejects.toThrow("disk full");
  });
});

describe("SQL files and table exports", () => {
  test("saveSqlFile returns the chosen path or null", async () => {
    await expect(saveSqlFile("SELECT 1", "report.sql")).resolves.toBe("/tmp/out");
    expect(calls("fs_write_file")).toEqual([{ path: "/tmp/out", content: "SELECT 1" }]);
    h.save.mockResolvedValue(null);
    await expect(saveSqlFile("x")).resolves.toBeNull();
  });

  test("table exports can choose the path before streaming", async () => {
    await expect(chooseTableExportPath("ndjson", "orders.ndjson")).resolves.toBe("/tmp/out");
    h.invoke.mockResolvedValue(42);
    await expect(exportTableTo("s1", "public", "orders", "/tmp/o.csv", "csv")).resolves.toBe(42);
    expect(calls("database_export_table")).toEqual([{ id: "s1", schema: "public", table: "orders", path: "/tmp/o.csv", format: "csv" }]);
    await expect(exportTable("s1", "public", "orders", "csv")).resolves.toBe(42);
    h.save.mockResolvedValue(null);
    await expect(exportTable("s1", "public", "orders", "csv")).resolves.toBeNull();
  });
});
