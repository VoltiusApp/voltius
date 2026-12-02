// Test doubles for metadata tests: a Runner over node:sqlite and a fake
// Runner that answers canned result sets by SQL substring.
import { DatabaseSync } from "node:sqlite";

/** MetadataContext backed by an in-memory (or given) node:sqlite database. */
export function sqliteContext(db = new DatabaseSync(":memory:")) {
  db.exec("PRAGMA foreign_keys = ON");
  const calls = [];
  const run = async (statement, options) => {
    calls.push({ ...statement, options });
    const stmt = db.prepare(statement.sql);
    const columns = stmt.columns().map((c) => c.name);
    if (!columns.length) {
      const result = stmt.run(...statement.parameters);
      return [{ columns: [], rows: [], affected: Number(result.changes), truncated: false }];
    }
    stmt.setReturnArrays(true);
    stmt.setReadBigInts(true);
    const rows = stmt.all(...statement.parameters);
    const max = options?.maxRows ?? 500;
    return [{ columns, rows: rows.slice(0, max), affected: null, truncated: rows.length > max }];
  };
  return { db, calls, ctx: { engine: "sqlite", database: "main", run } };
}

/** Runs statements one by one like the workbench does. */
export function execAll(db, statements) {
  for (const sql of statements) db.prepare(sql).run();
}

/**
 * Fake Runner: `answers` is a list of [substring | RegExp, columns, rows].
 * The first entry whose pattern matches the SQL answers; unmatched SQL
 * returns an empty result set. Every call is recorded.
 */
export function fakeContext(engine, answers = [], database = "db") {
  const calls = [];
  const run = async (statement, options) => {
    calls.push({ sql: statement.sql, parameters: [...statement.parameters], options });
    const hit = answers.find(([pattern]) =>
      pattern instanceof RegExp ? pattern.test(statement.sql) : statement.sql.includes(pattern),
    );
    if (hit && hit[1] instanceof Error) throw hit[1];
    const [, columns = ["c"], rows = []] = hit ?? [];
    return [
      { columns: [], rows: [], affected: 0, truncated: false },
      { columns, rows, affected: null, truncated: false },
    ];
  };
  return { calls, ctx: { engine, database, run } };
}

export const ENGINES = ["postgresql", "sqlserver", "mysql", "mariadb", "sqlite"];
