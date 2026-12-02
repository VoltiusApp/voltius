// What a statement does to the session's transaction, so the workbench keeps
// its transaction indicator in step with BEGIN / COMMIT / ROLLBACK typed by
// the user. Ambiguous statements return null and leave the state alone:
// showing a transaction as open when it is not costs a no-op commit, the
// opposite would hide uncommitted work.
import type { DatabaseEngine } from "../gridEdits.ts";
import { codeTokens, keyword, type Token } from "./lexer.ts";
import { splitSql } from "./split.ts";

/**
 * begin: a transaction is open afterwards (also COMMIT AND CHAIN).
 * commit / rollback: the transaction ended.
 * implicit-commit: MySQL/MariaDB statement that commits any open transaction.
 */
export type TransactionEffect = "begin" | "commit" | "rollback" | "implicit-commit";

const TRAN_WORDS = new Set(["TRAN", "TRANSACTION", "WORK"]);
const TSQL_BEGIN = new Set(["TRAN", "TRANSACTION", "DISTRIBUTED"]);
const TSQL_MODULES = new Set(["PROC", "PROCEDURE", "FUNCTION", "TRIGGER", "VIEW"]);
/** T-SQL words that start the next statement, so they are no transaction name. */
const TSQL_STATEMENT_WORDS = new Set([
  "SELECT", "INSERT", "UPDATE", "DELETE", "MERGE", "WITH", "IF", "ELSE", "END", "BEGIN",
  "COMMIT", "ROLLBACK", "SAVE", "SET", "DECLARE", "PRINT", "RETURN", "EXEC", "EXECUTE",
  "RAISERROR", "THROW", "WHILE", "CREATE", "ALTER", "DROP", "TRUNCATE", "GRANT", "REVOKE",
  "DENY", "USE", "WAITFOR", "GOTO", "BREAK", "CONTINUE",
]);
/** MySQL/MariaDB statements that always commit an open transaction first. */
const MYSQL_IMPLICIT = new Set([
  "ALTER", "RENAME", "TRUNCATE", "GRANT", "REVOKE", "INSTALL", "UNINSTALL", "FLUSH",
  "OPTIMIZE", "REPAIR", "CACHE",
]);

/**
 * Net effect of `sql` (one statement or a short script) on the transaction,
 * or null when it does not start or end one. The last effect wins.
 */
export function transactionEffect(engine: DatabaseEngine, sql: string): TransactionEffect | null {
  const split = splitSql(engine, sql, "statements");
  let effect: TransactionEffect | null = null;
  for (const segment of split.segments) {
    if (!segment.hasCode) continue;
    const tokens = codeTokens(engine, split.tokens.slice(segment.first, segment.last + 1));
    effect = statementEffect(engine, tokens) ?? effect;
  }
  return effect;
}

function statementEffect(engine: DatabaseEngine, tokens: readonly Token[]): TransactionEffect | null {
  const words = tokens.map(keyword);
  switch (engine) {
    case "postgresql":
      return postgresEffect(words);
    case "mysql":
    case "mariadb":
      return mysqlEffect(words);
    case "sqlite":
      return sqliteEffect(words);
    case "sqlserver":
      return tsqlEffect(tokens, words);
  }
}

/** COMMIT/ROLLBACK … AND CHAIN starts the next transaction right away. */
function ending(kind: "commit" | "rollback", words: readonly string[]): TransactionEffect {
  for (let i = 1; i < words.length - 1; i++)
    if (words[i] === "AND" && words[i + 1] === "CHAIN") return "begin";
  return kind;
}

/** ROLLBACK [WORK | TRANSACTION | TRAN] TO [SAVEPOINT] name keeps the transaction open. */
function toSavepoint(words: readonly string[]): boolean {
  return words[1] === "TO" || (TRAN_WORDS.has(words[1] ?? "") && words[2] === "TO");
}

