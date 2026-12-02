// Engine-aware SQL tokenizer shared by statement splitting, formatting,
// safety analysis and named parameters. It never throws: unterminated
// strings, identifiers and comments run to the end and carry `open`.
import type { DatabaseEngine } from "../gridEdits.ts";

/** `generic` follows ANSI rules plus PostgreSQL dollar quotes (no engine known). */
export type Dialect = DatabaseEngine | "generic";

export type TokenKind =
  /** Whitespace; never extends past a newline so line starts stay visible. */
  | "space"
  | "comment"
  /** MySQL executable comment `/*! ... *\/`: code for the server. */
  | "exec"
  | "string"
  | "dollar"
  | "quoted"
  | "word"
  | "number"
  /** Named parameter `:name`. */
  | "param"
  /** `@var`, `@@var`, `$1`. */
  | "variable"
  | "op"
  | "punct"
  /** MySQL custom delimiter set by a DELIMITER directive. */
  | "delimiter"
  /** A whole `GO` or `DELIMITER` line. */
  | "directive";

export interface Token {
  kind: TokenKind;
  from: number;
  to: number;
  text: string;
  /** Unterminated string, identifier, dollar body or block comment. */
  open?: boolean;
  /** Line comment: whatever follows must start on a new line. */
  line?: boolean;
  /** Directive: "GO" or "DELIMITER". */
  directive?: "GO" | "DELIMITER";
  /** GO repeat count, or the new DELIMITER ("" when the line is invalid). */
  value?: string;
}

interface Rules {
  mysql: boolean;
  tsql: boolean;
  pg: boolean;
  /** `[ident]` quoting. */
  brackets: boolean;
  nestedComments: boolean;
  dollar: boolean;
  /** Backslash escapes in PostgreSQL `E'...'` strings. */
  escapeStrings: boolean;
}

function rulesFor(dialect: Dialect): Rules {
  const mysql = dialect === "mysql" || dialect === "mariadb";
  const tsql = dialect === "sqlserver";
  const pg = dialect === "postgresql";
  return {
    mysql,
    tsql,
    pg,
    brackets: tsql || dialect === "sqlite",
    nestedComments: pg || tsql || dialect === "generic",
    dollar: pg || dialect === "generic",
    escapeStrings: pg || dialect === "generic",
  };
}

