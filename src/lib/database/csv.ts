import type { Cell, GridEdit, GridTable } from "./gridEdits";

/** UTF-8 CSV with a header. A quoted empty string stays empty, an optional
 * unquoted PostgreSQL-style null marker maps to an SQL NULL. */
export function importCsv(
  source: string,
  table: GridTable,
  nullMarker: boolean,
): GridEdit[] {
  const text = source.replace(/^\uFEFF/, "");
  const records: Cell[][] = [];
  let record: Cell[] = [],
    field = "",
    quoted = false,
    wasQuoted = false,
    closed = false;
  const finish = () => {
    record.push(nullMarker && !wasQuoted && field === "\\N" ? null : field);
    field = "";
    closed = false;
    wasQuoted = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === ",") finish();
    else if (c === "\r" || c === "\n") {
      finish();
      records.push(record);
      record = [];
      if (c === "\r" && text[i + 1] === "\n") i++;
      if (records.length > 10001)
        throw Error("CSV import is limited to 10,000 rows per transaction");
    } else if (c === '"' && !field.length && !closed) {
      quoted = true;
      wasQuoted = true;
    } else {
      if (closed || c === '"')
        throw Error("Invalid quoting in CSV record " + (records.length + 1));
      field += c;
    }
  }
  if (quoted) throw Error("Unterminated quoted CSV field");
  if (field.length || record.length || wasQuoted) {
    finish();
    records.push(record);
  }
  if (records.length < 2 || records.length > 10001)
    throw Error("Choose a CSV with a header and 1–10,000 data rows");
  const header = records.shift()!;
  if (new Set(header).size !== header.length)
    throw Error("Duplicate CSV column name");
  const indices = header.map((name) => {
    const i = table.columns.findIndex((c) => c.name === name && c.writable);
    if (i < 0) throw Error("Unknown or read-only CSV column: " + name);
    return i;
  });
  return records.map((row, i) => {
    if (row.length !== indices.length)
      throw Error("Unexpected field count in CSV record " + (i + 2));
    return {
      kind: "insert",
      values: new Map(indices.map((index, j) => [index, row[j]])),
    };
  });
}
