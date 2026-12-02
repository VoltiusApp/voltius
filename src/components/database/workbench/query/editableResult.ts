// Decides whether a query result can be edited in place: a simple
// `SELECT <plain columns> FROM <one table>` whose result carries the complete
// primary key. Pure; the result panel fetches TableDetails and calls these.
import { identifier, type GridEdit, type GridTable } from "@/lib/database/gridEdits";
import type { ColumnInfo, DatabaseEngine, TableDetails } from "@/lib/database/types";
import { isIdentifier, isWord, readQualifiedName, tokenize, type Token } from "./sqlTokens";

export interface SourceTable {
  /** null when the statement did not qualify the table. */
  schema: string | null;
  name: string;
}

/** Column metadata for the grid (structurally the grid's GridColumn). */
export interface ResultColumn {
  name: string;
  type: string;
  writable: boolean;
  nullable?: boolean;
  primaryKeyOrdinal?: number;
  foreignKey?: { schema: string; table: string; column: string };
  comment?: string | null;
}

export type ReadOnlyReason =
  | "statement"
  | "noPrimaryKey"
  | "keyMissing"
  | "columns"
  | "session"
  | "metadata";

const CLAUSE_END = new Set(["WHERE", "ORDER", "LIMIT", "OFFSET", "FETCH", "FOR"]);
const REJECT_TOP_LEVEL = new Set([
  "JOIN", "GROUP", "HAVING", "UNION", "INTERSECT", "EXCEPT", "WINDOW", "INTO", "PIVOT", "UNPIVOT",
  "APPLY", "QUALIFY", "CONNECT",
]);

/** Skips `TOP n` / `TOP (n)` after SELECT (SQL Server). */
function skipTop(tokens: Token[], i: number): number {
  if (!isWord(tokens[i], "TOP")) return i;
  if (tokens[i + 1]?.text === "(") {
    const close = tokens.findIndex((t, j) => j > i && t.text === ")");
    return close < 0 ? tokens.length : close + 1;
  }
  return i + 2;
}

/** Projection is `*` or plain (optionally qualified) column names, comma separated. */
function readProjection(tokens: Token[], start: number): number | null {
  let i = start;
  for (;;) {
    if (tokens[i]?.text === "*") i += 1;
    else {
      if (!isIdentifier(tokens[i]) || isWord(tokens[i], "FROM")) return null;
      i += 1;
      while (tokens[i]?.text === "." && (isIdentifier(tokens[i + 1]) || tokens[i + 1]?.text === "*"))
        i += 2;
    }
    if (tokens[i]?.text !== ",") return isWord(tokens[i], "FROM") ? i : null;
    i += 1;
  }
}

function restIsPlain(tokens: Token[], start: number): boolean {
  let depth = 0;
  for (let i = start; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.text === "(") depth += 1;
    else if (token.text === ")") depth -= 1;
    else if (token.text === ";") return tokens.slice(i + 1).length === 0;
    else if (depth === 0 && token.kind === "word" && REJECT_TOP_LEVEL.has(token.text.toUpperCase()))
      return false;
    else if (depth === 0 && token.text === ",") return false;
  }
  return depth === 0;
}

