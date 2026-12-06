import type { DbSchemaTree } from "@/services/database";
import type { DatabaseEngine } from "@/types";
import { DATABASE_ENGINE } from "./engines";

export type StatementRange = [number, number];

export const sqlScript = (statements: readonly string[]) => statements.map((s) => `${s};`).join("\n\n");

export function quoteIdent(engine: DatabaseEngine, name: string): string {
  const [open, close] = DATABASE_ENGINE[engine].quotes;
  return `${open}${name.split(close).join(close + close)}${close}`;
}

export interface TableRef {
  schema: string;
  table: string;
}

/** An unqualified name resolves by the session's search path, which needn't pick this schema. */
export const qualifiesTable = (engine: DatabaseEngine) => engine !== "sqlite";

export const tableLabel = (engine: DatabaseEngine, ref: TableRef): string =>
  qualifiesTable(engine) ? `${ref.schema}.${ref.table}` : ref.table;

export function tableName(engine: DatabaseEngine, ref: TableRef): string {
  const schema = qualifiesTable(engine) ? `${quoteIdent(engine, ref.schema)}.` : "";
  return `${schema}${quoteIdent(engine, ref.table)}`;
}

export function tableSelectSql(engine: DatabaseEngine, ref: TableRef, limit: number): string {
  const name = tableName(engine, ref);
  return engine === "mssql" ? `SELECT TOP ${limit} * FROM ${name};` : `SELECT * FROM ${name} LIMIT ${limit};`;
}

export function statementAt(ranges: readonly StatementRange[], cursor: number): StatementRange | null {
  let before: StatementRange | null = null;
  for (const r of ranges) {
    if (cursor < r[0]) return before ?? r;
    if (cursor <= r[1]) return r;
    before = r;
  }
  return before;
}

export type SqlNamespace = Record<string, Record<string, string[]>>;

export function sqlNamespace(tree: DbSchemaTree | null): SqlNamespace {
  return Object.fromEntries(
    (tree?.schemas ?? []).map((s) => [s.name, Object.fromEntries(s.tables.map((t) => [t.name, t.columns.map((c) => c.name)]))]),
  );
}

export function defaultSchemaOf(engine: DatabaseEngine, tree: DbSchemaTree | null): string | undefined {
  const schemas = tree?.schemas ?? [];
  const preferred = DATABASE_ENGINE[engine].defaultSchema;
  if (preferred && schemas.some((s) => s.name === preferred)) return preferred;
  return (schemas.find((s) => s.tables.length > 0) ?? schemas[0])?.name;
}