// Identifier character: ASCII letter, digit, `_` or `$`, or any non-ASCII
// character but whitespace, as the servers' own lexers accept (combining
// marks in Indic scripts or decomposed accents stay inside the word).
const IDENT_CHAR = String.raw`(?:[\w$]|(?!\s)\P{ASCII})`;
const WORD = new RegExp(String.raw`(?![\d$])` + IDENT_CHAR + "+", "uy");
const WORD_REST = new RegExp(IDENT_CHAR + "+", "uy");
const WORD_CHAR = new RegExp("^" + IDENT_CHAR + "$", "u");
const NUMBER = /(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)/y;
const DOLLAR_TAG = /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy;
const PREFIXED_STRING = /(?:[EeNnXxBb]|[Uu]&)'/y;
const OP_CHARS = "+-*/<>=~!@#%^&|`?:";
const PG_SPECIAL_OP = /[~!@#%^&|`?]/;
const MULTI_OPS = [
  "<=>", "->>", "!~*", "~~*", "#>>", "<->",
  "<>", "<=", ">=", "!=", "||", "&&", "->", "<<", ">>", ":=", "::", "=>", "**",
  "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "!<", "!>", "~*", "!~", "#>", "@>", "<@",
];
const PUNCT = "(),;.{}";

function sticky(re: RegExp, sql: string, at: number): string | null {
  re.lastIndex = at;
  const match = re.exec(sql);
  return match ? match[0] : null;
}

function isWordChar(c: string | undefined): boolean {
  return c !== undefined && WORD_CHAR.test(c);
}

/** End of a quoted run starting at `at` (the opening quote). */
function quotedEnd(
  sql: string,
  at: number,
  close: string,
  backslash: boolean,
): { end: number; open: boolean } {
  let i = at + 1;
  while (i < sql.length) {
    const c = sql[i];
    if (backslash && c === "\\") i += 2;
    else if (c === close && sql[i + 1] === close) i += 2;
    else if (c === close) return { end: i + 1, open: false };
    else i++;
  }
  return { end: sql.length, open: true };
}

function blockCommentEnd(sql: string, at: number, nested: boolean): { end: number; open: boolean } {
  let depth = 0;
  let i = at;
  while (i < sql.length) {
    if (sql.startsWith("/*", i) && (nested || depth === 0)) {
      depth++;
      i += 2;
    } else if (sql.startsWith("*/", i)) {
      depth--;
      i += 2;
      if (depth === 0) return { end: i, open: false };
    } else i++;
  }
  return { end: sql.length, open: true };
}

function operatorEnd(sql: string, at: number, rules: Rules): number {
  if (sql.startsWith("::", at) || sql.startsWith(":=", at)) return at + 2;
  if (!rules.pg) {
    const multi = MULTI_OPS.find((op) => sql.startsWith(op, at));
    return at + (multi ? multi.length : 1);
  }
  // PostgreSQL: maximal munch, stopping before comment starts; a trailing
  // + or - is dropped unless the operator contains one of ~!@#%^&|`?.
  let end = at;
  while (
    end < sql.length &&
    OP_CHARS.includes(sql[end]) &&
    sql[end] !== ":" &&
    !(end > at && (sql.startsWith("--", end) || sql.startsWith("/*", end)))
  )
    end++;
  if (end === at) return at + 1;
  let text = sql.slice(at, end);
  while (text.length > 1 && /[+-]$/.test(text) && !PG_SPECIAL_OP.test(text))
    text = text.slice(0, -1);
  return at + text.length;
}

function directiveAt(sql: string, at: number, rules: Rules): Token | null {
  const newline = sql.indexOf("\n", at);
  const stop = newline < 0 ? sql.length : newline;
  const line = sql.slice(at, stop).trim();
  const base = { kind: "directive" as const, from: at, to: stop, text: sql.slice(at, stop) };
  if (rules.tsql) {
    const go = /^GO(?:\s+(\d+))?(?:\s+--.*)?$/i.exec(line);
    if (go) return { ...base, directive: "GO", value: go[1] };
  }
  if (rules.mysql && /^DELIMITER\b/i.test(line)) {
    const value = /^DELIMITER\s+(\S{1,16})$/i.exec(line);
    return { ...base, directive: "DELIMITER", value: value ? value[1] : "" };
  }
  return null;
}

/** Splits `sql` into tokens; concatenating every token's text yields `sql`. */
export function lex(dialect: Dialect, sql: string): Token[] {
  const rules = rulesFor(dialect);
  const tokens: Token[] = [];
  let delimiter = ";";
  let i = 0;
  const push = (kind: TokenKind, to: number, extra: Partial<Token> = {}) => {
    tokens.push({ kind, from: i, to, text: sql.slice(i, to), ...extra });
    i = to;
  };
  while (i < sql.length) {
    if ((rules.tsql || rules.mysql) && (i === 0 || sql[i - 1] === "\n")) {
      const directive = directiveAt(sql, i, rules);
      if (directive) {
        tokens.push(directive);
        if (directive.directive === "DELIMITER" && directive.value) delimiter = directive.value;
        i = directive.to;
        continue;
      }
    }
    if (rules.mysql && delimiter !== ";" && sql.startsWith(delimiter, i)) {
      push("delimiter", i + delimiter.length);
      continue;
    }
    lexOne(sql, rules, i, push);
    if (rules.mysql && delimiter !== ";") i = cutAtDelimiter(tokens, delimiter, i);
  }
  return tokens;
}

/** Ends a word or operator where a custom delimiter starts (`END$$`). */
function cutAtDelimiter(tokens: Token[], delimiter: string, i: number): number {
  const last = tokens[tokens.length - 1];
  if (!["word", "number", "op", "variable"].includes(last.kind)) return i;
  const at = last.text.indexOf(delimiter);
  if (at <= 0) return i;
  tokens[tokens.length - 1] = { ...last, to: last.from + at, text: last.text.slice(0, at) };
  return last.from + at;
}

type Push = (kind: TokenKind, to: number, extra?: Partial<Token>) => void;

function lexOne(sql: string, rules: Rules, i: number, push: Push): void {
  const c = sql[i];
  const next = sql[i + 1];
  if (/\s/.test(c)) {
    let end = i;
    while (end < sql.length && /\s/.test(sql[end]) && sql[end] !== "\n") end++;
    if (sql[end] === "\n") end++;
    return push("space", Math.max(end, i + 1));
  }
  const dashComment = c === "-" && next === "-" && (!rules.mysql || /\s/.test(sql[i + 2] ?? " "));
  if (dashComment || (rules.mysql && c === "#")) {
    const newline = sql.indexOf("\n", i);
    return push("comment", newline < 0 ? sql.length : newline, { line: true });
  }
  if (c === "/" && next === "*") {
    const exec = rules.mysql && sql[i + 2] === "!";
    const { end, open } = blockCommentEnd(sql, i, rules.nestedComments && !exec);
    return push(exec ? "exec" : "comment", end, open ? { open } : {});
  }
  if (lexQuoted(sql, rules, i, push)) return;
  if (c === "$" && rules.dollar && !isWordChar(sql[i - 1])) {
    const tag = sticky(DOLLAR_TAG, sql, i);
    if (tag) {
      const close = sql.indexOf(tag, i + tag.length);
      return push("dollar", close < 0 ? sql.length : close + tag.length, close < 0 ? { open: true } : {});
    }
    const positional = sticky(/\$\d+/y, sql, i);
    if (positional) return push("variable", i + positional.length);
  }
  if (/\d/.test(c) || (c === "." && /\d/.test(next ?? "") && !isWordChar(sql[i - 1]) && !/["`\])]/.test(sql[i - 1] ?? ""))) {
    const number = sticky(NUMBER, sql, i) ?? c;
    const word = isWordChar(sql[i + number.length]) ? sticky(WORD_REST, sql, i) : null;
    return word ? push("word", i + word.length) : push("number", i + number.length);
  }
  if (lexWordLike(sql, rules, i, push)) return;
  if (c === ":" && /[A-Za-z_]/.test(next ?? "") && !/[\p{L}\p{N}_:]/u.test(sql[i - 1] ?? "")) {
    const name = sticky(/:[A-Za-z_][A-Za-z0-9_]*/y, sql, i) ?? c;
    return push("param", i + name.length);
  }
  if (PUNCT.includes(c) || (!rules.brackets && (c === "[" || c === "]"))) return push("punct", i + 1);
  if (OP_CHARS.includes(c)) return push("op", operatorEnd(sql, i, rules));
  push("op", i + 1);
}

function lexQuoted(sql: string, rules: Rules, i: number, push: Push): boolean {
  const c = sql[i];
  const prefixed = !isWordChar(sql[i - 1]) ? sticky(PREFIXED_STRING, sql, i) : null;
  if (prefixed) {
    const escapes = rules.mysql || (rules.escapeStrings && /^[Ee]/.test(prefixed));
    const { end, open } = quotedEnd(sql, i + prefixed.length - 1, "'", escapes);
    push("string", end, open ? { open } : {});
    return true;
  }
  if (c === "'" || (c === '"' && rules.mysql)) {
    const { end, open } = quotedEnd(sql, i, c, rules.mysql);
    push("string", end, open ? { open } : {});
    return true;
  }
  const close = c === '"' ? '"' : c === "`" ? "`" : c === "[" && rules.brackets ? "]" : "";
  if (!close) return false;
  const { end, open } = quotedEnd(sql, i, close, false);
  push("quoted", end, open ? { open } : {});
  return true;
}

function lexWordLike(sql: string, rules: Rules, i: number, push: Push): boolean {
  const c = sql[i];
  if (c === "@" && !rules.pg) {
    const name = sticky(/@@?[\p{L}\p{N}_$.]*/uy, sql, i);
    if (name && name.length > 1) {
      push(rules.tsql ? "word" : "variable", i + name.length);
      return true;
    }
  }
  if (c === "#" && rules.tsql) {
    const name = sticky(/##?[\p{L}\p{N}_$@#]+/uy, sql, i);
    if (name) {
      push("word", i + name.length);
      return true;
    }
  }
  const word = sticky(WORD, sql, i);
  if (!word) return false;
  push("word", i + word.length);
  return true;
}

/** Tokens that carry code (not whitespace or comments). */
export function isCode(token: Pick<Token, "kind">): boolean {
  return token.kind !== "space" && token.kind !== "comment";
}

/** Upper-case keyword text of a word token, "" for anything else. */
export function keyword(token: Pick<Token, "kind" | "text"> | undefined): string {
  return token && token.kind === "word" ? token.text.toUpperCase() : "";
}

/** True when `token` is a word equal to one of `words`, ignoring case. */
export function isKeyword(token: Pick<Token, "kind" | "text"> | undefined, ...words: string[]): boolean {
  const word = keyword(token);
  return word !== "" && words.some((w) => w.toUpperCase() === word);
}

const CLOSING_QUOTE: Record<string, string> = { '"': '"', "`": "`", "[": "]", "'": "'" };

/**
 * Value of a quoted identifier (`"a""b"`, `` `a` ``, `[a]]b]`) or string
 * (`'it''s'`, `N'x'`): drops the quotes and any string prefix and collapses
 * doubled closing quotes. Backslash escapes stay as written. Other text,
 * such as a word, is returned unchanged.
 */
export function unquote(token: Pick<Token, "text" | "open">): string {
  const prefix = sticky(PREFIXED_STRING, token.text, 0);
  const text = prefix ? token.text.slice(prefix.length - 1) : token.text;
  const close = CLOSING_QUOTE[text[0]];
  if (!close) return token.text;
  return text.slice(1, token.open ? undefined : -1).replaceAll(close + close, close);
}

/** Token classes for structural parsers (DDL readers, editor completion). */
export type CoarseKind = "space" | "comment" | "string" | "quoted" | "word" | "number" | "punct";

const COARSE: Partial<Record<TokenKind, CoarseKind>> = {
  space: "space",
  comment: "comment",
  exec: "comment",
  string: "string",
  dollar: "string",
  quoted: "quoted",
  word: "word",
  number: "number",
};

/**
 * Coarse class of a lexer kind: MySQL executable comments count as comments,
 * dollar bodies as strings, and operators, parameters, variables, custom
 * delimiters and directives as punctuation.
 */
export function coarseKind(kind: TokenKind): CoarseKind {
  return COARSE[kind] ?? "punct";
}

/** Code tokens, with MySQL executable comments expanded into their content. */
export function codeTokens(dialect: Dialect, tokens: readonly Token[]): Token[] {
  const out: Token[] = [];
  for (const token of tokens) {
    if (!isCode(token)) continue;
    if (token.kind !== "exec") {
      out.push(token);
      continue;
    }
    const inner = token.text.replace(/^\/\*!\d*/, "").replace(/\*\/$/, "");
    out.push(...codeTokens(dialect, lex(dialect, inner)));
  }
  return out;
}
