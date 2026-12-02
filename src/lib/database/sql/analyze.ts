// Read-only and danger classification of one statement. Conservative: a
// statement is read-only only when it is a known reading statement without
// any writing construct; everything unknown counts as a write.
//
// Known limitation: user-defined functions called from a SELECT can write.
// PostgreSQL and MySQL/MariaDB sessions are additionally opened read-only by
// the backend, so this guard is the last line only for SQL Server, whose
// batches are checked statement by statement (see tsqlReadOnly).
import type { DatabaseEngine } from "../gridEdits.ts";
import type { DangerReason } from "../types.ts";
import { keyword, unquote, type Token } from "./lexer.ts";

export interface StatementAnalysis {
  kind: string;
  readOnly: boolean;
  dangers: DangerReason[];
}

const QUERY_STARTS = new Set(["SELECT", "WITH", "VALUES", "TABLE"]);
const ALWAYS_READ = new Set(["SHOW", "HELP", "USE"]);
const EXPLAINS = new Set(["EXPLAIN", "DESCRIBE", "DESC"]);
const DML = new Set(["INSERT", "UPDATE", "DELETE", "MERGE", "UPSERT", "REPLACE", "INTO"]);
/** Reserved T-SQL words that start another statement unless called like a function. */
const TSQL_STATEMENTS = new Set([
  "CREATE", "ALTER", "DROP", "TRUNCATE", "GRANT", "REVOKE", "DENY",
  "KILL", "SHUTDOWN", "DBCC", "BACKUP", "RESTORE", "RECONFIGURE", "BULK", "WRITETEXT",
  "UPDATETEXT", "SETUSER", "CHECKPOINT", "SET", "BEGIN", "COMMIT", "ROLLBACK", "SAVE",
]);
/**
 * T-SQL words that run other code (also on linked servers), write the error
 * log or block wherever they appear, called like a function or not.
 */
const TSQL_ANYWHERE = new Set([
  "EXEC", "EXECUTE", "OPENQUERY", "OPENROWSET", "OPENDATASOURCE", "RAISERROR", "WAITFOR",
]);
const SIDE_EFFECT_FUNCTIONS = new Set([
  "nextval", "setval", "set_config", "pg_terminate_backend", "pg_cancel_backend",
  "pg_reload_conf", "pg_rotate_logfile", "pg_switch_wal", "pg_promote", "pg_notify",
  "pg_logical_emit_message", "pg_import_system_collations", "pg_backup_start",
  "pg_backup_stop", "pg_start_backup", "pg_stop_backup", "lowrite", "dblink",
  "dblink_exec", "get_lock", "release_lock", "release_all_locks", "load_extension",
  "sys_exec", "sys_eval", "writefile",
]);
const SIDE_EFFECT_PREFIXES = [
  "pg_advisory_", "pg_try_advisory_", "lo_", "pg_stat_reset", "pg_replication_origin_",
  "pg_create_", "pg_drop_", "pg_file_", "pg_wal_replay_", "pg_stat_statements_reset",
];

function isFunctionCall(tokens: readonly Token[], i: number): boolean {
  const next = tokens[i + 1];
  return !!next && next.kind === "punct" && next.text === "(";
}

function punct(token: Token | undefined, text: string): boolean {
  return !!token && token.kind === "punct" && token.text === text;
}

function sideEffectCall(tokens: readonly Token[], i: number): boolean {
  if (!isFunctionCall(tokens, i)) return false;
  const name = tokens[i].text.toLowerCase();
  return SIDE_EFFECT_FUNCTIONS.has(name) || SIDE_EFFECT_PREFIXES.some((p) => name.startsWith(p));
}

/** Writing constructs inside an otherwise reading statement. */
export function hasWriteMarker(engine: DatabaseEngine, tokens: readonly Token[]): boolean {
  for (let i = 0; i < tokens.length; i++) {
    if (engine === "sqlserver" && tsqlWriteMarker(tokens, i)) return true;
    const word = keyword(tokens[i]);
    if (!word) continue;
    const call = isFunctionCall(tokens, i);
    if (DML.has(word) && !call) return true;
    if (word === "SHARE" && ["FOR", "KEY", "IN"].includes(keyword(tokens[i - 1]))) return true;
    if (word === "NEXT" && keyword(tokens[i + 1]) === "VALUE") return true;
    if (sideEffectCall(tokens, i)) return true;
  }
  return false;
}

