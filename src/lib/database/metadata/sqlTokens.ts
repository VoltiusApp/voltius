// Structural helpers over the shared SQL lexer: validate user-typed DDL
// fragments (types, defaults) and read SQLite CREATE TABLE text, which is the
// only place SQLite keeps collations, generated expressions, CHECKs and table
// options.
import type { DatabaseEngine } from "../types.ts";
import {
  coarseKind,
  isCode,
  isKeyword as isWord,
  lex,
  unquote as unquoteToken,
  type CoarseKind,
  type Dialect,
} from "../sql/lexer.ts";

export { isWord };

export interface Token {
  kind: CoarseKind;
  text: string;
  start: number;
}

/**
 * Rules for SQL whose engine is unknown or SQLite: "", `` and [] all quote
 * identifiers and backslashes do not escape.
 */
const NEUTRAL: Dialect = "sqlite";

/** Splits SQL into tokens; throws on unterminated quotes or block comments. */
export function tokenize(sql: string, dialect: Dialect = NEUTRAL): Token[] {
  return lex(dialect, sql).map((token) => {
    if (token.open) throw new Error("Unterminated quoted text or comment in SQL");
    return { kind: coarseKind(token.kind), text: token.text, start: token.from };
  });
}

/** Unquotes "a""b", `a`, [a] and 'a' identifiers; words are returned as is. */
export function unquote(token: Token): string {
  return token.kind === "quoted" || token.kind === "string" ? unquoteToken(token) : token.text;
}

/**
 * A backslash before a quote: an escape or a plain backslash depending on
 * server modes (MySQL NO_BACKSLASH_ESCAPES, PostgreSQL E'' strings and
 * standard_conforming_strings), so the quoted text's extent is unknown.
 */
const BACKSLASH_QUOTE = /\\['"`]/;
/**
 * `$$` or `$tag$` that PostgreSQL may read as a dollar-quoted string. A `$`
 * right after a letter, `_` or `$` continues an identifier (`price$usd$`);
 * after a digit it does not (`1$$` is 1 followed by `$$`).
 */
const DOLLAR_QUOTE = /(?<![\p{L}_$])\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/u;

/**
 * Rejects text that could end the surrounding statement or clause: `;`,
 * comments, GO / DELIMITER lines, unbalanced parentheses and top-level
 * commas. Quotes and comments follow `engine`'s rules. On top of that,
 * backslash-escaped quotes and dollar quoting are refused for every engine:
 * their meaning depends on the server's mode and could hide a `;`.
 */
export function assertFragment(engine: DatabaseEngine, value: string, label: string): string {
  const trimmed = value.trim();
  if (trimmed.includes("\0")) throw new Error(label + " must not contain NUL characters");
  if (BACKSLASH_QUOTE.test(trimmed))
    throw new Error(label + " must not contain backslash-escaped quotes; double the quote instead");
  if (DOLLAR_QUOTE.test(trimmed)) throw new Error(label + " must not contain dollar-quoted strings");
  const tokens = lex(engine, trimmed);
  if (tokens.some((token) => token.open))
    throw new Error(label + " has unterminated quotes or comments");
  let depth = 0;
  for (const token of tokens) {
    if (token.directive) throw new Error(label + " must not contain " + token.directive + " lines");
    if (coarseKind(token.kind) === "comment") throw new Error(label + " must not contain comments");
    if (token.kind !== "punct") continue;
    if (token.text === ";") throw new Error(label + " must not contain ';'");
    if (token.text === "(") depth++;
    if (token.text === ")") depth--;
    if (depth < 0) throw new Error(label + " has unbalanced parentheses");
    if (token.text === "," && depth === 0)
      throw new Error(label + " must not contain a top-level ','");
  }
  if (depth !== 0) throw new Error(label + " has unbalanced parentheses");
  return trimmed;
}

/** Tokens without whitespace and comments. */
export function significant(tokens: readonly Token[]): Token[] {
  return tokens.filter(isCode);
}

/** Code tokens of `sql`, or null when its quotes or comments are unterminated. */
function codeOf(sql: string): Token[] | null {
  try {
    return significant(tokenize(sql));
  } catch {
    return null;
  }
}

/** Index of the token closing the "(" at `open` (indexes into `tokens`). */
function closeIndex(tokens: readonly Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    if (tokens[i].kind !== "punct") continue;
    if (tokens[i].text === "(") depth++;
    if (tokens[i].text === ")" && --depth === 0) return i;
  }
  return -1;
}

/** Splits tokens at top-level commas. */
function splitItems(tokens: readonly Token[]): Token[][] {
  const items: Token[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token.kind === "punct" && token.text === "(") depth++;
    if (token.kind === "punct" && token.text === ")") depth--;
    if (token.kind === "punct" && token.text === "," && depth === 0) items.push([]);
    else items[items.length - 1].push(token);
  }
  return items.filter((item) => item.length > 0);
}

function sliceText(sql: string, tokens: readonly Token[]): string {
  if (!tokens.length) return "";
  const last = tokens[tokens.length - 1];
  return sql.slice(tokens[0].start, last.start + last.text.length).trim();
}

export interface SqliteColumnExtras {
  name: string;
  collation: string | null;
  generated: { expression: string; stored: boolean } | null;
  autoIncrement: boolean;
}

export interface SqliteTableExtras {
  columns: SqliteColumnExtras[];
  /** Verbatim CHECK clauses (column and table level), with their names. */
  checks: { name: string; definition: string }[];
  /** Named FOREIGN KEY constraints by their local columns. */
  foreignKeyNames: { name: string; columns: string[] }[];
  /** Table options after the column list: WITHOUT ROWID, STRICT. */
  options: string[];
}

