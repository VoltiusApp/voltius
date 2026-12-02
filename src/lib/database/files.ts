import { type Cell } from "./gridEdits";
import { type ResultSet, encode } from "./client";
import { extensionFor, serialize } from "./exporters";
import { base64, hex } from "./textCodec";
import type { ExportFormat } from "./types";
import { invoke } from "@/lib/invoke";
import { saveSystemDialog } from "@/services/systemDialog";

/** Backend limit of fs_write_bytes / fs_append_file per call (decoded bytes). */
const MAX_WRITE_BYTES = 64 * 1024 * 1024;
/** UTF-16 units per appended chunk: at most 3 UTF-8 bytes each, well under the limit. */
const APPEND_CHUNK_CHARS = 16 * 1024 * 1024;

export function displayCell(value: Cell): string {
  if (value === null) return "NULL";
  if (value instanceof Uint8Array) return hex(value);
  return String(value);
}

/** Save dialog filtered by the name's extension. Resolves null when cancelled. */
async function chooseSavePath(defaultName: string): Promise<string | null> {
  const dot = defaultName.lastIndexOf(".");
  const ext = dot > 0 ? defaultName.slice(dot + 1) : "";
  const path = await saveSystemDialog({
    defaultPath: defaultName,
    filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : [],
  });
  return path || null;
}

/** Writes binary content through the backend (base64 over IPC). */
export async function writeFileBytes(path: string, data: Uint8Array): Promise<void> {
  if (data.length > MAX_WRITE_BYTES) throw Error("The file is larger than 64 MiB");
  await invoke("fs_write_bytes", { path, base64: base64(data) });
}

/**
 * Asks where to save an export and writes it (text or xlsx bytes).
 * `defaultName` normally carries the extension; it is added when missing.
 * Resolves the saved path, or null when the user cancelled the dialog.
 */
export async function saveExport(
  format: ExportFormat,
  data: string | Uint8Array,
  defaultName: string,
): Promise<string | null> {
  const ext = "." + extensionFor(format);
  const name = defaultName.toLowerCase().endsWith(ext) ? defaultName : defaultName + ext;
  const path = await chooseSavePath(name);
  if (!path) return null;
  if (typeof data === "string") await invoke("fs_write_file", { path, content: data });
  else await writeFileBytes(path, data);
  return path;
}

/**
 * Sequential writer for large text files (dumps): the first write truncates,
 * later writes append. `finish` creates the file even when nothing was written.
 */
export function createChunkWriter(path: string): {
  write(text: string): Promise<void>;
  finish(): Promise<void>;
} {
  let started = false;
  let queue: Promise<void> = Promise.resolve();
  const append = async (text: string) => {
    let at = 0;
    do {
      let end = Math.min(text.length, at + APPEND_CHUNK_CHARS);
      // Keep surrogate pairs in one chunk.
      if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1])) end--;
      await invoke("fs_append_file", { path, content: text.slice(at, end), truncate: !started });
      started = true;
      at = end;
    } while (at < text.length);
  };
  const enqueue = (text: string) => {
    queue = queue.then(() => append(text));
    return queue;
  };
  return {
    write: (text) => (text ? enqueue(text) : queue),
    finish: () => (started ? queue : enqueue("")),
  };
}

/** @deprecated Old worksheet export; the workbench uses `serialize` + `saveExport`. */
export async function exportResult(result: ResultSet, format: "csv" | "json") {
  const path = await chooseSavePath("results." + format);
  if (!path) return;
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
      : // CSV ignores the engine.
        (serialize("csv", { columns: result.columns, rows: result.rows, engine: "postgresql" }) as string);
  await invoke("fs_write_file", { path, content });
}

/** Saves SQL text. Resolves the chosen path, or null when cancelled. */
export async function saveSqlFile(content: string, defaultName = "query.sql"): Promise<string | null> {
  const path = await chooseSavePath(defaultName);
  if (path) await invoke("fs_write_file", { path, content });
  return path;
}

/** Save dialog for a whole-table export; call it before taking the session queue. */
export function chooseTableExportPath(
  format: "csv" | "ndjson",
  defaultName = "table." + format,
): Promise<string | null> {
  return chooseSavePath(defaultName);
}

/** Streams a whole table into `path` on the backend. Resolves the row count. */
export function exportTableTo(
  id: string,
  schema: string,
  table: string,
  path: string,
  format: "csv" | "ndjson",
): Promise<number> {
  return invoke<number>("database_export_table", { id, schema, table, path, format });
}

export async function exportTable(
  id: string,
  schema: string,
  table: string,
  format: "csv" | "ndjson",
) {
  const path = await chooseTableExportPath(format);
  if (!path) return null;
  return exportTableTo(id, schema, table, path, format);
}
