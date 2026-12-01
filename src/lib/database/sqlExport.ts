import {
  identifier,
  type Cell,
  type DatabaseEngine,
  type GridTable,
} from "./gridEdits.ts";

function literal(engine: DatabaseEngine, value: Cell): string {
  if (value === null) return "NULL";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw Error("Cannot export a non-finite numeric literal");
    return String(value);
  }
  if (typeof value === "boolean")
    return engine === "postgresql"
      ? String(value).toUpperCase()
      : value
        ? "1"
        : "0";
  const hex = (bytes: Uint8Array) =>
    Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  if (value instanceof Uint8Array) {
    const b = hex(value);
    if (engine === "postgresql") return "decode('" + b + "','hex')";
    if (engine === "sqlserver") return "0x" + b;
    return "X'" + b + "'";
  }
  const escaped = value.replaceAll("'", "''");
  if (engine === "sqlserver") return "N'" + escaped + "'";
  if (engine === "postgresql")
    return "E'" + escaped.replaceAll("\\", "\\\\") + "'";
  if (engine === "mysql" || engine === "mariadb")
    return (
      "CONVERT(X'" + hex(new TextEncoder().encode(value)) + "' USING utf8mb4)"
    );
  if (value.includes("\0"))
    return "CAST(X'" + hex(new TextEncoder().encode(value)) + "' AS TEXT)";
  return "'" + escaped + "'";
}

export function insertScript(
  engine: DatabaseEngine,
  table: GridTable,
  rows: Cell[][],
): string {
  const q = (name: string) => identifier(engine, name);
  const fields = table.columns
    .map((c, i) => ({ ...c, i }))
    .filter((c) => c.writable);
  if (!fields.length) throw Error("No insertable columns");
  const into =
    "INSERT INTO " +
    q(table.schema) +
    "." +
    q(table.name) +
    " (" +
    fields.map((c) => q(c.name)).join(", ") +
    ") VALUES (";
  return (
    rows
      .map(
        (row) =>
          into + fields.map((c) => literal(engine, row[c.i])).join(", ") + ");",
      )
      .join("\n") + "\n"
  );
}
