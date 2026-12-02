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
      /** Columns reset to their DEFAULT expression. Not supported by SQLite. */
      defaults?: ReadonlySet<number>;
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

export function equalCell(a: Cell, b: Cell): boolean {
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

/** The statements one edit turns into. */
interface EditStep {
  /** Re-reads (and locks) the original row; null for inserts. */
  verify: Statement | null;
  /** The write itself; null when an update turns out to change nothing. */
  write: Statement | null;
}

type Mark = (position: number) => string;

// Builds the statements for each edit. Shared by saveGridEdits (which runs
// them) and previewEdits (which renders them), so the preview cannot drift.
function editPlanner(engine: DatabaseEngine, table: GridTable, mark: Mark) {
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
  const writableName = (index: number) => {
    const column = columnAt(table, index);
    if (!column.writable) throw new Error("This column is read-only");
    return quote(column.name);
  };
  return (edit: GridEdit): EditStep | null => {
    const entries = edit.kind === "delete" ? [] : [...edit.values.entries()];
    const names = entries.map(([index]) => writableName(index));
    const defaults =
      edit.kind === "update"
        ? [...(edit.defaults ?? [])]
            .filter((index) => !edit.values.has(index))
            .map(writableName)
        : [];
    if (defaults.length && engine === "sqlite")
      throw new Error("SQLite cannot reset a column to its default value");
    const values = entries.map((entry) => entry[1]);
    const marks = values.map((_, i) => mark(i + 1));
    if (edit.kind === "insert") {
      const empty =
        engine === "mysql" || engine === "mariadb"
          ? "() VALUES ()"
          : "DEFAULT VALUES";
      const input = names.length
        ? "(" + names.join(", ") + ") VALUES (" + marks.join(", ") + ")"
        : empty;
      return {
        verify: null,
        write: { sql: "INSERT INTO " + target + " " + input, parameters: values },
      };
    }
    if (!keys.length)
      throw new Error("A primary key is required to edit or delete a row");
    if (edit.original.length !== table.columns.length)
      throw new Error("Incomplete original row");
    if (edit.kind === "update" && !names.length && !defaults.length)
      return null;
    const identity = table.primaryKey.map((index) => edit.original[index]);
    if (identity.some((value) => value === null))
      throw new Error("The row has a nullable identity");
    const predicate = (offset: number) =>
      keys.map((key, i) => key + " = " + mark(offset + i + 1)).join(" AND ");
    const hint = engine === "sqlserver" ? " WITH (UPDLOCK, HOLDLOCK)" : "";
    const suffix = ["mysql", "mariadb", "postgresql"].includes(engine)
      ? " FOR UPDATE"
      : "";
    const verify = {
      sql:
        "SELECT " + projection + " FROM " + target + hint +
        " WHERE " + predicate(0) + suffix,
      parameters: identity,
    };
    // MySQL can report zero affected rows for a successful no-op update.
    if (
      edit.kind === "update" &&
      !defaults.length &&
      entries.every(([index, value]) => equalCell(value, edit.original[index]))
    ) {
      return { verify, write: null };
    }
    const assignments = [
      ...names.map((name, i) => name + " = " + marks[i]),
      ...defaults.map((name) => name + " = DEFAULT"),
    ];
    const action =
      edit.kind === "delete"
        ? "DELETE FROM " + target
        : "UPDATE " + target + " SET " + assignments.join(", ");
    return {
      verify,
      write: {
        sql: action + " WHERE " + predicate(values.length),
        parameters: [...values, ...identity],
      },
    };
  };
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
  const plan = editPlanner(engine, table, (position) =>
    connection.positionalParameters ? "?" : placeholder(engine, position),
  );
  await connection.writeTransaction(async (tx) => {
    for (const edit of edits) {
      const step = plan(edit);
      if (!step) continue;
      if (step.verify && edit.kind !== "insert") {
        const rows = await tx.rows(step.verify);
        if (
          rows.length !== 1 ||
          rows[0].length !== edit.original.length ||
          !rows[0].every((value, i) => equalCell(value, edit.original[i]))
        ) {
          throw new Error(
            "Row changed or no longer exists. Reload before saving.",
          );
        }
      }
      if (!step.write) continue;
      if ((await tx.execute(step.write)) !== 1)
        throw new Error("Expected to change exactly one row");
    }
  });
}

// Readable literals for the SQL preview. Deliberately simpler than the
// byte-exact encodings in sqlExport.ts: the preview is shown, never executed.
function previewLiteral(engine: DatabaseEngine, value: Cell): string {
  if (value === null) return "NULL";
  if (typeof value === "bigint" || typeof value === "number")
    return String(value);
  if (typeof value === "boolean")
    return engine === "postgresql"
      ? String(value).toUpperCase()
      : value
        ? "1"
        : "0";
  if (value instanceof Uint8Array) {
    const hex = Array.from(value, (b) => b.toString(16).padStart(2, "0")).join("");
    if (engine === "postgresql") return "'\\x" + hex + "'::bytea";
    if (engine === "sqlserver") return "0x" + hex;
    return "X'" + hex + "'";
  }
  let escaped = value.replaceAll("'", "''");
  if (engine === "mysql" || engine === "mariadb")
    escaped = escaped.replaceAll("\\", "\\\\");
  return (engine === "sqlserver" ? "N'" : "'") + escaped + "'";
}

/**
 * The write statements `saveGridEdits` would run for these edits, with the
 * parameters inlined as literals, each terminated by a semicolon. The row
 * re-reads are omitted and updates that change nothing are skipped.
 * Throws the same validation errors as `saveGridEdits`.
 */
export function previewEdits(
  engine: DatabaseEngine,
  table: GridTable,
  edits: readonly GridEdit[],
): string[] {
  if (!edits.length) return [];
  // NUL cannot occur in identifiers (identifier() rejects it), so the marks are unambiguous.
  const plan = editPlanner(engine, table, (position) => "\0" + position + "\0");
  const statements: string[] = [];
  for (const edit of edits) {
    const write = plan(edit)?.write;
    if (!write) continue;
    statements.push(
      write.sql.replace(/\0(\d+)\0/g, (_, position: string) =>
        previewLiteral(engine, write.parameters[Number(position) - 1]),
      ) + ";",
    );
  }
  return statements;
}