/**
 * SQL Server constructs that write or run other code wherever they appear:
 * EXEC, linked-server rowsets, `sp_`/`xp_` calls (also `[sp_x](...)`), JDBC
 * `{call ...}` escapes and reserved statement words after the first token.
 */
function tsqlWriteMarker(tokens: readonly Token[], i: number): boolean {
  const token = tokens[i];
  if (punct(token, "{")) return keyword(tokens[i + 1]) === "CALL" || tokens[i + 1]?.text === "?";
  const call = isFunctionCall(tokens, i);
  if (call && (token.kind === "word" || token.kind === "quoted") && /^[sx]p_/i.test(unquote(token)))
    return true;
  const word = keyword(token);
  return TSQL_ANYWHERE.has(word) || (i > 0 && !call && TSQL_STATEMENTS.has(word));
}

/** Skips EXPLAIN options; returns where the explained statement starts and whether it runs. */
function explainTarget(tokens: readonly Token[], start: number): { at: number; analyze: boolean } {
  let i = start + 1;
  let analyze = false;
  if (punct(tokens[i], "(")) {
    let depth = 0;
    for (; i < tokens.length; i++) {
      if (punct(tokens[i], "(")) depth++;
      else if (punct(tokens[i], ")") && --depth === 0) break;
      else if (keyword(tokens[i]) === "ANALYZE") {
        const value = tokens[i + 1]?.text.toUpperCase() ?? "";
        if (!["FALSE", "OFF", "0"].includes(value)) analyze = true;
      }
    }
    i++;
  }
  for (; i < tokens.length; i++) {
    const word = keyword(tokens[i]);
    if (word === "ANALYZE") analyze = true;
    else if (word === "FORMAT") i += punct(tokens[i + 1], "=") || tokens[i + 1]?.text === "=" ? 2 : 1;
    else if (!["VERBOSE", "EXTENDED", "PARTITIONS", "QUERY", "PLAN"].includes(word)) break;
  }
  return { at: i, analyze };
}

function firstWordIndex(tokens: readonly Token[]): number {
  let i = 0;
  while (punct(tokens[i], "(")) i++;
  return i;
}

/** Analyses one statement given as code tokens (no whitespace or comments). */
export function analyzeStatement(engine: DatabaseEngine, tokens: readonly Token[]): StatementAnalysis {
  const at = firstWordIndex(tokens);
  const head = tokens[at];
  const kind = head ? keyword(head) || head.text.toUpperCase() : "";
  return { kind, readOnly: readOnly(engine, tokens, at), dangers: dangers(engine, tokens) };
}

function readOnly(engine: DatabaseEngine, tokens: readonly Token[], at: number): boolean {
  if (engine === "sqlserver") return tsqlReadOnly(tokens);
  const word = keyword(tokens[at]);
  if (QUERY_STARTS.has(word) || word === "DECLARE") return !hasWriteMarker(engine, tokens);
  if (ALWAYS_READ.has(word)) return true;
  if (EXPLAINS.has(word)) {
    const target = explainTarget(tokens, at);
    return !target.analyze || readOnly(engine, tokens.slice(target.at), 0);
  }
  if (word === "ANALYZE" && (engine === "mysql" || engine === "mariadb")) {
    const target = explainTarget(tokens, at);
    const inner = keyword(tokens[target.at]);
    return ["SELECT", "WITH", "VALUES"].includes(inner) && readOnly(engine, tokens.slice(target.at), 0);
  }
  if (word === "PRAGMA") return engine === "sqlite" && pragmaReadOnly(tokens.slice(at));
  if (word === "SET") return setReadOnly(engine, tokens.slice(at));
  return false;
}

