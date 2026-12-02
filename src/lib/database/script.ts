import type { DatabaseEngine } from "./gridEdits.ts";
import { splitSql } from "./sql/split.ts";

// SQLite uses its native statement iterator. T-SQL submits whole GO batches.
// Other engines split on the delimiter, keeping BEGIN ... END bodies intact.
// Unlike the editor's splitter this rejects scripts it cannot split safely.
export function scriptBatches(
  engine: Exclude<DatabaseEngine, "sqlite">,
  sql: string,
): string[] {
  const split = splitSql(engine, sql, "batches");
  if (split.problem) throw Error(split.problem);
  return split.segments
    .filter((segment) => segment.hasCode)
    .map((segment) => sql.slice(segment.from, segment.to));
}
