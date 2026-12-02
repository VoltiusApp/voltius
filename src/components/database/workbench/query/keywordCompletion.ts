// Keyword suggestions for the SQL editor. CodeMirror's keyword source offers a
// dialect's whole keyword list with fuzzy matching, which floods the popup with
// rare SQL-standard words (DYNAMIC_FUNCTION_CODE for "done"). Here only keywords
// that start with the typed word are offered, everyday ones first, and none
// where no keyword can follow: after "alias." or while an alias is being named.

export interface KeywordOption {
  label: string;
  boost: number;
}

export interface KeywordCompletion {
  /** Index in the text before the cursor where the completed word starts. */
  start: number;
  options: KeywordOption[];
}

const EVERYDAY = new Set([
  "SELECT", "FROM", "WHERE", "AND", "OR", "NOT", "NULL", "IS", "IN", "LIKE", "ILIKE", "BETWEEN",
  "EXISTS", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER", "FULL", "CROSS", "ON", "USING", "GROUP",
  "BY", "ORDER", "HAVING", "LIMIT", "OFFSET", "ASC", "DESC", "DISTINCT", "AS", "CASE", "WHEN",
  "THEN", "ELSE", "END", "UNION", "ALL", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE",
  "RETURNING", "CREATE", "TABLE", "VIEW", "INDEX", "ALTER", "ADD", "DROP", "COLUMN", "PRIMARY",
  "KEY", "FOREIGN", "REFERENCES", "DEFAULT", "CONSTRAINT", "UNIQUE", "CHECK", "WITH", "TRUE",
  "FALSE", "BEGIN", "COMMIT", "ROLLBACK", "EXPLAIN", "ANALYZE", "TRUNCATE", "GRANT", "REVOKE",
  "TOP", "CAST", "CURRENT_DATE", "CURRENT_TIMESTAMP",
]);

const EVERYDAY_BOOST = 0;
const RARE_BOOST = -10;

const WORD_AT_END = /[A-Za-z_][\w$]*$/;
const AS_AT_END = /\bAS\s+$/i;
const CAST_CALL_AT_END = /\b(?:CAST|TRY_CAST|SAFE_CAST|CONVERT)\s*$/i;
const CREATE_STATEMENT = /^\s*CREATE\b/i;

/** Index of the innermost "(" that is still open at the end of `text`, or -1. */
function openParen(text: string): number {
  let depth = 0;
  for (let i = text.length - 1; i >= 0; i -= 1) {
    if (text[i] === ")") depth += 1;
    else if (text[i] === "(") {
      if (depth === 0) return i;
      depth -= 1;
    }
  }
  return -1;
}

/** "x AS |" names an alias, unless it is CAST(x AS type) or CREATE ... AS query. */
function namesAlias(head: string): boolean {
  if (!AS_AT_END.test(head)) return false;
  const statement = head.slice(head.lastIndexOf(";") + 1);
  if (CREATE_STATEMENT.test(statement)) return false;
  const paren = openParen(statement);
  return paren < 0 || !CAST_CALL_AT_END.test(statement.slice(0, paren));
}

/**
 * Keywords to offer for the text before the cursor, everyday ones first and
 * alphabetical within each group; null where no keyword belongs. Without a
 * typed letter, only an explicit request (Ctrl+Space) lists the everyday ones.
 */
export function keywordsAt(before: string, keywords: readonly string[], explicit = false): KeywordCompletion | null {
  const word = WORD_AT_END.exec(before);
  if (!word && !explicit) return null;
  const start = word ? word.index : before.length;
  const head = before.slice(0, start);
  if (head.endsWith(".") || namesAlias(head)) return null;
  const typed = before.slice(start).toUpperCase();
  const unique = [...new Set(keywords.map((k) => k.toUpperCase()))];
  const matches = typed ? unique.filter((k) => k.startsWith(typed)) : unique.filter((k) => EVERYDAY.has(k));
  const rank = (k: string) => (EVERYDAY.has(k) ? 0 : 1);
  const options = matches
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .map((label) => ({ label, boost: EVERYDAY.has(label) ? EVERYDAY_BOOST : RARE_BOOST }));
  return { start, options };
}