/** Statement-level danger reasons (UPDATE/DELETE without WHERE, DROP, TRUNCATE, ALTER). */
function dangers(engine: DatabaseEngine, tokens: readonly Token[]): DangerReason[] {
  const at = firstWordIndex(tokens);
  const first = keyword(tokens[at]);
  if (EXPLAINS.has(first) || (first === "ANALYZE" && engine !== "postgresql")) {
    const target = explainTarget(tokens, at);
    const runs = first === "ANALYZE" || target.analyze;
    return runs && target.at < tokens.length ? dangers(engine, tokens.slice(target.at)) : [];
  }
  if (first === "CREATE") return [];
  const found = new Set<DangerReason>();
  for (let i = at; i < tokens.length; i++) {
    const word = keyword(tokens[i]);
    if (isFunctionCall(tokens, i)) continue;
    if (word === "DROP") found.add("drop");
    else if (word === "TRUNCATE") found.add("truncate");
    else if (word === "ALTER") found.add("alter");
    else if ((word === "UPDATE" || word === "DELETE") && dmlVerb(engine, tokens, i)) {
      if (!whereFollows(tokens, i)) found.add(word === "UPDATE" ? "update-without-where" : "delete-without-where");
    }
  }
  if (first === "ALTER") return [...found].filter((d) => d !== "update-without-where" && d !== "delete-without-where");
  return [...found];
}

const NOT_A_VERB = new Set(["FOR", "ON", "KEY", "DO", "THEN", "OF", "GRANT", "REVOKE", "DENY", "AFTER", "BEFORE", "INSTEAD", "AND", "OR"]);

/** True when UPDATE/DELETE at `i` starts a data-changing statement. */
function dmlVerb(engine: DatabaseEngine, tokens: readonly Token[], i: number): boolean {
  const prev = tokens[i - 1];
  if (!prev || punct(prev, "(") || punct(prev, ")") || punct(prev, ";")) return true;
  if (engine !== "sqlserver") return false;
  return !punct(prev, ",") && !NOT_A_VERB.has(keyword(prev));
}

/** Whether a WHERE follows at the verb's nesting level before its scope ends. */
function whereFollows(tokens: readonly Token[], i: number): boolean {
  let depth = 0;
  for (let j = i + 1; j < tokens.length; j++) {
    if (punct(tokens[j], "(")) depth++;
    else if (punct(tokens[j], ")") && --depth < 0) return false;
    else if (punct(tokens[j], ";") && depth === 0) return false;
    else if (depth === 0 && keyword(tokens[j]) === "WHERE") return true;
  }
  return false;
}

const TABLE_VALUED_PRAGMAS = new Set([
  "table_info", "table_xinfo", "index_list", "index_info", "index_xinfo", "foreign_key_list",
  "foreign_key_check", "integrity_check", "quick_check", "table_list",
]);
const READ_PRAGMAS = new Set([
  ...TABLE_VALUED_PRAGMAS, "application_id", "auto_vacuum", "automatic_index", "busy_timeout",
  "cache_size", "cache_spill", "cell_size_check", "checkpoint_fullfsync", "collation_list",
  "compile_options", "data_version", "database_list", "defer_foreign_keys", "encoding",
  "foreign_keys", "freelist_count", "fullfsync", "function_list", "hard_heap_limit",
  "ignore_check_constraints", "journal_mode", "journal_size_limit", "legacy_alter_table",
  "locking_mode", "max_page_count", "mmap_size", "module_list", "page_count", "page_size",
  "pragma_list", "query_only", "read_uncommitted", "recursive_triggers",
  "reverse_unordered_selects", "schema_version", "secure_delete", "soft_heap_limit",
  "synchronous", "temp_store", "threads", "trusted_schema", "user_version", "wal_autocheckpoint",
]);

/** `PRAGMA x` and table-valued pragmas read; `PRAGMA x = y` and `PRAGMA x(y)` setters write. */
function pragmaReadOnly(tokens: readonly Token[]): boolean {
  if (tokens.some((t) => t.text === "=")) return false;
  let i = 1;
  if (punct(tokens[i + 1], ".")) i += 2;
  const name = (tokens[i]?.text ?? "").toLowerCase();
  return punct(tokens[i + 1], "(") ? TABLE_VALUED_PRAGMAS.has(name) : READ_PRAGMAS.has(name);
}

