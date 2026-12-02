// Engine-aware SQL text utilities for the editor: statement splitting, cursor
// statement detection, formatting, safety analysis, named parameters and
// EXPLAIN. Pure functions, no I/O. Tokenizing lives in ./sql/.
//
// CONTRACT: shared by the query tab, the read-only guard and the MCP tools.
import type {
  Cell,
  DangerReason,
  DatabaseEngine,
  SqlAnalysis,
  Statement,
  StatementRange,
} from "./types.ts";
import { codeTokens, keyword, lex, type Token } from "./sql/lexer.ts";
import { splitSql } from "./sql/split.ts";
import { analyzeStatement, type StatementAnalysis } from "./sql/analyze.ts";
import { formatScript } from "./sql/format.ts";

/**
 * Splits a script into statements. Respects quotes, dollar quoting, comments,
 * BEGIN...END bodies, MySQL DELIMITER and SQL Server GO separators. Never
 * throws: unterminated text runs to the end of the script. SQL Server splits
 * on `;` too, except batches that DECLARE variables or define a module, which
 * stay together up to the next GO.
 */
export function splitStatements(
  engine: DatabaseEngine,
  sql: string,
): StatementRange[] {
  return splitSql(engine, sql, "statements")
    .segments.filter((segment) => segment.hasCode)
    .map((segment) => ({
      from: segment.from,
      to: segment.to,
      text: sql.slice(segment.from, segment.to),
    }));
}

/** Statement containing (or directly before) the cursor offset. */
export function statementAt(
  engine: DatabaseEngine,
  sql: string,
  offset: number,
): StatementRange | null {
  const ranges = splitStatements(engine, sql);
  if (!ranges.length) return null;
  const containing = ranges.find((r) => r.from <= offset && offset <= r.to);
  if (containing) return containing;
  const before = ranges.filter((r) => r.to <= offset);
  return before.length ? before[before.length - 1] : ranges[0];
}

/** Pretty-prints SQL: keywords upper-case, one clause per line, indentation. */
export function formatSql(engine: DatabaseEngine, sql: string): string {
  return formatScript(engine, sql);
}

/** Parts of a T-SQL DECLARE batch, which the splitter keeps together. */
function analysisUnits(engine: DatabaseEngine, tokens: Token[]): Token[][] {
  if (engine !== "sqlserver" || keyword(tokens[0]) !== "DECLARE") return [tokens];
  const units: Token[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    const word = keyword(token);
    if (word === "BEGIN" || word === "CASE" || token.text === "(") depth++;
    else if (word === "END" || token.text === ")") depth = Math.max(0, depth - 1);
    if (token.kind === "punct" && token.text === ";" && depth === 0) units.push([]);
    else units[units.length - 1].push(token);
  }
  return units.filter((unit) => unit.length);
}

/** Read-only and danger classification used for confirmations and read-only mode. */
export function analyzeSql(engine: DatabaseEngine, sql: string): SqlAnalysis {
  const split = splitSql(engine, sql, "statements");
  const statements: StatementAnalysis[] = split.segments
    .filter((segment) => segment.hasCode)
    .map((segment) => {
      const tokens = codeTokens(engine, split.tokens.slice(segment.first, segment.last + 1));
      const units = analysisUnits(engine, tokens).map((unit) => analyzeStatement(engine, unit));
      return {
        kind: units[0]?.kind ?? "",
        readOnly: units.every((unit) => unit.readOnly),
        dangers: units.flatMap((unit) => unit.dangers),
      };
    });
  const dangerous: DangerReason[] = [...new Set(statements.flatMap((s) => s.dangers))];
  return {
    readOnly: statements.every((s) => s.readOnly),
    dangerous,
    kinds: statements.map((s) => s.kind),
  };
}

/** `:name` tokens outside strings, comments, identifiers and `::` casts. */
function parameterTokens(sql: string): Token[] {
  return lex("generic", sql).filter((token) => token.kind === "param");
}

/** Distinct `:name` parameters in order of appearance (ignores strings, comments, `::` casts). */
export function parameterNames(sql: string): string[] {
  return [...new Set(parameterTokens(sql).map((token) => token.text.slice(1)))];
}

/**
 * Replaces `:name` parameters with positional `?` markers and returns the
 * bound statement. Every occurrence binds its own copy of the value; a name
 * without a value throws.
 */
export function bindParameters(
  sql: string,
  values: Record<string, Cell>,
): Statement {
  const parameters: Cell[] = [];
  let text = "";
  let at = 0;
  for (const token of parameterTokens(sql)) {
    const name = token.text.slice(1);
    if (!Object.prototype.hasOwnProperty.call(values, name))
      throw Error("Missing value for parameter :" + name);
    text += sql.slice(at, token.from) + "?";
    parameters.push(values[name]);
    at = token.to;
  }
  return { sql: text + sql.slice(at), parameters };
}

