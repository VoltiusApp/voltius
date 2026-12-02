// Runner over node:sqlite that behaves like the backend: integers as bigint,
// arrays per row, `maxRows` (default 500) with the `truncated` flag.
export function sqliteRunner(db, calls = []) {
  return async ({ sql, parameters }, options = {}) => {
    calls.push(sql);
    const statement = db.prepare(sql);
    statement.setReadBigInts(true);
    statement.setReturnArrays(true);
    const rows = statement.all(...parameters);
    const max = options.maxRows ?? 500;
    const columns = statement.columns().map((c) => c.name);
    return [{ columns, rows: rows.slice(0, max), affected: null, truncated: rows.length > max }];
  };
}