const MYSQL_SET = new Set([
  "names", "character", "charset", "time_zone", "sql_mode", "max_execution_time",
  "sql_select_limit", "profiling", "optimizer_switch", "group_concat_max_len",
  "transaction", "lc_time_names", "div_precision_increment", "net_read_timeout",
  "net_write_timeout", "wait_timeout", "interactive_timeout", "innodb_lock_wait_timeout",
  "lock_wait_timeout", "long_query_time", "collation_connection", "character_set_client",
  "character_set_results", "character_set_connection", "cte_max_recursion_depth",
  "sort_buffer_size", "join_buffer_size", "sql_big_selects", "sql_safe_updates",
  "eq_range_index_dive_limit", "max_sort_length", "transaction_isolation", "tx_isolation",
  "max_statement_time",
]);
const HARMLESS_SET: Record<DatabaseEngine, ReadonlySet<string>> = {
  postgresql: new Set([
    "search_path", "schema", "time", "timezone", "datestyle", "intervalstyle", "statement_timeout",
    "lock_timeout", "idle_in_transaction_session_timeout", "idle_session_timeout",
    "application_name", "client_encoding", "names", "client_min_messages", "extra_float_digits",
    "bytea_output", "work_mem", "maintenance_work_mem", "random_page_cost", "seq_page_cost",
    "effective_cache_size", "jit", "from_collapse_limit", "join_collapse_limit",
    "max_parallel_workers_per_gather", "plan_cache_mode", "constraint_exclusion",
    "cursor_tuple_fraction", "default_statistics_target", "lc_monetary", "lc_numeric",
    "lc_time", "xmlbinary", "xmloption", "transaction", "constraints", "characteristics",
  ]),
  mysql: MYSQL_SET,
  mariadb: MYSQL_SET,
  sqlserver: new Set([
    "nocount", "statistics", "showplan_text", "showplan_all", "showplan_xml", "ansi_nulls",
    "ansi_padding", "ansi_warnings", "ansi_null_dflt_on", "ansi_null_dflt_off",
    "ansi_defaults", "arithabort", "arithignore", "concat_null_yields_null",
    "quoted_identifier", "numeric_roundabort", "language", "dateformat", "datefirst",
    "deadlock_priority", "lock_timeout", "rowcount", "textsize", "transaction",
    "query_governor_cost_limit", "fmtonly", "noexec", "parseonly", "forceplan", "xact_abort",
    "context_info",
  ]),
  sqlite: new Set(),
};
const HARMLESS_SET_PREFIXES = ["enable_", "jit_", "geqo", "cpu_", "optimizer_"];

/** Session settings that cannot change data or lift the read-only mode. */
function setReadOnly(engine: DatabaseEngine, tokens: readonly Token[]): boolean {
  if (hasWriteMarker(engine, tokens.slice(1))) return false;
  const words = tokens.map((t) => t.text.toUpperCase());
  const joined = " " + words.join(" ") + " ";
  if (/ READ WRITE | GLOBAL | PERSIST | PERSIST_ONLY | PASSWORD | ROLE | AUTHORIZATION /.test(joined))
    return false;
  if (words.some((w) => w.startsWith("@@GLOBAL.") || w.includes("READ_ONLY"))) return false;
  let i = 1;
  while (["SESSION", "LOCAL"].includes(keyword(tokens[i]))) i++;
  const target = tokens[i];
  if (!target) return false;
  if (target.kind === "variable" && !target.text.startsWith("@@")) return true;
  if (engine === "sqlserver" && target.text.startsWith("@") && !target.text.startsWith("@@")) return true;
  const name = target.text.replace(/^@@(?:session\.|local\.)?/i, "").toLowerCase();
  return HARMLESS_SET[engine].has(name) || HARMLESS_SET_PREFIXES.some((p) => name.startsWith(p));
}

// ---- SQL Server -------------------------------------------------------------
// T-SQL needs no `;` between statements, so anything may follow a reading
// statement (`SELECT 1 DISABLE TRIGGER t ON x`). A unit is read-only only when
// it splits completely into known reading statements: queries (SELECT, WITH,
// VALUES, parenthesized), DECLARE, PRINT, harmless SET, USE and (Azure
// Synapse) EXPLAIN. Inside a query, only the keywords below continue it; any
// other top-level word where the query could end is its alias (once, in the
// select list, FROM clause or DECLARE list) or starts the next statement,
// which must itself be a known reading one.