/** Statement text without trailing delimiters and whitespace. */
function bareStatement(sql: string): string {
  return sql.trim().replace(/(?:\s*;)+$/, "").trim();
}

/**
 * Statements that produce an execution plan. Run `before`, then `plan` (its
 * result sets are the plan), then `after` (also on failure). With `analyze`
 * the statement really executes (PostgreSQL, MySQL, MariaDB, SQL Server):
 * callers confirm writes first. SQLite has no analyze mode.
 */
export function explainStatements(
  engine: DatabaseEngine,
  sql: string,
  analyze: boolean,
): { before: Statement[]; plan: Statement; after: Statement[] } {
  const text = bareStatement(sql);
  const statement = (body: string): Statement => ({ sql: body, parameters: [] });
  switch (engine) {
    case "postgresql":
      return {
        before: [],
        plan: statement(
          (analyze ? "EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) " : "EXPLAIN (FORMAT TEXT) ") + text,
        ),
        after: [],
      };
    case "mysql":
      return {
        before: [],
        plan: statement((analyze ? "EXPLAIN ANALYZE " : "EXPLAIN FORMAT=TREE ") + text),
        after: [],
      };
    case "mariadb":
      return { before: [], plan: statement((analyze ? "ANALYZE " : "EXPLAIN ") + text), after: [] };
    case "sqlite":
      return { before: [], plan: statement("EXPLAIN QUERY PLAN " + text), after: [] };
    case "sqlserver": {
      const setting = analyze ? "STATISTICS PROFILE" : "SHOWPLAN_TEXT";
      return {
        before: [statement("SET " + setting + " ON")],
        plan: statement(text),
        after: [statement("SET " + setting + " OFF")],
      };
    }
  }
}

/** UTF-16 offset of the start of 1-based `line`. */
function lineStart(sql: string, line: number): number | null {
  if (!Number.isSafeInteger(line) || line < 1) return null;
  let at = 0;
  for (let n = 1; n < line; n++) {
    const next = sql.indexOf("\n", at);
    if (next < 0) return null;
    at = next + 1;
  }
  return at;
}

/** UTF-16 offset of the `position`-th (1-based) code point. */
function codePointOffset(sql: string, position: number): number {
  let offset = 0;
  for (let n = 1; n < position && offset < sql.length; n++) {
    const code = sql.codePointAt(offset) ?? 0;
    offset += code > 0xffff ? 2 : 1;
  }
  return Math.min(offset, sql.length);
}

/** First token whose text equals `near` (case-insensitive), searching from `from`. */
function tokenNear(engine: DatabaseEngine, sql: string, near: string, from: number): number | null {
  const wanted = near.trim().toLowerCase();
  if (!wanted) return null;
  const token = lex(engine, sql).find((t) => t.from >= from && t.text.toLowerCase() === wanted);
  if (token) return token.from;
  const index = sql.toLowerCase().indexOf(wanted, from);
  return index < 0 ? null : index;
}

/**
 * Maps a driver error message to a 0-based offset inside `sql` when the
 * message carries a position or line number.
 */
export function errorOffset(
  engine: DatabaseEngine,
  sql: string,
  message: string,
): number | null {
  switch (engine) {
    case "postgresql": {
      const position = /(?<!Internal )Position: (\d+)/.exec(message);
      return position ? codePointOffset(sql, Number(position[1])) : null;
    }
    case "mysql":
    case "mariadb": {
      const line = /at line (\d+)/i.exec(message);
      const start = line ? lineStart(sql, Number(line[1])) : null;
      if (start === null) return null;
      const near = /near '([\s\S]*)' at line \d+/i.exec(message);
      if (!near) return start;
      if (!near[1]) return bareStatement(sql).length;
      const index = sql.indexOf(near[1], start);
      return index < 0 ? start : index;
    }
    case "sqlserver": {
      const line = /\bLine (\d+)/i.exec(message);
      const start = line ? lineStart(sql, Number(line[1])) : null;
      const near = /near '([^']*)'/i.exec(message);
      const at = near ? tokenNear(engine, sql, near[1], start ?? 0) : null;
      return at ?? start;
    }
    case "sqlite": {
      const near = /near "((?:[^"]|"")*)"/.exec(message);
      return near ? tokenNear(engine, sql, near[1].replaceAll('""', '"'), 0) : null;
    }
  }
}