const TABLE_CONSTRAINT = ["CONSTRAINT", "PRIMARY", "UNIQUE", "CHECK", "FOREIGN"];

/** CHECK clause starting at `at` (the CHECK word), with an optional name. */
function checkAt(sql: string, tokens: Token[], at: number, name: string | null) {
  const close = closeIndex(tokens, at + 1);
  if (close < 0) return null;
  const body = sliceText(sql, tokens.slice(at, close + 1));
  return {
    name: name ?? "",
    definition: name ? "CONSTRAINT " + quoteSqlite(name) + " " + body : body,
    end: close,
  };
}

function quoteSqlite(name: string): string {
  return '"' + name.replaceAll('"', '""') + '"';
}

function parseColumn(sql: string, item: Token[], extras: SqliteTableExtras) {
  const column: SqliteColumnExtras = {
    name: unquote(item[0]),
    collation: null,
    generated: null,
    autoIncrement: false,
  };
  let constraintName: string | null = null;
  for (let i = 1; i < item.length; i++) {
    const token = item[i];
    if (isWord(token, "CONSTRAINT") && item[i + 1]) {
      constraintName = unquote(item[++i]);
      continue;
    }
    if (isWord(token, "COLLATE") && item[i + 1]) column.collation = unquote(item[++i]);
    else if (isWord(token, "AUTOINCREMENT")) column.autoIncrement = true;
    else if (isWord(token, "AS") && item[i + 1]?.text === "(") {
      const close = closeIndex(item, i + 1);
      if (close < 0) break;
      column.generated = {
        expression: sliceText(sql, item.slice(i + 2, close)),
        stored: isWord(item[close + 1], "STORED"),
      };
      i = close;
    } else if (isWord(token, "CHECK") && item[i + 1]?.text === "(") {
      const check = checkAt(sql, item, i, constraintName);
      if (!check) break;
      extras.checks.push({ name: check.name, definition: check.definition });
      i = check.end;
    } else if (isWord(token, "REFERENCES") && constraintName) {
      extras.foreignKeyNames.push({ name: constraintName, columns: [column.name] });
    }
    if (!isWord(token, "CONSTRAINT")) constraintName = null;
  }
  extras.columns.push(column);
}

function parseTableConstraint(sql: string, item: Token[], extras: SqliteTableExtras) {
  let at = 0;
  let name: string | null = null;
  if (isWord(item[0], "CONSTRAINT") && item[1]) {
    name = unquote(item[1]);
    at = 2;
  }
  if (isWord(item[at], "CHECK")) {
    const check = checkAt(sql, item, at, name);
    if (check) extras.checks.push({ name: check.name, definition: check.definition });
  } else if (isWord(item[at], "FOREIGN") && name) {
    const open = item.findIndex((t, i) => i > at && t.text === "(");
    const close = open < 0 ? -1 : closeIndex(item, open);
    if (close > 0) {
      const columns = item
        .slice(open + 1, close)
        .filter((t) => t.kind === "word" || t.kind === "quoted" || t.kind === "string")
        .map(unquote);
      extras.foreignKeyNames.push({ name, columns });
    }
  }
}

/**
 * Reads the parts of a SQLite CREATE TABLE statement that PRAGMAs do not
 * report. Returns empty extras for text it cannot parse.
 */
export function parseSqliteTable(sql: string | null): SqliteTableExtras {
  const extras: SqliteTableExtras = { columns: [], checks: [], foreignKeyNames: [], options: [] };
  if (!sql) return extras;
  const tokens = codeOf(sql);
  if (!tokens) return extras;
  const open = tokens.findIndex((t) => t.kind === "punct" && t.text === "(");
  const close = open < 0 ? -1 : closeIndex(tokens, open);
  if (close < 0 || isWord(tokens[open - 1], "AS")) return extras;
  for (const item of splitItems(tokens.slice(open + 1, close))) {
    if (TABLE_CONSTRAINT.some((word) => isWord(item[0], word)))
      parseTableConstraint(sql, item, extras);
    else parseColumn(sql, item, extras);
  }
  extras.options = splitItems(tokens.slice(close + 1))
    .map((item) => item.map((t) => t.text.toUpperCase()).join(" "))
    .filter((option) => option === "WITHOUT ROWID" || option === "STRICT");
  return extras;
}

/** Timing and events of a SQLite CREATE TRIGGER statement. */
export function sqliteTriggerHeader(sql: string): { timing: string; events: string } {
  const tokens = codeOf(sql);
  if (!tokens) return { timing: "", events: "" };
  const start = tokens.findIndex((t) => isWord(t, "TRIGGER"));
  const on = tokens.findIndex((t, i) => i > start && isWord(t, "ON"));
  const header = tokens.slice(start + 1, on < 0 ? tokens.length : on);
  const timing = header.find((t) => isWord(t, "BEFORE", "AFTER", "INSTEAD"));
  const event = header.find((t) => isWord(t, "INSERT", "UPDATE", "DELETE"));
  return {
    timing: timing ? (isWord(timing, "INSTEAD") ? "INSTEAD OF" : timing.text.toUpperCase()) : "BEFORE",
    events: event ? event.text.toUpperCase() : "",
  };
}

/** True when `name` appears as an identifier (not a function call) in `sql`. */
export function mentionsIdentifier(sql: string, name: string): boolean {
  const tokens = codeOf(sql);
  if (!tokens) return true;
  const wanted = name.toLowerCase();
  return tokens.some(
    (t, i) =>
      (t.kind === "word" || t.kind === "quoted") &&
      unquote(t).toLowerCase() === wanted &&
      tokens[i + 1]?.text !== "(",
  );
}
