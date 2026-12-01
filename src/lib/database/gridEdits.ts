export type DatabaseEngine =
  | "postgresql"
  | "sqlserver"
  | "mysql"
  | "mariadb"
  | "sqlite";

// Adapters must return lossless values here. Never use formatted grid text to
// identify a row (in particular, timestamps, decimals, big integers and NULL).
export type Cell = string | number | bigint | boolean | Uint8Array | null;
export interface GridTable {
  schema: string;
  name: string;
  // The driver obtains this metadata from the database, in projection order.
  columns: readonly { name: string; writable: boolean }[];
  primaryKey: readonly number[];
}

export type GridEdit =
  | { kind: "insert"; values: ReadonlyMap<number, Cell> }
  | {
      kind: "update";
      original: readonly Cell[];
      values: ReadonlyMap<number, Cell>;
    }
  | { kind: "delete"; original: readonly Cell[] };

export interface Statement {
  sql: string;
  parameters: readonly Cell[];
}

export interface GridTransaction {
  // Both methods execute on the same connection. Read at most two rows.
  rows(statement: Statement): Promise<readonly (readonly Cell[])[]>;
  // Return the number of directly affected target rows.
  execute(statement: Statement): Promise<number>;
}

export interface GridConnection {
  engine: DatabaseEngine;
  positionalParameters?: boolean;
  // Commit on success and roll back on every error. SQLite must start with
  // BEGIN IMMEDIATE. Server adapters must use transactional tables.
  writeTransaction<T>(work: (tx: GridTransaction) => Promise<T>): Promise<T>;
}

export function identifier(engine: DatabaseEngine, name: string): string {
  if (!name || name.includes("\0"))
    throw new Error("Invalid database identifier");
  if (engine === "sqlserver") return "[" + name.replaceAll("]", "]]") + "]";
  const quote = engine === "mysql" || engine === "mariadb" ? "`" : '"';
  return quote + name.replaceAll(quote, quote + quote) + quote;
}

function placeholder(engine: DatabaseEngine, position: number): string {
  if (engine === "postgresql") return "$" + position;
  if (engine === "sqlserver") return "@P" + position;
  return "?";
}

function equalCell(a: Cell, b: Cell): boolean {
  if (a instanceof Uint8Array && b instanceof Uint8Array) {
    return a.length === b.length && a.every((byte, i) => byte === b[i]);
  }
  return Object.is(a, b);
}

function columnAt(table: GridTable, index: number) {
  if (!Number.isInteger(index) || index < 0 || index >= table.columns.length) {
    throw new Error("Column does not exist in this table");
  }
  return table.columns[index];
}

// The same transaction holds a write lock from re-reading the original row
// until the entire batch has succeeded. A stale cell rolls back earlier edits.
export async function saveGridEdits(
  connection: GridConnection,
  table: GridTable,
  edits: readonly GridEdit[],
) {
  if (!edits.length) return;
  const engine = connection.engine;
  const mark = (position: number) =>
    connection.positionalParameters ? "?" : placeholder(engine, position);
  const quote = (name: string) => identifier(engine, name);
  const target = [table.schema, table.name].map(quote).join(".");
  const projection = table.columns
    .map((column) => quote(column.name))
    .join(", ");
  if (
    !projection ||
    new Set(table.columns.map((column) => column.name)).size !==
      table.columns.length
  ) {
    throw new Error("Invalid or ambiguous table metadata");
  }
  const keys = table.primaryKey.map((i) => quote(columnAt(table, i).name));
  await connection.writeTransaction(async (tx) => {
    for (const edit of edits) {
      const entries = edit.kind === "delete" ? [] : [...edit.values.entries()];
      const names = entries.map(([index]) => {
        const column = columnAt(table, index);
        if (!column.writable) throw new Error("This column is read-only");
        return quote(column.name);
      });
      const values = entries.map((entry) => entry[1]);
      const marks = values.map((_, i) => mark(i + 1));
      let statement: Statement;
      if (edit.kind === "insert") {
        const defaults =
          engine === "mysql" || engine === "mariadb"
            ? "() VALUES ()"
            : "DEFAULT VALUES";
        const input = names.length
          ? "(" + names.join(", ") + ") VALUES (" + marks.join(", ") + ")"
          : defaults;
        statement = {
          sql: "INSERT INTO " + target + " " + input,
          parameters: values,
        };
      } else {
        if (!keys.length)
          throw new Error("A primary key is required to edit or delete a row");
        if (edit.original.length !== table.columns.length)
          throw new Error("Incomplete original row");
        if (edit.kind === "update" && !names.length) continue;
        const identity = table.primaryKey.map((index) => edit.original[index]);
        if (identity.some((value) => value === null))
          throw new Error("The row has a nullable identity");
        const predicate = (offset: number) =>
          keys
            .map((key, i) => key + " = " + mark(offset + i + 1))
            .join(" AND ");
        const hint = engine === "sqlserver" ? " WITH (UPDLOCK, HOLDLOCK)" : "";
        const suffix = ["mysql", "mariadb", "postgresql"].includes(engine)
          ? " FOR UPDATE"
          : "";
        const rows = await tx.rows({
          sql:
            "SELECT " +
            projection +
            " FROM " +
            target +
            hint +
            " WHERE " +
            predicate(0) +
            suffix,
          parameters: identity,
        });
        if (
          rows.length !== 1 ||
          rows[0].length !== edit.original.length ||
          !rows[0].every((value, i) => equalCell(value, edit.original[i]))
        ) {
          throw new Error(
            "Row changed or no longer exists. Reload before saving.",
          );
        }
        // MySQL can report zero affected rows for a successful no-op update.
        if (
          edit.kind === "update" &&
          entries.every(([index, value]) =>
            equalCell(value, edit.original[index]),
          )
        ) {
          continue;
        }
        const action =
          edit.kind === "delete"
            ? "DELETE FROM " + target
            : "UPDATE " +
              target +
              " SET " +
              names.map((name, i) => name + " = " + marks[i]).join(", ");
        statement = {
          sql: action + " WHERE " + predicate(values.length),
          parameters: [...values, ...identity],
        };
      }
      if ((await tx.execute(statement)) !== 1)
        throw new Error("Expected to change exactly one row");
    }
  });
}
