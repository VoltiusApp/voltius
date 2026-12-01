import { type Cell } from "./gridEdits";
import { type ResultSet, encode } from "./client";
import { invoke } from "@/lib/invoke";
import { saveSystemDialog } from "@/services/systemDialog";

export function displayCell(value: Cell): string {
  if (value === null) return "NULL";
  if (value instanceof Uint8Array)
    return Array.from(value, (b) => b.toString(16).padStart(2, "0")).join("");
  return String(value);
}

export async function exportResult(result: ResultSet, format: "csv" | "json") {
  const path = await saveSystemDialog({
    defaultPath: "results." + format,
    filters: [{ name: format.toUpperCase(), extensions: [format] }],
  });
  if (!path) return;
  const csv = (s: string) => {
    // Neutralize spreadsheet formulas, including formulas preceded by whitespace.
    const text = /^[\t\r\n]|^\s*[=+@-]/.test(s) ? "'" + s : s;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  const content =
    format === "json"
      ? JSON.stringify(
          {
            columns: result.columns,
            rows: result.rows.map((row) => row.map(encode)),
            truncated: result.truncated,
          },
          null,
          2,
        )
      : [
          result.columns.map(csv).join(","),
          ...result.rows.map((row) =>
            row
              .map((value) =>
                value === null
                  ? ""
                  : typeof value === "number" || typeof value === "bigint"
                    ? String(value)
                    : csv(displayCell(value)),
              )
              .join(","),
          ),
        ].join("\r\n");
  await invoke("fs_write_file", { path, content });
}

export async function saveSqlFile(content: string) {
  const path = await saveSystemDialog({
    defaultPath: "query.sql",
    filters: [{ name: "SQL", extensions: ["sql"] }],
  });
  if (path) await invoke("fs_write_file", { path, content });
}

export async function exportTable(
  id: string,
  schema: string,
  table: string,
  format: "csv" | "ndjson",
) {
  const path = await saveSystemDialog({
    defaultPath: "table." + format,
    filters: [{ name: format.toUpperCase(), extensions: [format] }],
  });
  if (!path) return null;
  return invoke<number>("database_export_table", {
    id,
    schema,
    table,
    path,
    format,
  });
}