/** Keywords that need an operand (name, literal, expression or clause) after them. */
const TSQL_OPERAND_NEXT = new Set([
  "SELECT", "DISTINCT", "TOP", "PERCENT", "TIES", "WITH", "FROM", "WHERE", "GROUP", "BY",
  "HAVING", "ORDER", "UNION", "EXCEPT", "INTERSECT", "INNER", "LEFT", "RIGHT", "FULL", "OUTER",
  "CROSS", "JOIN", "APPLY", "ON", "AND", "OR", "NOT", "IS", "IN", "LIKE", "BETWEEN", "ESCAPE",
  "EXISTS", "SOME", "ANY", "AS", "COLLATE", "OVER", "PARTITION", "WITHIN", "WINDOW", "OPTION",
  "FOR", "OFFSET", "FETCH", "NEXT", "FIRST", "PIVOT", "UNPIVOT", "TABLESAMPLE", "REPEATABLE",
  "VALUES", "OF", "TO", "CONTAINED", "SYSTEM_TIME", "BINARY", "GROUPING", "SETS",
]);
/** Keywords after which the query may end (ORDER BY ... DESC, FOR XML PATH, OFFSET n ROWS). */
const TSQL_CLAUSE_END = new Set([
  "ALL", "ASC", "DESC", "ROWS", "ROW", "ONLY", "ROLLUP", "CUBE", "TABLE", "XML", "JSON",
  "BROWSE", "PATH", "AUTO", "RAW", "EXPLICIT", "ROOT", "TYPE", "ELEMENTS", "XSINIL", "ABSENT",
  "BASE64", "XMLDATA", "XMLSCHEMA", "INCLUDE_NULL_VALUES", "WITHOUT_ARRAY_WRAPPER",
]);
/** Words that start a T-SQL statement, so they never act as an alias. */
const TSQL_STATEMENT_STARTS = new Set([
  ...TSQL_STATEMENTS, ...TSQL_ANYWHERE, "THROW", "SEND", "RECEIVE", "GET", "MOVE", "ENABLE",
  "DISABLE", "END", "IF", "ELSE", "WHILE", "BREAK", "CONTINUE", "RETURN", "GOTO", "OPEN",
  "CLOSE", "FETCH", "DEALLOCATE", "DECLARE", "PRINT", "USE", "REVERT", "READTEXT", "INSERT",
  "UPDATE", "DELETE", "MERGE", "COPY", "RENAME", "ADD", "TRY", "CATCH", "DUMP", "LOAD", "EXPLAIN",
]);
const TSQL_FROM_CLAUSE = new Set([
  "FROM", "JOIN", "APPLY", "PIVOT", "UNPIVOT", "INNER", "LEFT", "RIGHT", "FULL", "OUTER", "CROSS",
]);
const TSQL_OTHER_CLAUSE = new Set([
  "WHERE", "HAVING", "ON", "GROUP", "ORDER", "OPTION", "UNION", "EXCEPT", "INTERSECT", "OFFSET", "WINDOW",
]);

/** Where aliases may follow an operand: select list, FROM clause, DECLARE list or nowhere. */
type Clause = "select" | "from" | "declare" | "other";

/** Scanner position at parenthesis depth 0, outside CASE...END. */
interface TsqlScan {
  /** An operand must follow: a word here is a name, never a new statement. */
  expect: boolean;
  /** The next token is a part of a qualified name (it follows a `.`). */
  member: boolean;
  /** The next name follows AS, so it is the alias. */
  asName: boolean;
  /** The current operand already has its alias. */
  aliased: boolean;
  clause: Clause;
  /** OFFSET was seen, so FETCH NEXT ... continues the query. */
  offset: boolean;
}

/** SQL Server: no write markers and every statement of the unit is a reading one. */
function tsqlReadOnly(tokens: readonly Token[]): boolean {
  if (hasWriteMarker("sqlserver", tokens)) return false;
  for (let i = 0; i < tokens.length; ) {
    const end = tsqlStatementEnd(tokens, i);
    if (end <= i) return false;
    i = end;
  }
  return true;
}

