// Tab title derived from the SQL text ("SELECT * FROM orders…"). Pure.
const MAX_TITLE = 32;
const MAX_WORDS = 5;

/** First words of the SQL without comments, or null for blank text. */
export function titleFromSql(sql: string): string | null {
  const text = sql
    .replace(/\/\*[\s\S]*?(\*\/|$)/g, " ")
    .replace(/--[^\n]*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  const words = text.split(" ");
  let title = words.slice(0, MAX_WORDS).join(" ");
  const cut = words.length > MAX_WORDS || title.length > MAX_TITLE;
  if (title.length > MAX_TITLE) title = title.slice(0, MAX_TITLE).trimEnd();
  return cut ? title + "…" : title;
}

/** First non-empty line of a statement, for list rows and messages. */
export function sqlPreview(sql: string): string {
  return sql.trim().split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
}

/** File name without directories. */
export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}
