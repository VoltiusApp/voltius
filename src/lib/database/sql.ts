import type { DbSchemaTree } from "@/services/database";
import type { DatabaseEngine } from "@/types";
import { DATABASE_ENGINE } from "./engines";

export type StatementRange = [number, number];

export function quoteIdent(engine: DatabaseEngine, name: string): string {
  const [open, close] = DATABASE_ENGINE[engine].quotes;
  return `${open}${name.split(close).join(close + close)}${close}`;
}

export interface TableRef {
  schema: string;
  table: string;
}

export function tableSelectSql(engine: DatabaseEngine, ref: TableRef, schemaCount: number, limit: number): string {
  const qualify = schemaCount > 1 && ref.schema !== DATABASE_ENGINE[engine].defaultSchema;
  const name = `${qualify ? `${quoteIdent(engine, ref.schema)}.` : ""}${quoteIdent(engine, ref.table)}`;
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
  const names = tree?.schemas.map((s) => s.name) ?? [];
  const preferred = DATABASE_ENGINE[engine].defaultSchema;
  return preferred && names.includes(preferred) ? preferred : names[0];
}