/** End of the reading statement starting at `i`; -1 for any other statement. */
function tsqlStatementEnd(tokens: readonly Token[], i: number): number {
  const token = tokens[i];
  if (punct(token, ";")) return i + 1;
  if (punct(token, "(")) return tsqlQueryEnd(tokens, i, "other");
  switch (keyword(token)) {
    case "SELECT":
    case "WITH":
    case "VALUES":
      return tsqlQueryEnd(tokens, i, "other");
    case "DECLARE":
      return tsqlQueryEnd(tokens, i + 1, "declare");
    case "PRINT":
      return tsqlQueryEnd(tokens, i + 1, "other");
    case "SET":
      return tsqlSetEnd(tokens, i);
    case "USE":
      return tokens[i + 1]?.kind === "word" || tokens[i + 1]?.kind === "quoted" ? i + 2 : -1;
    case "EXPLAIN":
      return keyword(tokens[i + 1]) === "WITH_RECOMMENDATIONS" ? i + 2 : i + 1;
    default:
      return -1;
  }
}

/**
 * End of the query, expression or DECLARE list starting at `start`: the index
 * of the first top-level token that cannot continue it, or -1 when its
 * parentheses or CASE...END do not balance.
 */
function tsqlQueryEnd(tokens: readonly Token[], start: number, clause: Clause): number {
  const scan: TsqlScan = {
    expect: true, member: false, asName: false, aliased: false, clause, offset: false,
  };
  let depth = 0;
  let cases = 0;
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i];
    const word = punct(tokens[i - 1], ".") ? "" : keyword(token);
    if (punct(token, "(") || punct(token, "{")) depth++;
    else if (punct(token, ")") || punct(token, "}")) {
      if (--depth < 0) return -1;
      if (depth === 0 && cases === 0) completeOperand(scan, false);
    } else if (depth > 0) continue;
    else if (word === "CASE") cases++;
    else if (cases > 0) {
      if (word === "END" && --cases === 0) completeOperand(scan, false);
    } else {
      const used = tsqlStep(tokens, i, scan);
      if (used < 0) return i;
      i += used;
    }
  }
  return depth === 0 && cases === 0 ? tokens.length : -1;
}

/**
 * Handles one top-level token: the number of further tokens it used, or -1
 * when the statement ends before it.
 */
function tsqlStep(tokens: readonly Token[], i: number, scan: TsqlScan): number {
  const token = tokens[i];
  if (punct(token, ";")) return -1;
  if (punct(token, ",")) return expectOperand(scan, false);
  if (punct(token, ".")) {
    scan.expect = true;
    scan.member = true;
    return 0;
  }
  if (token.kind === "op") {
    // `*` where an operand belongs is the star (`SELECT *`, `t.*`); `?` is a JDBC parameter.
    if (token.text === "?" || (token.text === "*" && scan.expect)) return operand(scan, false);
    return expectOperand(scan, false);
  }
  if (token.kind === "word") return tsqlWord(tokens, i, scan);
  if (token.kind === "string" || token.kind === "quoted") return operand(scan, true);
  if (token.kind === "number" || token.kind === "param" || token.kind === "variable")
    return operand(scan, false);
  return -1;
}

