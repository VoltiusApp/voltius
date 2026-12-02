import type { DbSchemaTree } from "@/services/database";
import type { DatabaseEngine } from "@/types";

export type StatementRange = [number, number];

const QUOTES: Record<DatabaseEngine, [string, string]> = {
  postgres: ['"', '"'],
  sqlite: ['"', '"'],
  mysql: ["`", "`"],
  mariadb: ["`", "`"],
  mssql: ["[", "]"],
};

const DEFAULT_SCHEMA: Partial<Record<DatabaseEngine, string>> = { postgres: "public", mssql: "dbo", sqlite: "main" };

export function quoteIdent(engine: DatabaseEngine, name: string): string {
  const [open, close] = QUOTES[engine];
  return `${open}${name.split(close).join(close + close)}${close}`;
}

export interface TableRef {
  schema: string;
  table: string;
}

export function tableSelectSql(engine: DatabaseEngine, ref: TableRef, schemaCount: number, limit: number): string {
  const qualify = schemaCount > 1 && ref.schema !== DEFAULT_SCHEMA[engine];
  const name = `${qualify ? `${quoteIdent(engine, ref.schema)}.` : ""}${quoteIdent(engine, ref.table)}`;
  return engine === "mssql" ? `SELECT TOP ${limit} * FROM ${name};` : `SELECT * FROM ${name} LIMIT ${limit};`;
}

/** The statement holding the cursor; between two, the one before it, else the first one after. */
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
  const preferred = DEFAULT_SCHEMA[engine];
  return preferred && names.includes(preferred) ? preferred : names[0];
}
