import type { DatabaseEngine } from "./gridEdits.ts";

// SQLite uses its native statement iterator. T-SQL submits whole GO batches.
export function scriptBatches(
  engine: Exclude<DatabaseEngine, "sqlite">,
  sql: string,
): string[] {
  const mysql = engine === "mysql" || engine === "mariadb";
  const tsql = engine === "sqlserver";
  let delimiter = ";",
    quote = "",
    dollar = "",
    depth = 0,
    escaped = false;
  let start = 0,
    i = 0,
    lineStart = 0,
    hasCode = false;
  const batches: string[] = [];
  function end(at: number) {
    if (hasCode) batches.push(sql.slice(start, at).trim());
    hasCode = false;
  }
  while (i < sql.length) {
    const c = sql[i],
      next = sql[i + 1];
    if (c === "\n") lineStart = i + 1;
    if (dollar) {
      if (sql.startsWith(dollar, i)) {
        i += dollar.length;
        dollar = "";
      } else i++;
      continue;
    }
    if (quote) {
      if (escaped && c === "\\") i += 2;
      else if (c === quote && next === quote) i += 2;
      else {
        if (c === quote) quote = "";
        i++;
      }
      continue;
    }
    if (depth) {
      if (c === "*" && next === "/") {
        depth--;
        i += 2;
      } else if (!mysql && c === "/" && next === "*") {
        depth++;
        i += 2;
      } else i++;
      continue;
    }
    if (i === lineStart && (tsql || mysql)) {
      const newline = sql.indexOf("\n", i);
      const stop = newline < 0 ? sql.length : newline;
      const line = sql.slice(i, stop).trim();
      if (tsql && /^GO(?:\s+--.*)?$/i.test(line)) {
        end(i);
        i = stop + 1;
        start = lineStart = i;
        continue;
      }
      if (tsql && /^GO\s+\d+\b/i.test(line))
        throw Error("GO repeat counts are unsupported");
      if (mysql && /^DELIMITER\b/i.test(line)) {
        const match = /^DELIMITER\s+(\S{1,16})$/i.exec(line);
        if (!match || hasCode) throw Error("Invalid DELIMITER directive");
        delimiter = match[1];
        i = stop + 1;
        start = lineStart = i;
        continue;
      }
    }
    if (!tsql && sql.startsWith(delimiter, i)) {
      end(i);
      i += delimiter.length;
      start = i;
      continue;
    }
    if (
      (c === "-" && next === "-" && (!mysql || /\s/.test(sql[i + 2] ?? " "))) ||
      (mysql && c === "#")
    ) {
      const newline = sql.indexOf("\n", i);
      i = newline < 0 ? sql.length : newline;
      continue;
    }
    if (c === "/" && next === "*") {
      // MySQL executable comments can stand alone as statements.
      if (mysql && sql[i + 2] === "!") hasCode = true;
      depth = 1;
      i += 2;
      continue;
    }
    if (
      c === "'" ||
      c === '"' ||
      (mysql && c === String.fromCharCode(96)) ||
      (tsql && c === "[")
    ) {
      quote = c === "[" ? "]" : c;
      escaped =
        mysql ||
        (engine === "postgresql" &&
          c === "'" &&
          /[Ee]/.test(sql[i - 1] ?? " ") &&
          !/[\w$]/.test(sql[i - 2] ?? " "));
    } else if (
      engine === "postgresql" &&
      c === "$" &&
      !/[\w$]/.test(sql[i - 1] ?? " ")
    ) {
      const tag = /^\$(?:[a-z_]\w*)?\$/i.exec(sql.slice(i));
      if (tag) {
        dollar = tag[0];
        i += dollar.length;
        hasCode = true;
        continue;
      }
    }
    if (!/\s/.test(c)) hasCode = true;
    i++;
  }
  if (quote || dollar || depth)
    throw Error("Unterminated quoted value or comment in SQL script");
  end(sql.length);
  return batches;
}