function postgresEffect(words: readonly string[]): TransactionEffect | null {
  const [first, second = ""] = words;
  switch (first) {
    case "BEGIN":
      // BEGIN ATOMIC only appears in SQL-standard function bodies; PL/pgSQL
      // blocks live inside DO / CREATE FUNCTION strings.
      return second === "ATOMIC" ? null : "begin";
    case "START":
      return second === "TRANSACTION" ? "begin" : null;
    case "COMMIT":
    case "END":
      return second === "PREPARED" ? null : ending("commit", words);
    case "ROLLBACK":
    case "ABORT":
      return second === "PREPARED" || toSavepoint(words) ? null : ending("rollback", words);
    case "PREPARE":
      // Two-phase commit: the transaction leaves the session.
      return second === "TRANSACTION" ? "commit" : null;
    default:
      return null;
  }
}

function sqliteEffect(words: readonly string[]): TransactionEffect | null {
  switch (words[0]) {
    case "BEGIN":
      return "begin";
    case "COMMIT":
    case "END":
      return "commit";
    case "ROLLBACK":
      return toSavepoint(words) ? null : "rollback";
    default:
      return null;
  }
}

function mysqlEffect(words: readonly string[]): TransactionEffect | null {
  const [first, second = ""] = words;
  switch (first) {
    case "BEGIN":
      // BEGIN NOT ATOMIC … END is a MariaDB compound statement.
      return second === "" || second === "WORK" ? "begin" : null;
    case "START":
      if (second === "TRANSACTION") return "begin";
      return second === "SLAVE" || second === "REPLICA" ? "implicit-commit" : null;
    case "COMMIT":
      return ending("commit", words);
    case "ROLLBACK":
      return toSavepoint(words) ? null : ending("rollback", words);
    default:
      return mysqlImplicitCommit(words) ? "implicit-commit" : null;
  }
}

/**
 * Statements listed under "Statements That Cause an Implicit Commit" in the
 * MySQL manual: DDL (except temporary tables), account management, LOCK
 * TABLES, administrative and replication statements. `SET autocommit = 1`
 * commits only when autocommit was off, so it is left out.
 */
function mysqlImplicitCommit(words: readonly string[]): boolean {
  const [first, second = ""] = words;
  if (first === "CREATE" || first === "DROP") return !words.slice(1, 5).includes("TEMPORARY");
  if (MYSQL_IMPLICIT.has(first)) return true;
  switch (first) {
    case "ANALYZE":
    case "CHECK":
      // ANALYZE SELECT (MariaDB) only explains.
      return words.slice(1, 3).includes("TABLE");
    case "LOCK":
      return second === "TABLE" || second === "TABLES";
    case "LOAD":
      return second === "INDEX";
    case "RESET":
      return second !== "PERSIST";
    case "STOP":
      return second === "SLAVE" || second === "REPLICA";
    case "CHANGE":
      return second === "MASTER" || second === "REPLICATION";
    case "SET":
      return second === "PASSWORD";
    default:
      return false;
  }
}

/**
 * T-SQL runs several statements without semicolons, so the whole segment is
 * scanned. Module definitions (procedures, triggers, …) only store their body.
 * `ROLLBACK TRAN name` may target a savepoint and counts as unknown; COMMIT is
 * taken as ending the transaction even when it only lowers @@TRANCOUNT.
 */
function tsqlEffect(tokens: readonly Token[], words: readonly string[]): TransactionEffect | null {
  if ((words[0] === "CREATE" || words[0] === "ALTER") && words.slice(1, 4).some((w) => TSQL_MODULES.has(w)))
    return null;
  let effect: TransactionEffect | null = null;
  for (let i = 0; i < words.length; i++) {
    const next = words[i + 1] ?? "";
    if (words[i] === "BEGIN" && TSQL_BEGIN.has(next)) effect = "begin";
    else if (words[i] === "COMMIT") effect = "commit";
    else if (words[i] === "ROLLBACK" && !rollsBackToName(tokens, words, i)) effect = "rollback";
  }
  return effect;
}

function rollsBackToName(tokens: readonly Token[], words: readonly string[], at: number): boolean {
  if (words[at + 1] !== "TRAN" && words[at + 1] !== "TRANSACTION") return false;
  const name = tokens[at + 2];
  if (!name) return false;
  if (name.kind === "quoted") return true;
  return name.kind === "word" && !TSQL_STATEMENT_WORDS.has(words[at + 2]);
}