function tsqlWord(tokens: readonly Token[], i: number, scan: TsqlScan): number {
  const word = keyword(tokens[i]);
  if (scan.member || /^[@#]/.test(word)) return operand(scan, false);
  const prev = keyword(tokens[i - 1]);
  switch (word) {
    case "NULL":
      return operand(scan, false);
    case "WHEN":
    case "THEN":
    case "ELSE":
    case "END":
      return -1;
    case "SELECT":
    case "VALUES":
      if (!scan.expect) return -1;
      break;
    case "FETCH":
      if (!scan.offset || (prev !== "ROWS" && prev !== "ROW")) return -1;
      break;
    case "LEFT":
    case "RIGHT":
      if (punct(tokens[i + 1], "(")) return operand(scan, false);
      break;
    case "AT":
      if (keyword(tokens[i + 1]) === "TIME" && keyword(tokens[i + 2]) === "ZONE")
        return expectOperand(scan, false) + 2;
      break;
  }
  if (TSQL_OPERAND_NEXT.has(word)) {
    scan.clause = nextClause(word, prev, scan.clause);
    scan.offset ||= word === "OFFSET";
    return expectOperand(scan, word === "AS");
  }
  if (TSQL_CLAUSE_END.has(word)) return completeOperand(scan, false);
  return operand(scan, !TSQL_STATEMENT_STARTS.has(word) && !/^[SX]P_/.test(word));
}

function nextClause(word: string, prev: string, clause: Clause): Clause {
  if (word === "SELECT") return "select";
  // IS DISTINCT FROM and WITHIN GROUP stay in their clause.
  if ((word === "FROM" && prev === "DISTINCT") || (word === "GROUP" && prev === "WITHIN")) return clause;
  if (TSQL_FROM_CLAUSE.has(word)) return "from";
  return TSQL_OTHER_CLAUSE.has(word) ? "other" : clause;
}

function expectOperand(scan: TsqlScan, asName: boolean): number {
  Object.assign(scan, { expect: true, member: false, asName, aliased: false });
  return 0;
}

function completeOperand(scan: TsqlScan, aliased: boolean): number {
  Object.assign(scan, { expect: false, member: false, asName: false, aliased });
  return 0;
}

/**
 * A name, literal or variable: an operand where one is expected, else an
 * alias where one may stand; otherwise the statement ends before it.
 */
function operand(scan: TsqlScan, aliasable: boolean): number {
  if (scan.expect || scan.member) return completeOperand(scan, scan.asName);
  if (!aliasable || scan.aliased || scan.clause === "other") return -1;
  scan.aliased = true;
  return 0;
}

const TSQL_SET_VALUES = new Set([
  "LANGUAGE", "DATEFORMAT", "DATEFIRST", "DEADLOCK_PRIORITY", "LOCK_TIMEOUT", "ROWCOUNT",
  "TEXTSIZE", "QUERY_GOVERNOR_COST_LIMIT", "CONTEXT_INFO",
]);
const TSQL_STATISTICS = new Set(["IO", "TIME", "PROFILE", "XML"]);
const TSQL_ISOLATION = [
  ["READ", "UNCOMMITTED"], ["READ", "COMMITTED"], ["REPEATABLE", "READ"], ["SNAPSHOT"], ["SERIALIZABLE"],
];

/** End of `SET @var = expression` or of a harmless `SET option ...`; -1 otherwise. */
function tsqlSetEnd(tokens: readonly Token[], i: number): number {
  const target = tokens[i + 1];
  if (target?.kind === "word" && /^@[^@]/.test(target.text)) return tsqlQueryEnd(tokens, i + 1, "other");
  const end = tsqlSetOptionEnd(tokens, i + 1);
  return end > i && setReadOnly("sqlserver", tokens.slice(i, end)) ? end : -1;
}

/**
 * End of the option part of `SET TRANSACTION ISOLATION LEVEL ...`,
 * `SET option value` or `SET option [, option ...] ON|OFF`; -1 for other shapes.
 */
function tsqlSetOptionEnd(tokens: readonly Token[], at: number): number {
  const option = keyword(tokens[at]);
  if (option === "TRANSACTION") {
    if (keyword(tokens[at + 1]) !== "ISOLATION" || keyword(tokens[at + 2]) !== "LEVEL") return -1;
    const level = TSQL_ISOLATION.find((words) => words.every((w, n) => keyword(tokens[at + 3 + n]) === w));
    return level ? at + 3 + level.length : -1;
  }
  if (TSQL_SET_VALUES.has(option)) {
    const value = tokens[at + 1]?.text === "-" ? at + 2 : at + 1;
    return ["word", "number", "string"].includes(tokens[value]?.kind ?? "") ? value + 1 : -1;
  }
  const statistics = option === "STATISTICS";
  const known = (word: string) =>
    statistics ? TSQL_STATISTICS.has(word) : HARMLESS_SET.sqlserver.has(word.toLowerCase());
  let i = statistics ? at + 1 : at;
  while (known(keyword(tokens[i])) && punct(tokens[i + 1], ",")) i += 2;
  if (!known(keyword(tokens[i]))) return -1;
  return ["ON", "OFF"].includes(keyword(tokens[i + 1])) ? i + 2 : -1;
}