/** The single source table of a simple SELECT, or null when the result cannot map to one table. */
export function simpleSelectSource(engine: DatabaseEngine, sql: string): SourceTable | null {
  const tokens = tokenize(sql, engine);
  if (!isWord(tokens[0], "SELECT")) return null;
  if (isWord(tokens[1], "DISTINCT")) return null;
  const projectionStart = skipTop(tokens, isWord(tokens[1], "ALL") ? 2 : 1);
  const from = readProjection(tokens, projectionStart);
  if (from === null) return null;
  const name = readQualifiedName(engine, tokens, from + 1);
  if (!name) return null;
  let i = name.next;
  if (isWord(tokens[i], "AS")) i += 1;
  const next = tokens[i];
  if (isIdentifier(next) && !(next.kind === "word" && CLAUSE_END.has(next.text.toUpperCase()))) i += 1;
  const after = tokens[i];
  if (after && after.text !== ";" && !(after.kind === "word" && CLAUSE_END.has(after.text.toUpperCase())))
    return null;
  if (!restIsPlain(tokens, i)) return null;
  const parts = name.parts.slice(-2);
  return parts.length === 2 ? { schema: parts[0], name: parts[1] } : { schema: null, name: parts[0] };
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function splitKey(key: string): { schema: string; name: string } | null {
  const dot = key.indexOf(".");
  return dot < 0 ? null : { schema: key.slice(0, dot), name: key.slice(dot + 1) };
}

/**
 * Catalog spelling of the source table. An unqualified table resolves to the
 * only schema holding it, else to the default schema.
 */
export function resolveSource(
  table: SourceTable,
  catalogKeys: readonly string[],
  defaultSchema: string | null,
): { schema: string; name: string } | null {
  const entries = catalogKeys
    .map(splitKey)
    .filter((e): e is { schema: string; name: string } => !!e && same(e.name, table.name));
  const exact = (e: { schema: string; name: string }) => e.name === table.name;
  const pick = (candidates: { schema: string; name: string }[]) =>
    candidates.find(exact) ?? candidates[0] ?? null;
  if (table.schema !== null) {
    const schema = table.schema;
    return pick(entries.filter((e) => same(e.schema, schema))) ?? { schema, name: table.name };
  }
  const schemas = [...new Set(entries.map((e) => e.schema))];
  if (schemas.length === 1) return pick(entries);
  if (defaultSchema) {
    const inDefault = entries.filter((e) => same(e.schema, defaultSchema));
    if (inDefault.length || !entries.length) return pick(inDefault) ?? { schema: defaultSchema, name: table.name };
  }
  return pick(entries);
}

function findColumn(columns: readonly ColumnInfo[], name: string): ColumnInfo | null {
  const exact = columns.filter((c) => c.name === name);
  if (exact.length === 1) return exact[0];
  const loose = columns.filter((c) => same(c.name, name));
  return loose.length === 1 ? loose[0] : null;
}

function foreignKeyOf(details: TableDetails, column: string): ResultColumn["foreignKey"] {
  for (const fk of details.foreignKeys) {
    const index = fk.columns.indexOf(column);
    if (index >= 0 && fk.columns.length === 1)
      return { schema: fk.refSchema, table: fk.refTable, column: fk.refColumns[index] };
  }
  return undefined;
}

export type EditableMapping =
  | { editable: true; table: GridTable; columns: ResultColumn[] }
  | { editable: false; reason: ReadOnlyReason; columns: ResultColumn[] | null };

/** Maps result columns onto table columns by name and checks the primary key is complete. */
export function editableTableFor(
  details: TableDetails,
  resultColumns: readonly string[],
  sessionWritable: boolean,
): EditableMapping {
  const mapped = resultColumns.map((name) => findColumn(details.columns, name));
  const distinct = new Set(mapped.map((c) => c?.name)).size === mapped.length;
  if (mapped.some((c) => c === null) || !distinct)
    return { editable: false, reason: "columns", columns: null };
  const infos = mapped as ColumnInfo[];
  const columns = infos.map<ResultColumn>((c, i) => ({
    name: resultColumns[i],
    type: c.type,
    writable: sessionWritable && c.writable,
    nullable: c.nullable,
    primaryKeyOrdinal: c.primaryKeyOrdinal || undefined,
    foreignKey: foreignKeyOf(details, c.name),
    comment: c.comment,
  }));
  if (!details.primaryKey.length) return { editable: false, reason: "noPrimaryKey", columns };
  const keyIndexes = details.primaryKey.map((key) => infos.findIndex((c) => c.name === key));
  if (keyIndexes.some((i) => i < 0)) return { editable: false, reason: "keyMissing", columns };
  if (!sessionWritable) return { editable: false, reason: "session", columns };
  const table: GridTable = {
    schema: details.ref.schema,
    name: details.ref.name,
    columns: infos.map((c) => ({ name: c.name, writable: c.writable })),
    primaryKey: keyIndexes,
  };
  return { editable: true, table, columns };
}

/**
 * Representative SQL for one grid edit, handed to `beforeExecute` so the
 * read-only guard and manual-commit BEGIN see a writing statement.
 */
export function representativeSql(engine: DatabaseEngine, table: GridTable, edit: GridEdit): string {
  const target = identifier(engine, table.schema) + "." + identifier(engine, table.name);
  const key = table.primaryKey
    .map((i) => identifier(engine, table.columns[i].name) + " = ?")
    .join(" AND ");
  if (edit.kind === "insert") return "INSERT INTO " + target + " DEFAULT VALUES";
  if (edit.kind === "delete") return "DELETE FROM " + target + " WHERE " + key;
  const sets = [...edit.values.keys()]
    .map((i) => identifier(engine, table.columns[i].name) + " = ?")
    .join(", ");
  return "UPDATE " + target + " SET " + (sets || key) + " WHERE " + key;
}
