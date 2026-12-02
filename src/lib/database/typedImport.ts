import type { Cell, GridEdit, GridTable } from "./gridEdits.ts";

function cell(raw: unknown): Cell {
  if (typeof raw !== "object" || raw === null || !("type" in raw))
    throw Error("Invalid typed cell");
  if (raw.type === "null") return null;
  if (!("value" in raw) || typeof raw.value !== "string")
    throw Error("Missing cell value");
  switch (raw.type) {
    case "text":
      return raw.value;
    case "integer":
      if (!/^-?\d+$/.test(raw.value)) throw Error("Invalid integer");
      return BigInt(raw.value);
    case "real": {
      const n = Number(raw.value);
      if (!raw.value.trim() || !Number.isFinite(n))
        throw Error("Invalid real number");
      return n;
    }
    case "blob":
      return Uint8Array.from(atob(raw.value), (c) => c.charCodeAt(0));
    default:
      throw Error("Unknown cell type");
  }
}

/** Decodes one typed NDJSON cell ({type, value}); shared with transfer.parseImportFile. */
export const decodeTypedCell = cell;

// NDJSON keeps NULL, empty text, binary values, and 64-bit integers distinct.
export function importTypedRows(
  text: string,
  table: GridTable,
  skipGenerated: boolean,
): GridEdit[] {
  const lines = text.trimEnd().split(/\r?\n/);
  if (lines.length < 2 || lines.length > 10001)
    throw Error("Choose an export with 1–10,000 rows");
  const names: unknown = JSON.parse(lines[0]).columns;
  if (
    !Array.isArray(names) ||
    !names.length ||
    new Set(names).size !== names.length
  )
    throw Error("Invalid export header");
  const fields = names.map((n) => {
    const i = table.columns.findIndex((c) => c.name === n);
    if (i < 0) throw Error("Unknown column: " + String(n));
    if (!table.columns[i].writable && !skipGenerated)
      throw Error(
        "The file contains generated or read-only columns. Confirm omitting them to continue.",
      );
    return table.columns[i].writable ? i : -1;
  });
  if (fields.every((i) => i < 0)) throw Error("No writable columns");
  return lines.slice(1).map((line, n) => {
    try {
      const data: unknown = JSON.parse(line);
      if (!Array.isArray(data) || data.length !== fields.length)
        throw Error("Unexpected field count");
      const values = new Map<number, Cell>();
      fields.forEach((f, i) => {
        if (f >= 0) values.set(f, cell(data[i]));
      });
      return { kind: "insert", values };
    } catch (e) {
      throw Error("Invalid data at line " + (n + 2) + ". " + String(e));
    }
  });
}
