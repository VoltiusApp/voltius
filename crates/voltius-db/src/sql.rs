use crate::edit::invalid;
use crate::{DbError, Engine};
use serde::Serialize;
use std::ops::Range;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    Word,
    Quoted,
    Punct(u8),
}

#[derive(Clone, Copy, Debug)]
struct Token {
    kind: Kind,
    start: usize,
    end: usize,
    // First after a MySQL executable comment opens or closes: a statement may start here.
    edge: bool,
}

#[derive(Clone)]
struct Lexer<'a> {
    engine: Engine,
    sql: &'a str,
    bytes: &'a [u8],
    pos: usize,
    exec_comments: usize,
    backslash: bool,
    unterminated: bool,
    edge: bool,
    // Saw a MySQL executable comment, whose body the server's version runs or skips.
    conditional: bool,
}

pub(crate) fn is_mysql(engine: Engine) -> bool {
    matches!(engine, Engine::Mysql | Engine::Mariadb)
}

// On PostgreSQL `@` is an operator character, so `@$1` is `@ $1`.
fn word_byte(engine: Engine, b: u8) -> bool {
    let at = b == b'@' && engine != Engine::Postgres;
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$' || at || b >= 0x80
}

fn blank(b: u8) -> bool {
    b.is_ascii_whitespace() || b.is_ascii_control()
}

fn is_any(word: &str, keywords: &[&str]) -> bool {
    keywords.iter().any(|k| word.eq_ignore_ascii_case(k))
}

// T-SQL needs no separator, so any of these anywhere starts a statement of its own.
#[rustfmt::skip]
const MSSQL_DENIED: &[&str] = &[
    "DROP", "TRUNCATE", "ALTER", "CREATE", "INSERT", "UPDATE", "DELETE", "MERGE", "EXEC",
    "EXECUTE", "GRANT", "REVOKE", "DENY", "COMMIT", "ROLLBACK", "SAVE", "BEGIN", "BACKUP",
    "RESTORE", "DBCC", "KILL", "SHUTDOWN", "BULK", "OPENROWSET", "OPENQUERY", "OPENDATASOURCE",
    "RECONFIGURE", "USE", "SET", "INTO", "CHECKPOINT", "WRITETEXT", "UPDATETEXT", "SETUSER",
];

// Effects that outlive the rolled-back transaction, or reach past the session.
#[rustfmt::skip]
const POSTGRES_DENIED_CALLS: &[&str] = &[
    "set_config", "lo_import", "lo_export", "lo_unlink", "lo_from_bytea", "lo_put",
    "pg_terminate_backend", "pg_cancel_backend", "pg_reload_conf", "pg_rotate_logfile",
    "pg_switch_wal", "pg_create_restore_point", "nextval", "setval", "pg_advisory_lock",
    "pg_advisory_lock_shared", "pg_try_advisory_lock", "pg_try_advisory_lock_shared",
    "pg_advisory_unlock", "pg_advisory_unlock_shared", "pg_advisory_unlock_all", "pg_promote",
    "pg_wal_replay_pause", "pg_wal_replay_resume", "pg_logical_emit_message", "pg_file_write",
    "pg_file_rename", "pg_file_unlink", "pg_create_physical_replication_slot",
    "pg_create_logical_replication_slot", "pg_copy_physical_replication_slot",
    "pg_copy_logical_replication_slot", "pg_drop_replication_slot", "pg_replication_slot_advance",
    "pg_logical_slot_get_changes", "pg_logical_slot_get_binary_changes",
];

// These run SQL held in a string, where no check here can see it.
#[rustfmt::skip]
const POSTGRES_SQL_RUNNERS: &[&str] = &[
    "query_to_xml", "query_to_xmlschema", "query_to_xml_and_xmlschema", "ts_stat", "crosstab",
    "crosstab2", "crosstab3", "crosstab4", "crosstabn", "connectby", "xpath_table",
];

const POSTGRES_DENIED_PREFIXES: &[&str] = &["dblink", "pg_stat_reset", "pg_replication_origin_"];

// query_only does not stop pragmas that change connection flags, so only these pass.
#[rustfmt::skip]
const SQLITE_READ_PRAGMAS: &[&str] = &[
    "table_info", "table_xinfo", "index_list", "index_info", "index_xinfo", "foreign_key_list",
    "database_list", "table_list", "collation_list", "function_list", "module_list", "pragma_list",
    "compile_options", "integrity_check", "quick_check", "foreign_key_check",
];

// These set their value when given one.
#[rustfmt::skip]
const SQLITE_VALUE_PRAGMAS: &[&str] = &[
    "schema_version", "user_version", "application_id", "data_version", "page_count",
    "freelist_count",
];

// Sequences advance outside the transaction.
const NEXT_VALUE_FOR: &[&str] = &["NEXT", "VALUE", "FOR"];

// Named locks belong to the session, not the transaction.
const MYSQL_DENIED_CALLS: &[&str] = &["get_lock", "release_lock", "release_all_locks"];

#[rustfmt::skip]
const EXPLAINABLE: &[&str] = &[
    "SELECT", "WITH", "VALUES", "TABLE", "INSERT", "UPDATE", "DELETE", "MERGE", "REPLACE",
];

// SHOWPLAN plans these without running them; any other MSSQL_DENIED word refuses the plan.
const MSSQL_PLANNED: &[&str] = &["INSERT", "UPDATE", "DELETE", "MERGE", "INTO"];

// Before UPDATE or DELETE these make a clause (FOR UPDATE, ON DELETE), not a statement.
#[rustfmt::skip]
const CLAUSE_LEADS: &[&str] = &[
    "ON", "FOR", "KEY", "DO", "OF", "OR", "BEFORE", "AFTER", "INSTEAD", "GRANT", "DENY", "REVOKE",
];

// Only these CREATE statements hold BEGIN ... END bodies with `;` inside.
const ROUTINE_KINDS: &[&str] = &["PROCEDURE", "PROC", "FUNCTION", "TRIGGER", "EVENT"];

#[rustfmt::skip]
const STATEMENT_VERBS: &[&str] = &[
    "SELECT", "INSERT", "UPDATE", "DELETE", "MERGE", "DROP", "TRUNCATE", "ALTER", "CREATE", "EXEC",
    "EXECUTE",
];

#[rustfmt::skip]
const OBJECT_KINDS: &[&str] = &[
    "TABLE", "VIEW", "INDEX", "DATABASE", "SCHEMA", "PROCEDURE", "PROC", "FUNCTION", "TRIGGER",
    "SEQUENCE", "TYPE", "USER", "LOGIN", "ROLE", "SYNONYM",
];

/// Why a typed statement asks before it runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Risk {
    Drop,
    Truncate,
    Alter,
    DeleteAll,
    UpdateAll,
}

fn postgres_denied_call(name: &str) -> bool {
    let starts_with = |prefix: &&str| {
        name.get(..prefix.len())
            .is_some_and(|start| start.eq_ignore_ascii_case(prefix))
    };
    is_any(name, POSTGRES_DENIED_CALLS)
        || is_any(name, POSTGRES_SQL_RUNNERS)
        || POSTGRES_DENIED_PREFIXES.iter().any(starts_with)
}

// Server settings can flip string escaping, so a read-only check must hold under each.
fn backslash_modes(engine: Engine) -> &'static [bool] {
    match engine {
        Engine::Postgres | Engine::Mysql | Engine::Mariadb => &[false, true],
        Engine::Mssql | Engine::Sqlite => &[false],
    }
}

fn row_lock(pair: &[&str]) -> bool {
    is_any(pair[0], &["FOR"]) && is_any(pair[1], &["UPDATE", "SHARE", "KEY", "NO"])
}

impl<'a> Lexer<'a> {
    fn new(engine: Engine, sql: &'a str, backslash: bool) -> Self {
        Self {
            engine,
            sql,
            bytes: sql.as_bytes(),
            pos: 0,
            exec_comments: 0,
            backslash,
            unterminated: false,
            edge: false,
            conditional: false,
        }
    }

    fn peek(&self, offset: usize) -> Option<u8> {
        self.bytes.get(self.pos + offset).copied()
    }

    fn skip_line(&mut self) {
        while self.peek(0).is_some_and(|b| b != b'\n') {
            self.pos += 1;
        }
    }

    fn skip_block_comment(&mut self) {
        let nests = self.engine == Engine::Postgres;
        let mut depth = 0usize;
        while self.pos < self.bytes.len() {
            match (self.peek(0), self.peek(1)) {
                (Some(b'/'), Some(b'*')) if depth == 0 || nests => {
                    depth += 1;
                    self.pos += 2;
                }
                (Some(b'*'), Some(b'/')) => {
                    depth -= 1;
                    self.pos += 2;
                    if depth == 0 {
                        return;
                    }
                }
                _ => self.pos += 1,
            }
        }
    }

    fn skip_quoted(&mut self, close: u8, backslash: bool) {
        self.pos += 1;
        while let Some(b) = self.peek(0) {
            if (backslash && b == b'\\') || (b == close && self.peek(1) == Some(close)) {
                self.pos += 2;
            } else if b == close {
                self.pos += 1;
                return;
            } else {
                self.pos += 1;
            }
        }
        self.pos = self.pos.min(self.bytes.len());
        self.unterminated = true;
    }

    fn skip_dollar_quote(&mut self) -> bool {
        let tag_len = self.bytes[self.pos + 1..]
            .iter()
            .take_while(|b| b.is_ascii_alphanumeric() || **b == b'_' || **b >= 0x80)
            .count();
        let tag_end = self.pos + 1 + tag_len;
        let starts_with_digit = self.peek(1).is_some_and(|b| b.is_ascii_digit());
        if starts_with_digit || self.bytes.get(tag_end) != Some(&b'$') {
            return false;
        }
        let tag = &self.sql[self.pos..=tag_end];
        self.pos = match self.sql[tag_end + 1..].find(tag) {
            Some(at) => tag_end + 1 + at + tag.len(),
            None => {
                self.unterminated = true;
                self.bytes.len()
            }
        };
        true
    }

    fn next_token(&mut self) -> Option<Token> {
        let mysql = is_mysql(self.engine);
        while let Some(b) = self.peek(0) {
            let start = self.pos;
            let kind = match b {
                _ if b.is_ascii_whitespace() => {
                    self.pos += 1;
                    continue;
                }
                b'-' if self.peek(1) == Some(b'-') && (!mysql || self.mysql_dash_comment()) => {
                    self.skip_line();
                    continue;
                }
                b'#' if mysql => {
                    self.skip_line();
                    continue;
                }
                b'/' if self.peek(1) == Some(b'*') => {
                    let marker = match (self.peek(2), self.peek(3)) {
                        (Some(b'!'), _) => 3,
                        (Some(b'M'), Some(b'!')) => 4,
                        _ => 0,
                    };
                    if mysql && marker > 0 {
                        self.pos += marker;
                        self.exec_comments += 1;
                        self.edge = true;
                        self.conditional = true;
                        while self.peek(0).is_some_and(|b| b.is_ascii_digit()) {
                            self.pos += 1;
                        }
                    } else {
                        self.skip_block_comment();
                    }
                    continue;
                }
                b'*' if self.exec_comments > 0 && self.peek(1) == Some(b'/') => {
                    self.exec_comments -= 1;
                    self.pos += 2;
                    self.edge = true;
                    continue;
                }
                b'\'' => {
                    self.skip_quoted(b'\'', self.backslash);
                    Kind::Quoted
                }
                b'"' => {
                    self.skip_quoted(b'"', mysql && self.backslash);
                    Kind::Quoted
                }
                b'`' if mysql || self.engine == Engine::Sqlite => {
                    self.skip_quoted(b'`', false);
                    Kind::Quoted
                }
                b'[' if matches!(self.engine, Engine::Mssql | Engine::Sqlite) => {
                    self.skip_quoted(b']', false);
                    Kind::Quoted
                }
                b'$' if self.engine == Engine::Postgres && self.skip_dollar_quote() => Kind::Quoted,
                b'#' if self.engine == Engine::Mssql => {
                    self.pos += 1;
                    self.skip_word();
                    Kind::Word
                }
                _ if word_byte(self.engine, b) => {
                    self.skip_word();
                    let escaped = self.pos - start == 1 && matches!(b, b'e' | b'E');
                    if self.engine == Engine::Postgres && escaped && self.peek(0) == Some(b'\'') {
                        self.skip_quoted(b'\'', true);
                        Kind::Quoted
                    } else {
                        Kind::Word
                    }
                }
                _ => {
                    self.pos += 1;
                    Kind::Punct(b)
                }
            };
            return Some(Token {
                kind,
                start,
                end: self.pos,
                edge: std::mem::take(&mut self.edge),
            });
        }
        None
    }

    fn skip_word(&mut self) {
        let engine = self.engine;
        while self.peek(0).is_some_and(|b| word_byte(engine, b)) {
            self.pos += 1;
        }
    }

    fn mysql_dash_comment(&self) -> bool {
        self.peek(2).is_none_or(blank)
    }
}

struct Statement<'a> {
    sql: &'a str,
    tokens: &'a [Token],
}

impl Statement<'_> {
    fn range(&self) -> Range<usize> {
        let start = self.tokens.first().map_or(0, |t| t.start);
        start..self.tokens.last().map_or(start, |t| t.end)
    }

    fn words(&self) -> impl Iterator<Item = &str> + '_ {
        self.tokens
            .iter()
            .filter(|t| t.kind == Kind::Word)
            .map(|t| &self.sql[t.start..t.end])
    }

    fn has_word(&self, keywords: &[&str]) -> bool {
        self.words().any(|w| is_any(w, keywords))
    }

    fn call_name(&self, engine: Engine, t: &Token) -> Option<&str> {
        let text = &self.sql[t.start..t.end];
        let quoted = |q: char| text.strip_prefix(q).and_then(|n| n.strip_suffix(q));
        let backtick = is_mysql(engine) || engine == Engine::Sqlite;
        match t.kind {
            Kind::Word => Some(text),
            Kind::Quoted => quoted('"').or_else(|| quoted('`').filter(|_| backtick)),
            Kind::Punct(_) => None,
        }
    }

    fn calls(&self, engine: Engine, denied: impl Fn(&str) -> bool) -> bool {
        self.tokens
            .iter()
            .any(|t| self.call_name(engine, t).is_some_and(&denied))
    }

    // `U&"pg_\005f..."` spells a name in escapes that `call_name` does not decode.
    fn escaped_name(&self) -> bool {
        self.tokens.windows(3).any(|w| {
            let text = &self.sql[w[0].start..w[2].end];
            w[0].kind == Kind::Word
                && text
                    .get(..3)
                    .is_some_and(|t| t.eq_ignore_ascii_case("U&\""))
        })
    }

    fn has_phrase(&self, phrase: &[&str]) -> bool {
        let words: Vec<&str> = self.words().collect();
        words
            .windows(phrase.len())
            .any(|w| w.iter().zip(phrase).all(|(a, b)| a.eq_ignore_ascii_case(b)))
    }

    fn read_only_pragma(&self) -> bool {
        let rest = &self.tokens[1..];
        let rest = match rest {
            [_, dot, tail @ ..] if dot.kind == Kind::Punct(b'.') => tail,
            _ => rest,
        };
        let Some((name, args)) = rest.split_first() else {
            return false;
        };
        let name = &self.sql[name.start..name.end];
        is_any(name, SQLITE_READ_PRAGMAS) || (args.is_empty() && is_any(name, SQLITE_VALUE_PRAGMAS))
    }

    fn mysql_session_effect(&self, engine: Engine) -> bool {
        let assigns = self
            .tokens
            .windows(2)
            .any(|pair| pair[0].kind == Kind::Punct(b':') && pair[1].kind == Kind::Punct(b'='));
        let sets_insert_id = self.tokens.windows(3).any(|w| {
            let name = self.call_name(engine, &w[0]);
            name.is_some_and(|n| is_any(n, &["last_insert_id"]))
                && w[1].kind == Kind::Punct(b'(')
                && w[2].kind != Kind::Punct(b')')
        });
        assigns || sets_insert_id || self.calls(engine, |n| is_any(n, MYSQL_DENIED_CALLS))
    }

    fn locks_rows(&self) -> bool {
        let words: Vec<&str> = self.words().collect();
        words.windows(2).any(row_lock)
    }

    fn writes(&self) -> bool {
        self.has_word(&["INSERT", "UPDATE", "DELETE", "MERGE", "INTO"]) || self.locks_rows()
    }

    fn read_only(&self, engine: Engine) -> bool {
        let Some(first) = self.words().next() else {
            return true;
        };
        let denied = match engine {
            Engine::Mssql => self.has_word(MSSQL_DENIED) || self.has_phrase(NEXT_VALUE_FOR),
            Engine::Mysql => self.mysql_session_effect(engine),
            Engine::Mariadb => {
                self.mysql_session_effect(engine)
                    || self.has_phrase(NEXT_VALUE_FOR)
                    || self.calls(engine, |n| is_any(n, &["nextval", "setval"]))
            }
            Engine::Postgres => self.calls(engine, postgres_denied_call) || self.escaped_name(),
            Engine::Sqlite => false,
        };
        if denied {
            return false;
        }
        match first.to_ascii_uppercase().as_str() {
            "SELECT" | "WITH" | "VALUES" => !self.writes(),
            "TABLE" => engine == Engine::Postgres,
            "SHOW" => true,
            "EXPLAIN" | "DESCRIBE" | "DESC" => self.plans_only() || !self.writes(),
            "PRAGMA" => engine == Engine::Sqlite && self.read_only_pragma(),
            _ => false,
        }
    }

    fn word_at(&self, i: usize) -> Option<&str> {
        word_at(self.sql, self.tokens, i)
    }

    fn starts_with(&self, keywords: &[&str]) -> bool {
        self.word_at(0).is_some_and(|w| is_any(w, keywords))
    }

    fn plans_only(&self) -> bool {
        self.starts_with(&["EXPLAIN", "DESCRIBE", "DESC"])
            && !self.has_word(&["ANALYZE", "ANALYSE"])
    }

    fn explainable(&self, engine: Engine) -> bool {
        self.starts_with(EXPLAINABLE) && (engine != Engine::Mssql || self.mssql_plannable())
    }

    // SET may only be an UPDATE's or a MERGE's SET clause, never a session option.
    fn mssql_plannable(&self) -> bool {
        let update = self.starts_with(&["UPDATE"]);
        let mut sets = 0;
        (0..self.tokens.len()).all(|i| match self.word_at(i) {
            Some(w) if is_any(w, &["SET"]) => {
                sets += 1;
                let prev = i.checked_sub(1).and_then(|p| self.word_at(p));
                let merged = prev.is_some_and(|p| is_any(p, &["UPDATE"]));
                ((update && sets == 1) || merged) && self.assigns(i + 1)
            }
            Some(w) => !is_any(w, MSSQL_DENIED) || is_any(w, MSSQL_PLANNED),
            None => true,
        })
    }

    // `name =`, `a.b +=` and the like, from token `from`.
    fn assigns(&self, from: usize) -> bool {
        let kind = |i: usize| self.tokens.get(i).map(|t| t.kind);
        let mut i = from;
        while matches!(kind(i), Some(Kind::Word | Kind::Quoted)) {
            i += 1;
            if kind(i) != Some(Kind::Punct(b'.')) {
                break;
            }
            i += 1;
        }
        let compound = matches!(kind(i), Some(Kind::Punct(op)) if b"+-*/%&^|".contains(&op));
        let equals = if compound { i + 1 } else { i };
        i > from && kind(equals) == Some(Kind::Punct(b'='))
    }

    fn risks(&self, engine: Engine) -> Vec<Risk> {
        let skipped = self.plans_only() || self.starts_with(&["CREATE"]);
        if skipped && !self.tokens.iter().any(|t| t.edge) {
            return Vec::new();
        }
        (0..self.tokens.len())
            .filter_map(|i| self.risk_at(engine, i))
            .collect()
    }

    fn risk_at(&self, engine: Engine, i: usize) -> Option<Risk> {
        let word = self.word_at(i)?.to_ascii_uppercase();
        let next = self.word_at(i + 1);
        let leads = i == 0 || self.tokens[i].edge;
        let defines =
            leads || (engine == Engine::Mssql && next.is_some_and(|n| is_any(n, OBJECT_KINDS)));
        let risk = match word.as_str() {
            "DROP" if defines => Risk::Drop,
            "TRUNCATE" if defines => Risk::Truncate,
            "ALTER" if defines => Risk::Alter,
            "DELETE" => Risk::DeleteAll,
            "UPDATE" if !next.is_some_and(|n| is_any(n, &["STATISTICS"])) => Risk::UpdateAll,
            _ => return None,
        };
        let row_verb = matches!(risk, Risk::DeleteAll | Risk::UpdateAll);
        if row_verb && (self.is_clause(i) || self.filtered(i)) {
            return None;
        }
        Some(risk)
    }

    fn is_clause(&self, i: usize) -> bool {
        let Some(prev) = i.checked_sub(1).and_then(|p| self.tokens.get(p)) else {
            return false;
        };
        match prev.kind {
            Kind::Punct(b',') => true,
            Kind::Word => is_any(&self.sql[prev.start..prev.end], CLAUSE_LEADS),
            _ => false,
        }
    }

    // A WHERE at the verb's own level, before its parenthesis or the next statement closes it.
    fn filtered(&self, verb: usize) -> bool {
        let mut depth = 0usize;
        for (i, token) in self.tokens.iter().enumerate().skip(verb + 1) {
            match token.kind {
                Kind::Punct(b'(') => depth += 1,
                Kind::Punct(b')') if depth == 0 => return false,
                Kind::Punct(b')') => depth -= 1,
                Kind::Word if depth == 0 => match self.word_at(i) {
                    Some(w) if is_any(w, &["WHERE"]) => return true,
                    Some(w) if is_any(w, STATEMENT_VERBS) => return false,
                    _ => {}
                },
                _ => {}
            }
        }
        false
    }
}

/// The one table a plain `SELECT` reads, so its rows can be edited by primary key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct EditSource {
    pub schema: Option<String>,
    pub table: String,
}

const SOURCE_DENIED: &[&str] = &[
    "JOIN",
    "UNION",
    "INTERSECT",
    "EXCEPT",
    "GROUP",
    "HAVING",
    "WINDOW",
    "INTO",
    "DISTINCT",
    "PIVOT",
    "UNPIVOT",
    "APPLY",
];
const SOURCE_CLAUSES: &[&str] = &["WHERE", "ORDER", "LIMIT", "OFFSET", "FETCH"];

struct Cursor<'a> {
    engine: Engine,
    sql: &'a str,
    tokens: &'a [Token],
}

impl Cursor<'_> {
    fn text(&self) -> Option<(Kind, &str)> {
        let t = self.tokens.first()?;
        Some((t.kind, &self.sql[t.start..t.end]))
    }

    fn advance(&mut self) {
        self.tokens = self.tokens.get(1..).unwrap_or_default();
    }

    fn at_word(&self, keywords: &[&str]) -> bool {
        matches!(self.text(), Some((Kind::Word, w)) if is_any(w, keywords))
    }

    fn eat_word(&mut self, keywords: &[&str]) -> bool {
        let at = self.at_word(keywords);
        if at {
            self.advance();
        }
        at
    }

    fn eat_punct(&mut self, punct: u8) -> bool {
        let at = matches!(self.text(), Some((Kind::Punct(p), _)) if p == punct);
        if at {
            self.advance();
        }
        at
    }

    fn name(&mut self) -> Option<String> {
        let (kind, text) = self.text()?;
        let first = text.chars().next()?;
        let name = match kind {
            Kind::Word if first.is_ascii_digit() || "@$#".contains(first) => return None,
            Kind::Word if self.engine == Engine::Postgres => text.to_lowercase(),
            Kind::Word => text.to_owned(),
            Kind::Quoted => unquote(self.engine, text)?,
            Kind::Punct(_) => return None,
        };
        self.advance();
        Some(name)
    }

    fn path(&mut self) -> Option<Vec<String>> {
        let mut parts = vec![self.name()?];
        while self.eat_punct(b'.') {
            parts.push(self.name()?);
        }
        Some(parts)
    }
}

fn unquote(engine: Engine, text: &str) -> Option<String> {
    let open = text.chars().next()?;
    let allowed = match engine {
        Engine::Postgres => "\"",
        Engine::Mysql | Engine::Mariadb => "`",
        Engine::Mssql => "[\"",
        Engine::Sqlite => "\"`[",
    };
    if !allowed.contains(open) {
        return None;
    }
    let close = if open == '[' { ']' } else { open };
    let inner = text.strip_prefix(open)?.strip_suffix(close)?;
    Some(inner.replace(&format!("{close}{close}"), &close.to_string()))
}

impl Statement<'_> {
    fn edit_source(&self, engine: Engine) -> Option<EditSource> {
        let selects = self.words().filter(|w| is_any(w, &["SELECT"])).count();
        if selects != 1 || self.has_word(SOURCE_DENIED) {
            return None;
        }
        let mut at = Cursor {
            engine,
            sql: self.sql,
            tokens: self.tokens,
        };
        if !at.eat_word(&["SELECT"]) {
            return None;
        }
        if engine == Engine::Mssql && at.eat_word(&["TOP"]) {
            let wrapped = at.eat_punct(b'(');
            at.advance();
            if wrapped && !at.eat_punct(b')') {
                return None;
            }
        }
        if !at.eat_punct(b'*') {
            at.path()?;
            while at.eat_punct(b',') {
                at.path()?;
            }
        }
        if !at.eat_word(&["FROM"]) {
            return None;
        }
        let mut table = at.path()?;
        if table.len() > 2 {
            return None;
        }
        let alias = at.eat_word(&["AS"]) || !(at.tokens.is_empty() || at.at_word(SOURCE_CLAUSES));
        if alias {
            at.name()?;
        }
        if !(at.tokens.is_empty() || at.at_word(SOURCE_CLAUSES)) {
            return None;
        }
        let name = table.pop()?;
        Some(EditSource {
            schema: table.pop(),
            table: name,
        })
    }
}

// CREATE bodies (procedures, triggers, BEGIN ATOMIC) hold `;`; END IF/LOOP close uncounted opens.
fn block_step(prev: Option<&str>, word: &str, next: Option<&str>) -> isize {
    let control = ["IF", "LOOP", "WHILE", "REPEAT"];
    if is_any(word, &["END"]) && !next.is_some_and(|n| is_any(n, &control)) {
        -1
    } else if is_any(word, &["BEGIN", "CASE"]) && !prev.is_some_and(|p| is_any(p, &["END"])) {
        1
    } else {
        0
    }
}

struct Splitter<'a> {
    lexer: Lexer<'a>,
    ahead: Option<Token>,
    prev: Option<Token>,
    depth: isize,
    // Once a CREATE body runs unclosed to the end, every later `;` splits.
    flat: bool,
}

impl<'a> Splitter<'a> {
    fn new(engine: Engine, backslash: bool, sql: &'a str) -> Self {
        let mut lexer = Lexer::new(engine, sql, backslash);
        let ahead = lexer.next_token();
        Self {
            lexer,
            ahead,
            prev: None,
            depth: 0,
            flat: false,
        }
    }

    fn word(&self, token: Option<Token>) -> Option<&'a str> {
        let sql: &'a str = self.lexer.sql;
        let token = token.filter(|t| t.kind == Kind::Word)?;
        Some(&sql[token.start..token.end])
    }

    fn next_statement(&mut self, tokens: &mut Vec<Token>) -> Option<Range<usize>> {
        tokens.clear();
        let mut span: Option<Range<usize>> = None;
        let (mut in_create, mut routine, mut parens) = (false, false, 0usize);
        let mut rewind = None;
        loop {
            let Some(token) = self.ahead else {
                // An unclosed body would hide every later statement, so its `;` still split it.
                match rewind.take().filter(|_| self.depth > 0) {
                    Some((lexer, ahead, prev)) => {
                        (self.lexer, self.ahead, self.prev) = (lexer, ahead, prev);
                        (self.depth, self.flat) = (0, true);
                        (routine, parens) = (false, 0);
                        tokens.clear();
                        span = None;
                        continue;
                    }
                    None => return span,
                }
            };
            if span.is_none() && !self.flat {
                rewind = Some((self.lexer.clone(), self.ahead, self.prev));
            }
            self.ahead = self.lexer.next_token();
            let prev = self.prev.replace(token);
            if token.kind == Kind::Punct(b';') && self.depth == 0 {
                if span.is_some() {
                    return span;
                }
                continue;
            }
            match token.kind {
                Kind::Punct(b'(') => parens += 1,
                Kind::Punct(b')') => parens = parens.saturating_sub(1),
                _ => {}
            }
            let word = self.word(Some(token));
            if span.is_none() {
                in_create = word.is_some_and(|w| is_any(w, &["CREATE"]));
            }
            let counted = in_create && parens == 0 && !self.flat;
            if let Some(current) = word.filter(|_| counted) {
                routine |= is_any(current, ROUTINE_KINDS);
                if routine {
                    let step = block_step(self.word(prev), current, self.word(self.ahead));
                    self.depth = (self.depth + step).max(0);
                }
            }
            let start = span.as_ref().map_or(token.start, |s| s.start);
            span = Some(start..token.end);
            tokens.push(token);
        }
    }
}

fn all_statements(
    engine: Engine,
    backslash: bool,
    sql: &str,
    mut holds: impl FnMut(&Statement<'_>) -> bool,
) -> bool {
    let mut splitter = Splitter::new(engine, backslash, sql);
    let mut tokens = Vec::new();
    while splitter.next_statement(&mut tokens).is_some() {
        if !holds(&Statement {
            sql,
            tokens: &tokens,
        }) {
            return false;
        }
    }
    true
}

pub fn split_statements(engine: Engine, sql: &str) -> Vec<Range<usize>> {
    let mut splitter = Splitter::new(engine, is_mysql(engine), sql);
    let mut tokens = Vec::new();
    std::iter::from_fn(|| splitter.next_statement(&mut tokens)).collect()
}

fn is_word(sql: &str, token: &Token, word: &str) -> bool {
    token.kind == Kind::Word && sql[token.start..token.end].eq_ignore_ascii_case(word)
}

fn go_line(sql: &str, token: &Token) -> Result<bool, DbError> {
    if !is_word(sql, token, "GO") {
        return Ok(false);
    }
    let before = sql[..token.start].rsplit('\n').next().unwrap_or_default();
    if !before.trim().is_empty() {
        return Ok(false);
    }
    let after = sql[token.end..]
        .split('\n')
        .next()
        .unwrap_or_default()
        .trim();
    if after.is_empty() || after.starts_with("--") {
        return Ok(true);
    }
    let count = after.split_whitespace().next().unwrap_or_default();
    if !count.bytes().all(|b| b.is_ascii_digit()) {
        return Ok(false);
    }
    let line = sql[..token.start].matches('\n').count() + 1;
    let message =
        format!("Line {line} repeats a batch with \"GO {count}\", which restore does not run");
    Err(invalid(message))
}

/// SQL Server scripts run batch by batch between `GO` lines; other engines statement by statement.
pub fn split_batches(engine: Engine, sql: &str) -> Result<Vec<Range<usize>>, DbError> {
    if engine != Engine::Mssql {
        return Ok(split_statements(engine, sql));
    }
    let mut lexer = Lexer::new(engine, sql, false);
    let mut batches = Vec::new();
    let mut batch: Option<Range<usize>> = None;
    while let Some(token) = lexer.next_token() {
        if go_line(sql, &token)? {
            batches.extend(batch.take());
            continue;
        }
        let start = batch.as_ref().map_or(token.start, |b| b.start);
        batch = Some(start..token.end);
    }
    batches.extend(batch);
    Ok(batches)
}

const TRANSACTION_CONTROL: &[&str] = &[
    "BEGIN",
    "START",
    "COMMIT",
    "END",
    "ROLLBACK",
    "ABORT",
    "SAVEPOINT",
    "RELEASE",
];
// These commit the open transaction implicitly.
const MYSQL_TRANSACTION_ENDS: &[&str] = &["LOCK", "UNLOCK", "XA"];
const MSSQL_MODULES: &[&str] = &["PROC", "PROCEDURE", "FUNCTION", "TRIGGER"];

fn mssql_transaction(word: &str, next: Option<&str>) -> bool {
    let named = next.is_some_and(|n| is_any(n, &["TRAN", "TRANSACTION", "DISTRIBUTED"]));
    is_any(word, &["COMMIT", "ROLLBACK"]) || (is_any(word, &["BEGIN", "SAVE"]) && named)
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct UnitFacts {
    pub(crate) transaction: bool,
    pub(crate) uses_database: bool,
    pub(crate) drops: bool,
    pub(crate) copy_from_stdin: bool,
}

/// What a restore unit does that the preview warns about (SQL Server: anywhere in a batch that
/// is not a module body; other engines: by its first word).
pub(crate) fn unit_facts(engine: Engine, unit: &str) -> UnitFacts {
    let mut lexer = Lexer::new(engine, unit, is_mysql(engine));
    let Some(first) = lexer.next_token().filter(|t| t.kind == Kind::Word) else {
        return UnitFacts::default();
    };
    let first = &unit[first.start..first.end];
    let words = std::iter::from_fn(move || lexer.next_token())
        .filter(|t| t.kind == Kind::Word)
        .map(|t| &unit[t.start..t.end]);
    if engine != Engine::Mssql {
        let copies = engine == Engine::Postgres && is_any(first, &["COPY"]);
        let mut source = words.skip_while(|w| !is_any(w, &["FROM"])).skip(1);
        return UnitFacts {
            transaction: is_any(first, TRANSACTION_CONTROL)
                || (is_mysql(engine) && is_any(first, MYSQL_TRANSACTION_ENDS)),
            uses_database: is_any(first, &["USE"]),
            drops: is_any(first, &["DROP"]),
            copy_from_stdin: copies && source.next().is_some_and(|w| is_any(w, &["STDIN"])),
        };
    }
    let defines = is_any(first, &["CREATE", "ALTER"]);
    let mut facts = UnitFacts::default();
    let note = |facts: &mut UnitFacts, word: &str, next: Option<&str>| {
        facts.transaction |= mssql_transaction(word, next);
        facts.uses_database |= is_any(word, &["USE"]);
        facts.drops |= is_any(word, &["DROP"]);
    };
    let mut prev = first;
    for (seen, word) in (1..).zip(words) {
        if defines && seen < 4 && is_any(word, MSSQL_MODULES) {
            return UnitFacts::default();
        }
        note(&mut facts, prev, Some(word));
        prev = word;
    }
    note(&mut facts, prev, None);
    facts
}

/// Tables a SQL Server script turns `IDENTITY_INSERT` on for, as written.
pub(crate) fn identity_inserts(sql: &str) -> Vec<&str> {
    let mut lexer = Lexer::new(Engine::Mssql, sql, false);
    let mut found = Vec::new();
    let mut prev: Option<Token> = None;
    let mut name: Option<Option<Range<usize>>> = None;
    while let Some(token) = lexer.next_token() {
        let set = prev.is_some_and(|p| is_word(sql, &p, "SET"));
        prev = Some(token);
        if set && is_word(sql, &token, "IDENTITY_INSERT") {
            name = Some(None);
            continue;
        }
        let on = is_word(sql, &token, "ON");
        if on || is_word(sql, &token, "OFF") {
            if let Some(span) = name.take().flatten().filter(|_| on) {
                found.push(&sql[span]);
            }
        } else if let Some(span) = name.as_mut() {
            *span = Some(span.as_ref().map_or(token.start, |s| s.start)..token.end);
        }
    }
    found.sort_unstable();
    found.dedup();
    found
}

/// MySQL view DDL without its `DEFINER=user@host` clause, which only a privileged user may restore.
pub(crate) fn without_definer(engine: Engine, ddl: &str) -> String {
    let mut lexer = Lexer::new(engine, ddl, is_mysql(engine));
    let mut prev: Option<Token> = None;
    let mut clause: Option<Range<usize>> = None;
    while let Some(token) = lexer.next_token() {
        if let Some(range) = clause.as_mut() {
            if token.start != range.end {
                break;
            }
            range.end = token.end;
        } else if is_word(ddl, &token, "VIEW") {
            break;
        } else if token.kind == Kind::Punct(b'=') {
            let definer = prev.filter(|p| is_word(ddl, p, "DEFINER"));
            clause = definer.map(|p| p.start..token.end);
        }
        prev = Some(token);
    }
    match clause {
        Some(range) => format!("{}{}", &ddl[..range.start], ddl[range.end..].trim_start()),
        None => ddl.to_owned(),
    }
}

pub(crate) fn bare_tokens(engine: Engine, sql: &str) -> Vec<String> {
    let mut lexer = Lexer::new(engine, sql, is_mysql(engine));
    let tokens = std::iter::from_fn(|| lexer.next_token());
    let text = |t: Token| match t.kind {
        Kind::Word => sql[t.start..t.end].to_ascii_uppercase(),
        Kind::Quoted => String::new(),
        Kind::Punct(b) => char::from(b).to_string(),
    };
    tokens.map(text).collect()
}

/// Whether the SQL names `name`: as a bare word in any case, or quoted exactly.
pub(crate) fn mentions(engine: Engine, sql: &str, name: &str) -> bool {
    named_in(engine, sql, name, true)
}

pub(crate) fn quotes(engine: Engine, sql: &str, name: &str) -> bool {
    named_in(engine, sql, name, false)
}

fn named_in(engine: Engine, sql: &str, name: &str, bare: bool) -> bool {
    let mut lexer = Lexer::new(engine, sql, is_mysql(engine));
    let mut tokens = std::iter::from_fn(|| lexer.next_token());
    tokens.any(|t| (bare || !matches!(t.kind, Kind::Word)) && names(engine, sql, &t, name))
}

fn names(engine: Engine, sql: &str, token: &Token, name: &str) -> bool {
    let text = &sql[token.start..token.end];
    match token.kind {
        Kind::Word => text.eq_ignore_ascii_case(name),
        Kind::Quoted => unquote(engine, text).is_some_and(|n| n == name),
        Kind::Punct(_) => false,
    }
}

fn is_dot(token: Option<&Token>) -> Option<&Token> {
    token.filter(|t| t.kind == Kind::Punct(b'.'))
}

fn regclass(sql: &str, tokens: &[Token]) -> bool {
    let [literal, a, b, cast, ..] = tokens else {
        return false;
    };
    let text = &sql[literal.start..literal.end];
    let quoted = text.len() >= 2 && text.starts_with('\'') && text.ends_with('\'');
    let colons = a.kind == Kind::Punct(b':') && b.kind == Kind::Punct(b':');
    literal.kind == Kind::Quoted && quoted && colons && is_word(sql, cast, "regclass")
}

/// The SQL with names qualified by schema `from` moved to `to`, or left unqualified without one.
pub(crate) fn requalify(engine: Engine, sql: &str, from: &str, to: Option<&str>) -> String {
    if from.is_empty() {
        return sql.to_owned();
    }
    let mut lexer = Lexer::new(engine, sql, is_mysql(engine));
    let tokens: Vec<Token> = std::iter::from_fn(|| lexer.next_token()).collect();
    let mut out = String::with_capacity(sql.len());
    let mut copied = 0;
    for (i, token) in tokens.iter().enumerate() {
        let before = i.checked_sub(1).and_then(|p| tokens.get(p));
        let after_dot = is_dot(before).is_some_and(|d| d.end == token.start);
        let before_dot = is_dot(tokens.get(i + 1)).is_some_and(|d| d.start == token.end);
        let (end, text) = if !after_dot && before_dot && names(engine, sql, token, from) {
            match to {
                Some(to) => (token.end, quote_ident(engine, to)),
                None => (token.end + 1, String::new()),
            }
        } else if engine == Engine::Postgres && regclass(sql, &tokens[i..]) {
            let inner = sql[token.start + 1..token.end - 1].replace("''", "'");
            let moved = requalify(engine, &inner, from, to);
            (token.end, format!("'{}'", moved.replace('\'', "''")))
        } else {
            continue;
        };
        out.push_str(&sql[copied..token.start]);
        out.push_str(&text);
        copied = end;
    }
    out.push_str(&sql[copied..]);
    out
}

fn dotted_name(tokens: &[Token], from: usize) -> Option<Range<usize>> {
    let is_name = |t: &Token| matches!(t.kind, Kind::Word | Kind::Quoted);
    if !is_name(tokens.get(from)?) {
        return None;
    }
    let mut end = from + 1;
    while is_dot(tokens.get(end)).is_some() && tokens.get(end + 1).is_some_and(is_name) {
        end += 2;
    }
    Some(from..end)
}

/// The CREATE INDEX statement with its index renamed to `name` on `table`, both given quoted.
pub(crate) fn retarget_index(engine: Engine, sql: &str, name: &str, table: &str) -> Option<String> {
    let mut lexer = Lexer::new(engine, sql, is_mysql(engine));
    let tokens: Vec<Token> = std::iter::from_fn(|| lexer.next_token()).collect();
    let word = |i: usize, w: &str| tokens.get(i).is_some_and(|t| is_word(sql, t, w));
    let mut at = tokens.iter().position(|t| is_word(sql, t, "INDEX"))? + 1;
    if word(at, "IF") && word(at + 1, "NOT") && word(at + 2, "EXISTS") {
        at += 3;
    }
    let index = dotted_name(&tokens, at)?;
    let mut on = index.end;
    if !word(on, "ON") {
        return None;
    }
    on += 1;
    if word(on, "ONLY") {
        on += 1;
    }
    let target = dotted_name(&tokens, on)?;
    let span = |r: &Range<usize>| tokens[r.start].start..tokens[r.end - 1].end;
    let (index, target) = (span(&index), span(&target));
    let between = &sql[index.end..target.start];
    let (head, tail) = (&sql[..index.start], &sql[target.end..]);
    Some(format!("{head}{name}{between}{table}{tail}"))
}

fn word_at<'a>(sql: &'a str, tokens: &[Token], i: usize) -> Option<&'a str> {
    let token = tokens.get(i).filter(|t| t.kind == Kind::Word)?;
    Some(&sql[token.start..token.end])
}

pub fn quote_ident(engine: Engine, name: &str) -> String {
    let (open, close) = match engine {
        Engine::Postgres | Engine::Sqlite => ('"', '"'),
        Engine::Mysql | Engine::Mariadb => ('`', '`'),
        Engine::Mssql => ('[', ']'),
    };
    let doubled = name.replace(close, &format!("{close}{close}"));
    format!("{open}{doubled}{close}")
}

pub(crate) fn quote_qualified(engine: Engine, schema: &str, name: &str) -> String {
    format!(
        "{}.{}",
        quote_ident(engine, schema),
        quote_ident(engine, name)
    )
}

const MAX_CONDITION_BYTES: usize = 10_000;

fn balanced(tokens: &[Token]) -> bool {
    let depth = tokens.iter().try_fold(0usize, |depth, t| match t.kind {
        Kind::Punct(b'(') => Some(depth + 1),
        Kind::Punct(b')') => depth.checked_sub(1),
        _ => Some(depth),
    });
    depth == Some(0)
}

fn bind_param(engine: Engine, sql: &str, token: &Token, next: Option<&Token>) -> bool {
    let text = &sql[token.start..token.end];
    let first = text.as_bytes().first().copied();
    match (token.kind, engine) {
        (Kind::Punct(b'?'), Engine::Mysql | Engine::Mariadb | Engine::Sqlite) => true,
        (Kind::Punct(b':' | b'#'), Engine::Sqlite) => {
            next.is_some_and(|n| n.kind == Kind::Word && n.start == token.end)
        }
        (Kind::Word, Engine::Postgres) => {
            let ident = first.is_some_and(|b| b.is_ascii_alphabetic() || b == b'_' || b >= 0x80);
            let slot = |w: &[u8]| w[0] == b'$' && w[1].is_ascii_digit();
            // PostgreSQL may lex `1$a$` as `1` then a dollar quote, which this lexer reads as one word.
            let numbered = first.is_some_and(|b| b.is_ascii_digit()) && text.contains('$');
            numbered || (!ident && text.as_bytes().windows(2).any(slot))
        }
        (Kind::Word, Engine::Mssql) => first == Some(b'@') && !text.starts_with("@@"),
        (Kind::Word, Engine::Sqlite) => matches!(first, Some(b'@' | b'$')),
        _ => false,
    }
}

fn condition_problem(engine: Engine, text: &str) -> Option<&'static str> {
    if text.len() > MAX_CONDITION_BYTES {
        return Some("is too long");
    }
    // With no backslash before a quote, both escaping modes end each quote at the same byte.
    let escapes = backslash_modes(engine).contains(&true);
    if escapes && (text.contains("\\'") || text.contains("\\\"")) {
        return Some("must not contain backslash-escaped quotes");
    }
    let mut lexer = Lexer::new(engine, text, false);
    let mut tokens = Vec::new();
    let mut covered = 0;
    let mut commented = false;
    let whitespace = |gap: &[u8]| gap.iter().all(u8::is_ascii_whitespace);
    while let Some(token) = lexer.next_token() {
        commented |= !whitespace(&lexer.bytes[covered..token.start]);
        covered = token.end;
        tokens.push(token);
    }
    commented |= !whitespace(&lexer.bytes[covered..]);
    let dollar = |t: &Token| t.kind == Kind::Quoted && lexer.bytes[t.start] == b'$';
    let problem = if lexer.unterminated {
        "has an unterminated quote"
    } else if commented {
        "must not contain comments"
    } else if tokens.iter().any(|t| t.kind == Kind::Punct(b';')) {
        "must not contain ';'"
    } else if engine == Engine::Postgres && tokens.iter().any(dollar) {
        "must not contain dollar-quoted strings"
    } else if !balanced(&tokens) {
        "has unbalanced parentheses"
    } else if (0..tokens.len()).any(|i| bind_param(engine, text, &tokens[i], tokens.get(i + 1))) {
        "must not contain bind parameters"
    } else {
        return None;
    };
    Some(problem)
}

pub(crate) fn check_condition(engine: Engine, text: &str) -> Result<(), DbError> {
    match condition_problem(engine, text) {
        Some(problem) => Err(invalid(format!("The condition {problem}"))),
        None => Ok(()),
    }
}

pub(crate) fn edit_source(engine: Engine, sql: &str) -> Option<EditSource> {
    let mut splitter = Splitter::new(engine, is_mysql(engine), sql);
    let mut tokens = Vec::new();
    splitter.next_statement(&mut tokens)?;
    if splitter.next_statement(&mut Vec::new()).is_some() {
        return None;
    }
    Statement {
        sql,
        tokens: &tokens,
    }
    .edit_source(engine)
}

// Only Postgres (step savepoints) and SQLite (a nested BEGIN fails) act on this.
fn transaction_control(engine: Engine, word: &str, next: Option<&str>) -> bool {
    let is = |keywords: &[&str]| is_any(word, keywords);
    match engine {
        Engine::Postgres => {
            let followed_by = |keywords: &[&str]| next.is_some_and(|n| is_any(n, keywords));
            is(&[
                "BEGIN",
                "COMMIT",
                "END",
                "ROLLBACK",
                "ABORT",
                "SAVEPOINT",
                "RELEASE",
            ]) || (is(&["START", "PREPARE"]) && followed_by(&["TRANSACTION"]))
        }
        Engine::Sqlite => is(&["BEGIN", "COMMIT", "END", "ROLLBACK", "SAVEPOINT", "RELEASE"]),
        Engine::Mysql | Engine::Mariadb | Engine::Mssql => false,
    }
}

pub(crate) fn controls_transaction(engine: Engine, sql: &str) -> bool {
    !all_statements(engine, is_mysql(engine), sql, |s| {
        let mut words = s.words();
        let first = words.next();
        !first.is_some_and(|word| transaction_control(engine, word, words.next()))
    })
}

// A server that skips such a comment reads different statements than one that runs it, so a quote
// inside can hide what follows from every check here.
fn has_executable_comment(engine: Engine, sql: &str) -> bool {
    is_mysql(engine)
        && backslash_modes(engine).iter().any(|&backslash| {
            let mut lexer = Lexer::new(engine, sql, backslash);
            while lexer.next_token().is_some() {}
            lexer.conditional
        })
}

pub fn is_read_only_statement(engine: Engine, sql: &str) -> bool {
    !has_executable_comment(engine, sql)
        && backslash_modes(engine)
            .iter()
            .all(|&backslash| all_statements(engine, backslash, sql, |s| s.read_only(engine)))
}

fn sorted_unique(risks: impl Iterator<Item = Risk>) -> Vec<Risk> {
    let mut risks: Vec<Risk> = risks.collect();
    risks.sort();
    risks.dedup();
    risks
}

/// Each statement's range, with what makes it drop, empty or rewrite data wholesale under any
/// escaping mode the server may use: a statement another mode splits differently asks too.
pub fn split_with_risks(engine: Engine, sql: &str) -> Vec<(Range<usize>, Vec<Risk>)> {
    let mut found: Vec<(Range<usize>, Vec<Risk>)> = Vec::new();
    for &backslash in backslash_modes(engine) {
        all_statements(engine, backslash, sql, |s| {
            found.push((s.range(), s.risks(engine)));
            true
        });
    }
    let with_risks = |range: Range<usize>| {
        let near = found
            .iter()
            .filter(|(r, _)| r.start < range.end && range.start < r.end);
        let risks = sorted_unique(near.flat_map(|(_, risks)| risks.iter().copied()));
        (range, risks)
    };
    split_statements(engine, sql)
        .into_iter()
        .map(with_risks)
        .collect()
}

/// The statement that shows a plan, and whether the planned statement writes.
pub(crate) struct Explain {
    pub(crate) sql: String,
    pub(crate) writes: bool,
}

fn plannable(engine: Engine, backslash: bool, sql: &str) -> Option<(Range<usize>, bool)> {
    let mut plan = None;
    let single = all_statements(engine, backslash, sql, |s| {
        let first = plan.is_none();
        plan = Some(s.explainable(engine).then(|| (s.range(), s.writes())));
        first
    });
    plan.flatten().filter(|_| single)
}

/// `None` unless `sql` is one plannable statement, the same under every escaping mode.
pub(crate) fn explain_sql(engine: Engine, sql: &str) -> Option<Explain> {
    if has_executable_comment(engine, sql) {
        return None;
    }
    let mut planned = backslash_modes(engine)
        .iter()
        .map(|&b| plannable(engine, b, sql));
    let (range, writes) = planned.next()??;
    if !planned.all(|p| p.as_ref() == Some(&(range.clone(), writes))) {
        return None;
    }
    let prefix = match engine {
        Engine::Postgres | Engine::Mysql | Engine::Mariadb => "EXPLAIN ",
        Engine::Sqlite => "EXPLAIN QUERY PLAN ",
        Engine::Mssql => "",
    };
    let sql = format!("{prefix}{}", &sql[range]);
    Some(Explain { sql, writes })
}

#[cfg(test)]
mod tests {
    use super::*;
    use Engine::*;

    fn pieces(engine: Engine, sql: &str) -> Vec<&str> {
        let ranges = split_statements(engine, sql);
        ranges.into_iter().map(|r| &sql[r]).collect()
    }

    fn batches(engine: Engine, sql: &str) -> Vec<&str> {
        let ranges = split_batches(engine, sql).unwrap();
        ranges.into_iter().map(|r| &sql[r]).collect()
    }

    #[test]
    fn sql_server_batches_end_at_go_lines_outside_strings_and_comments() {
        let sql = "-- head\nCREATE TABLE t (a int)\nGO\n\nINSERT INTO t VALUES (N'x\nGO\ny'); \
                   SELECT go FROM t\n  go  \n-- GO\nSELECT 'GO'\r\nGo -- next\r\n/*\nGO\n*/ SELECT 3";
        assert_eq!(
            batches(Mssql, sql),
            [
                "CREATE TABLE t (a int)",
                "INSERT INTO t VALUES (N'x\nGO\ny'); SELECT go FROM t",
                "SELECT 'GO'",
                "SELECT 3",
            ]
        );
        assert_eq!(
            batches(Postgres, "SELECT 1; GO"),
            pieces(Postgres, "SELECT 1; GO")
        );
    }

    #[test]
    fn sql_server_batch_repeats_are_refused_with_their_line() {
        let err = split_batches(
            Mssql,
            "SELECT 1\nGO\nINSERT INTO t DEFAULT VALUES\n GO 2 -- twice\n",
        );
        assert_eq!(
            err.unwrap_err().message,
            "Line 4 repeats a batch with \"GO 2\", which restore does not run"
        );
        assert_eq!(batches(Mssql, "SELECT 1\nGO x\n"), ["SELECT 1\nGO x"]);
    }

    #[test]
    fn transaction_control_is_found_where_it_would_run() {
        for (engine, unit) in [
            (Sqlite, "BEGIN TRANSACTION"),
            (Sqlite, "commit"),
            (Postgres, "START TRANSACTION ISOLATION LEVEL SERIALIZABLE"),
            (Postgres, "END"),
            (Postgres, "ROLLBACK TO SAVEPOINT a"),
            (Mysql, "LOCK TABLES `t` WRITE"),
            (Mariadb, "/*!40000 UNLOCK TABLES */"),
            (
                Mssql,
                "SET NOCOUNT ON;\nBEGIN TRAN\nINSERT INTO t VALUES (1)\nCOMMIT",
            ),
            (Mssql, "IF @@TRANCOUNT > 0 ROLLBACK"),
            (Mssql, "begin distributed transaction"),
        ] {
            assert!(unit_facts(engine, unit).transaction, "{engine:?}: {unit}");
        }
        for (engine, unit) in [
            (
                Postgres,
                "CREATE FUNCTION f() RETURNS void AS $$ BEGIN COMMIT; END $$ LANGUAGE plpgsql",
            ),
            (Postgres, "DO $$ BEGIN PERFORM 1; END $$"),
            (Postgres, "LOCK TABLE t"),
            (
                Sqlite,
                "CREATE TRIGGER g AFTER INSERT ON t BEGIN DELETE FROM u; END",
            ),
            (Mysql, "SET FOREIGN_KEY_CHECKS=0"),
            (Mssql, "IF 1 = 1 BEGIN INSERT INTO t VALUES ('COMMIT') END"),
            (Mssql, "CREATE OR ALTER PROCEDURE p AS BEGIN TRAN; COMMIT"),
            (Mssql, "SELECT [commit] FROM t -- ROLLBACK"),
        ] {
            assert!(!unit_facts(engine, unit).transaction, "{engine:?}: {unit}");
        }
    }

    #[test]
    fn units_that_switch_database_drop_objects_or_read_stdin_are_flagged() {
        assert!(unit_facts(Mysql, "USE `other`").uses_database);
        assert!(unit_facts(Mssql, "SET NOCOUNT ON;\nUSE [other];\nSELECT 1").uses_database);
        assert!(!unit_facts(Mssql, "SELECT [use] FROM t").uses_database);
        assert!(unit_facts(Postgres, "DROP TABLE IF EXISTS t").drops);
        assert!(!unit_facts(Postgres, "SELECT 'DROP TABLE t'").drops);
        let mssql_drop = "IF OBJECT_ID(N'[dbo].[t]', N'U') IS NOT NULL DROP TABLE [dbo].[t]";
        assert!(unit_facts(Mssql, mssql_drop).drops);
        assert!(!unit_facts(Mssql, "CREATE PROCEDURE p AS DROP TABLE t").drops);
        assert!(unit_facts(Postgres, "COPY public.t (a, b) FROM stdin").copy_from_stdin);
        assert!(!unit_facts(Postgres, "COPY t TO STDOUT").copy_from_stdin);
        assert!(!unit_facts(Postgres, "COPY t FROM '/tmp/t.csv'").copy_from_stdin);
        assert!(!unit_facts(Mysql, "COPY t FROM stdin").copy_from_stdin);
    }

    #[test]
    fn definer_clauses_are_cut_from_view_ddl() {
        let ddl =
            "CREATE ALGORITHM=UNDEFINED DEFINER=`ro ot`@`%` SQL SECURITY DEFINER VIEW `v` AS \
                   select 'DEFINER=x' AS `a`";
        assert_eq!(
            without_definer(Mysql, ddl),
            "CREATE ALGORITHM=UNDEFINED SQL SECURITY DEFINER VIEW `v` AS select 'DEFINER=x' AS `a`"
        );
        let plain = "CREATE VIEW v AS SELECT 1 AS definer";
        assert_eq!(without_definer(Mariadb, plain), plain);
        assert_eq!(
            without_definer(Mariadb, "CREATE DEFINER=root@localhost VIEW v AS SELECT 1"),
            "CREATE VIEW v AS SELECT 1"
        );
    }

    #[test]
    fn mentions_match_bare_words_in_any_case_and_quoted_names_exactly() {
        let ddl =
            "CREATE VIEW \"Top\" AS SELECT * FROM base_view JOIN \"Odd\" USING (id) -- other_view";
        assert!(mentions(Postgres, ddl, "BASE_VIEW"));
        assert!(mentions(Postgres, ddl, "Odd"));
        assert!(!mentions(Postgres, ddl, "odd"));
        assert!(!mentions(Postgres, ddl, "other_view"));
        assert!(!mentions(Postgres, "SELECT 'base_view'", "base_view"));
    }

    #[test]
    fn requalify_moves_schema_qualified_names_only() {
        let ddl = "CREATE VIEW \"src\".v AS SELECT src.t.id, x.src FROM src.t JOIN src2.u ON 'src.t' = src -- src.t";
        assert_eq!(
            requalify(Postgres, ddl, "src", Some("tgt")),
            "CREATE VIEW \"tgt\".v AS SELECT \"tgt\".t.id, x.src FROM \"tgt\".t JOIN src2.u ON 'src.t' = src -- src.t"
        );
        assert_eq!(
            requalify(Postgres, ddl, "src", None),
            "CREATE VIEW v AS SELECT t.id, x.src FROM t JOIN src2.u ON 'src.t' = src -- src.t"
        );
        let sequence = "nextval('src.\"it''s_seq\"'::regclass)";
        assert_eq!(
            requalify(Postgres, sequence, "src", Some("tgt")),
            "nextval('\"tgt\".\"it''s_seq\"'::regclass)"
        );
        let mssql = "FOREIGN KEY ([a]) REFERENCES [Src].[p] ([id]), SRC.q";
        assert_eq!(
            requalify(Mssql, mssql, "Src", Some("tgt")),
            "FOREIGN KEY ([a]) REFERENCES [tgt].[p] ([id]), [tgt].q"
        );
        let mysql = "select `db1`.`t`.`id` AS `id` from `db1`.`t`";
        assert_eq!(
            requalify(Mysql, mysql, "db1", None),
            "select `t`.`id` AS `id` from `t`"
        );
    }

    #[test]
    fn retarget_index_renames_the_index_and_its_table_only() {
        let pg =
            "CREATE UNIQUE INDEX orders_email_idx ON public.orders USING btree (lower(email)) \
                  WHERE (orders.id > 0)";
        assert_eq!(
            retarget_index(Postgres, pg, "\"copy_email_idx\"", "\"arch\".\"copy\"").as_deref(),
            Some(
                "CREATE UNIQUE INDEX \"copy_email_idx\" ON \"arch\".\"copy\" USING btree \
                 (lower(email)) WHERE (orders.id > 0)"
            )
        );
        let only = "CREATE INDEX \"Ix\" ON ONLY \"S\".\"T\" USING btree (a)";
        assert_eq!(
            retarget_index(Postgres, only, "\"n\"", "\"t\"").as_deref(),
            Some("CREATE INDEX \"n\" ON ONLY \"t\" USING btree (a)")
        );
        let sqlite =
            "create index if not exists main.ix_parent on parent (name) where name <> 'on x'";
        assert_eq!(
            retarget_index(Sqlite, sqlite, "\"ix_copy\"", "\"copy\"").as_deref(),
            Some("create index if not exists \"ix_copy\" on \"copy\" (name) where name <> 'on x'")
        );
        assert_eq!(
            retarget_index(Postgres, "CREATE INDEX ON t (a)", "n", "u"),
            None
        );
        assert_eq!(retarget_index(Sqlite, "CREATE TABLE t (a)", "n", "u"), None);
    }

    #[test]
    fn splitting_a_large_script_streams_its_statements() {
        let script = "INSERT INTO t VALUES (1, 'a;b');\n".repeat(20_000);
        let ranges = split_statements(Sqlite, &script);
        assert_eq!(ranges.len(), 20_000);
        assert_eq!(
            &script[ranges[19_999].clone()],
            "INSERT INTO t VALUES (1, 'a;b')"
        );
    }

    #[test]
    fn identity_inserts_turned_on_are_listed_once() {
        let sql = "SET IDENTITY_INSERT [dbo].[a b] ON;\nINSERT INTO x VALUES ('SET IDENTITY_INSERT y ON');\n\
                   SET IDENTITY_INSERT [dbo].[a b] OFF;\nset identity_insert c on\n\
                   -- SET IDENTITY_INSERT d ON\nSET IDENTITY_INSERT [dbo].[a b] ON";
        assert_eq!(identity_inserts(sql), ["[dbo].[a b]", "c"]);
    }

    #[test]
    fn splits_on_top_level_semicolons_only() {
        let sql = "SELECT 'a;b'; -- c;\n SELECT \"x;\" /* ; */ ;; SELECT 3";
        let expected = ["SELECT 'a;b'", "SELECT \"x;\"", "SELECT 3"];
        assert_eq!(pieces(Postgres, sql), expected);
    }

    #[test]
    fn postgres_dollar_quotes_and_nested_comments() {
        let sql = "CREATE FUNCTION f() RETURNS int AS $body$ SELECT 1; $body$ LANGUAGE sql; \
                   /* a /* b; */ c; */ SELECT $1";
        let got = pieces(Postgres, sql);
        assert_eq!(got.len(), 2);
        assert!(got[0].ends_with("LANGUAGE sql"));
        assert_eq!(got[1], "SELECT $1");
        let escaped = "SELECT E'it\\'s;'; SELECT 2";
        assert_eq!(pieces(Postgres, escaped).len(), 2);
    }

    #[test]
    fn mysql_comments_quotes_and_bodies() {
        let hash = "SELECT 1 # x;\n; SELECT `a;b`";
        assert_eq!(pieces(Mysql, hash).len(), 2);
        let dashes = "SELECT 'it\\'s;'; SELECT 1--1;";
        assert_eq!(pieces(Mysql, dashes), ["SELECT 'it\\'s;'", "SELECT 1--1"]);
        let body = "CREATE PROCEDURE p() BEGIN IF 1 THEN SELECT 1; END IF; SELECT 2; END; CALL p()";
        assert_eq!(pieces(Mysql, body).len(), 2);
    }

    #[test]
    fn sqlite_trigger_body_stays_whole() {
        let sql = "CREATE TRIGGER t AFTER INSERT ON a BEGIN UPDATE b SET n = n + 1; END; SELECT 1";
        assert_eq!(pieces(Sqlite, sql).len(), 2);
    }

    #[test]
    fn quote_ident_doubles_the_closing_quote() {
        assert_eq!(quote_ident(Postgres, "we\"ird"), "\"we\"\"ird\"");
        assert_eq!(quote_ident(Mariadb, "a`b"), "`a``b`");
        assert_eq!(quote_ident(Mssql, "a]b"), "[a]]b]");
    }

    #[test]
    fn mssql_brackets() {
        assert_eq!(pieces(Mssql, "SELECT [a;b] FROM #t; SELECT 2").len(), 2);
    }

    fn source(schema: Option<&str>, table: &str) -> Option<EditSource> {
        Some(EditSource {
            schema: schema.map(str::to_owned),
            table: table.to_owned(),
        })
    }

    #[test]
    fn edit_source_reads_one_plain_table() {
        let preview = "SELECT * FROM \"public\".\"Users\" LIMIT 1000;";
        assert_eq!(
            edit_source(Postgres, preview),
            source(Some("public"), "Users")
        );
        let listed = "-- mine\nSELECT u.id, Name FROM Users u WHERE id > 3 ORDER BY 1";
        assert_eq!(edit_source(Postgres, listed), source(None, "users"));
        assert_eq!(edit_source(Mysql, listed), source(None, "Users"));
        let top = "SELECT TOP (10) [id], [a]]b] FROM [dbo].[t] AS x";
        assert_eq!(edit_source(Mssql, top), source(Some("dbo"), "t"));
        let quoted = "SELECT `id` FROM `shop`.`orders` WHERE note = 'JOIN'";
        assert_eq!(edit_source(Mariadb, quoted), source(Some("shop"), "orders"));
    }

    #[test]
    fn edit_source_rejects_anything_but_one_plain_table() {
        for sql in [
            "SELECT * FROM a JOIN b ON a.id = b.id",
            "SELECT * FROM a, b",
            "SELECT count(*) FROM a",
            "SELECT id AS x FROM a",
            "SELECT DISTINCT id FROM a",
            "SELECT * FROM a WHERE id IN (SELECT id FROM b)",
            "SELECT * FROM a; SELECT * FROM b",
            "SELECT id FROM a GROUP BY id",
            "SELECT 1 FROM a",
            "SELECT * FROM x.y.z",
            "UPDATE a SET id = 1",
            "SELECT * FROM 'a'",
            "WITH c AS (SELECT 1) SELECT * FROM c",
        ] {
            assert_eq!(edit_source(Postgres, sql), None, "{sql}");
        }
        assert_eq!(edit_source(Mysql, "SELECT * FROM \"a\""), None);
    }

    #[test]
    fn read_only_accepts_plain_reads() {
        for sql in [
            "SELECT 1",
            "  -- note\n select * from t where name = 'delete'",
            "WITH x AS (SELECT 1) SELECT * FROM x",
            "SHOW TABLES",
            "EXPLAIN SELECT 1",
            "EXPLAIN DELETE FROM t",
            "DESCRIBE t",
            "VALUES (1)",
            "SELECT update_time FROM t; SELECT 2",
            "",
        ] {
            assert!(is_read_only_statement(Postgres, sql), "{sql}");
        }
        assert!(is_read_only_statement(Postgres, "TABLE t"));
        assert!(is_read_only_statement(Sqlite, "PRAGMA table_info(t)"));
    }

    #[test]
    fn read_only_rejects_writes() {
        for sql in [
            "INSERT INTO t VALUES (1)",
            "SELECT 1; DELETE FROM t",
            "WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d",
            "SELECT * INTO backup FROM t",
            "SELECT * FROM t FOR UPDATE",
            "SELECT * FROM t FOR SHARE",
            "EXPLAIN ANALYZE DELETE FROM t",
            "EXPLAIN (ANALYZE) UPDATE t SET a = 1",
            "DROP TABLE t",
            "SET x = 1",
        ] {
            assert!(!is_read_only_statement(Postgres, sql), "{sql}");
        }
        assert!(!is_read_only_statement(Mysql, "TABLE t"));
        assert!(!is_read_only_statement(Sqlite, "PRAGMA journal_mode = WAL"));
        let hidden = "SELECT 1 /*!50000 ; DELETE FROM t */";
        assert!(!is_read_only_statement(Mysql, hidden));
    }

    fn writes(engine: Engine, sql: &str) {
        assert!(!is_read_only_statement(engine, sql), "{engine:?}: {sql}");
    }

    #[test]
    fn read_only_rejects_mssql_statements_without_separators() {
        for sql in [
            "SELECT 1 DROP TABLE t",
            "SELECT 1 TRUNCATE TABLE t",
            "SELECT 1 EXEC('DEL'+'ETE FROM t')",
            "SELECT 1 EXECUTE sp_rename 't', 'u'",
            "SELECT 1 COMMIT",
            "SELECT * FROM OPENROWSET('SQLNCLI', 'x', 'SELECT 1')",
            "WITH c AS (SELECT 1 AS n) SELECT n FROM c BEGIN TRAN",
        ] {
            writes(Mssql, sql);
        }
        let reads = "SELECT [drop], 'exec' FROM t";
        assert!(is_read_only_statement(Mssql, reads));
    }

    #[test]
    fn read_only_rejects_postgres_session_escapes() {
        for sql in [
            "SELECT set_config('default_transaction_read_only', 'off', false)",
            "SELECT pg_catalog.SET_CONFIG('standard_conforming_strings', 'off', false)",
            "SELECT \"set_config\"('transaction_read_only', 'off', false)",
            "WITH x AS (SELECT '\\''), d AS (DELETE FROM t RETURNING 1) SELECT 1 FROM d -- '",
            "SELECT E'\\'', 1; DELETE FROM t; -- '",
            "SELECT U&\"pg_terminate\\005fbackend\"(42)",
            "SELECT u&\"!0073et_config\" UESCAPE '!' ('a', 'b', false)",
            "SELECT query_to_xml('SELECT pg_terminate_backend(42)', true, true, '')",
            "SELECT * FROM ts_stat('SELECT pg_terminate_backend(42)')",
        ] {
            writes(Postgres, sql);
        }
        for sql in [
            "SELECT U&'d\\0061t'",
            "SELECT u & \"flags\" FROM t",
            "SELECT pg_stat_get_numscans(1)",
        ] {
            assert!(is_read_only_statement(Postgres, sql), "{sql}");
        }
        assert!(is_read_only_statement(Postgres, "SELECT 'set_config'"));
    }

    #[test]
    fn read_only_rejects_effects_that_outlive_the_rollback() {
        for sql in [
            "SELECT nextval('orders_id_seq')",
            "SELECT setval('s', 1)",
            "SELECT * FROM dblink('host=x', 'DELETE FROM t') AS r(n int)",
            "SELECT public.dblink_exec('DELETE FROM t')",
            "SELECT lo_export(16409, '/tmp/x')",
            "SELECT lo_import('/etc/passwd')",
            "SELECT lo_unlink(1), lo_from_bytea(0, 'x'), lo_put(1, 0, 'x')",
            "SELECT pg_terminate_backend(42)",
            "SELECT pg_catalog.pg_cancel_backend(42)",
            "SELECT pg_reload_conf()",
            "SELECT pg_rotate_logfile()",
            "SELECT pg_switch_wal()",
            "SELECT pg_create_restore_point('x')",
            "SELECT pg_advisory_lock(1)",
            "SELECT \"NEXTVAL\"('s')",
            "SELECT pg_drop_replication_slot('s')",
            "SELECT * FROM pg_logical_slot_get_changes('s', NULL, NULL)",
            "SELECT pg_stat_reset(), pg_stat_reset_shared('bgwriter')",
            "SELECT pg_advisory_unlock_all()",
            "SELECT pg_promote()",
        ] {
            writes(Postgres, sql);
        }
        assert!(is_read_only_statement(
            Postgres,
            "SELECT 'nextval', currval_x FROM t"
        ));
        writes(Mssql, "SELECT NEXT VALUE FOR dbo.order_ids");
        writes(Mssql, "SELECT next  value\nfor s");
        writes(Mariadb, "SELECT NEXT VALUE FOR s");
        writes(Mariadb, "SELECT nextval(s), setval(s, 9)");
        writes(Mariadb, "SELECT `nextval`(s)");
        writes(Mariadb, "SELECT `setval`(s, 9)");
        writes(Postgres, "SELECT $é$'$é$, pg_terminate_backend(1), $é$'$é$");
        for engine in [Mysql, Mariadb] {
            writes(engine, "SELECT GET_LOCK('a', 0)");
            writes(engine, "SELECT release_lock('a'), RELEASE_ALL_LOCKS()");
            writes(engine, "SELECT @v := 1");
            writes(engine, "SELECT `GET_LOCK`('a', 0)");
            writes(engine, "SELECT `release_lock`('a'), `RELEASE_ALL_LOCKS`()");
            writes(engine, "SELECT LAST_INSERT_ID(5)");
            writes(engine, "SELECT `last_insert_id`(id + 1) FROM t");
            assert!(is_read_only_statement(engine, "SELECT @v"));
            assert!(is_read_only_statement(engine, "SELECT LAST_INSERT_ID()"));
        }
        assert!(is_read_only_statement(
            Mariadb,
            "SELECT PREVIOUS VALUE FOR s"
        ));
        assert!(is_read_only_statement(Mssql, "SELECT next, value FROM t"));
    }

    #[test]
    fn read_only_allows_only_listed_sqlite_pragmas() {
        for sql in [
            "PRAGMA table_info(t)",
            "PRAGMA main.index_list('t')",
            "PRAGMA table_xinfo = t",
            "PRAGMA integrity_check(10)",
            "PRAGMA foreign_key_check",
            "PRAGMA user_version",
            "pragma SCHEMA_VERSION",
            "PRAGMA compile_options",
            "SELECT * FROM pragma_table_info('t')",
        ] {
            assert!(is_read_only_statement(Sqlite, sql), "{sql}");
        }
        for sql in [
            "PRAGMA foreign_keys(0)",
            "PRAGMA foreign_keys = 0",
            "PRAGMA journal_mode(OFF)",
            "PRAGMA main.journal_mode = WAL",
            "PRAGMA synchronous(0)",
            "PRAGMA query_only(0)",
            "PRAGMA user_version(7)",
            "PRAGMA user_version = 7",
            "PRAGMA main.schema_version = 1",
            "PRAGMA foreign_keys",
            "PRAGMA \"table_info\"(t)",
            "PRAGMA",
        ] {
            writes(Sqlite, sql);
        }
    }

    #[test]
    fn read_only_rejects_mysql_hidden_statements() {
        let mariadb = "SELECT 1 /*M! ; SET SESSION TRANSACTION READ WRITE; DELETE FROM t */";
        for engine in [Mysql, Mariadb] {
            writes(engine, mariadb);
            writes(engine, "SELECT 1 /*M!100100 ; DELETE FROM t */");
            for skipped in [
                "SELECT 1 /*!99999 ' */ ; COMMIT; DELETE FROM t; -- '",
                "SELECT 1 /*!99999 \" */ ; COMMIT; DELETE FROM t; -- \"",
                "SELECT 1 /*!99999 ` */ ; COMMIT; DELETE FROM t; -- `",
                "SELECT 1 /*!99999 # */ ; DELETE FROM t",
                "SELECT 1 /*M! ' */ ; COMMIT; DELETE FROM t; -- '",
            ] {
                writes(engine, skipped);
                assert!(explain_sql(engine, skipped).is_none(), "{skipped}");
            }
            for reads in [
                "SELECT /*+ NO_INDEX_MERGE(t) */ 1 /* ! */",
                "SELECT '/*!99999 '",
            ] {
                assert!(is_read_only_statement(engine, reads), "{reads}");
            }
            writes(engine, "SELECT 'a\\'; DELETE FROM t; -- '");
            writes(engine, "DESCRIBE ANALYZE DELETE FROM t");
        }
        assert!(is_read_only_statement(Mariadb, "DESCRIBE t"));
    }

    const ALL: [Engine; 5] = [Postgres, Mysql, Mariadb, Mssql, Sqlite];

    fn refused(engine: Engine, text: &str, problem: &str) {
        let err = check_condition(engine, text).expect_err(text);
        let expected = format!("The condition {problem}");
        assert_eq!(err.message, expected, "{engine:?}: {text}");
    }

    #[test]
    fn check_condition_refuses_escapes() {
        let long = "a = 1 AND ".repeat(1001);
        for engine in ALL {
            refused(engine, "1=1) OR (1=1", "has unbalanced parentheses");
            refused(engine, "(1=1", "has unbalanced parentheses");
            refused(engine, "1=1; DROP TABLE t", "must not contain ';'");
            refused(engine, "1=1 -- x", "must not contain comments");
            refused(engine, "1=1 /* x */", "must not contain comments");
            refused(engine, "name = 'x", "has an unterminated quote");
            refused(engine, &long, "is too long");
        }
        for engine in [Mysql, Mariadb] {
            refused(engine, "1=1 # x", "must not contain comments");
            refused(engine, "1=1 /*! OR 1=1 */", "must not contain comments");
            refused(
                engine,
                "1=1 /*M! ; DELETE FROM t */",
                "must not contain comments",
            );
            let escaped = "name = 'it\\'s' OR 1=1";
            refused(engine, escaped, "must not contain backslash-escaped quotes");
            refused(
                engine,
                "note = \"a\\\" OR 1=1",
                "must not contain backslash-escaped quotes",
            );
            refused(engine, "id = ?", "must not contain bind parameters");
        }
        refused(
            Postgres,
            "x = $$;$$",
            "must not contain dollar-quoted strings",
        );
        refused(
            Postgres,
            "x = $t$a$t$",
            "must not contain dollar-quoted strings",
        );
        refused(
            Postgres,
            "x = E'\\''",
            "must not contain backslash-escaped quotes",
        );
        let hidden = "x = $é$'$é$ OR pg_terminate_backend(1) IS NOT NULL OR x = $é$'$é$";
        refused(Postgres, hidden, "must not contain dollar-quoted strings");
        for text in [
            "id = $1",
            "x = @$1",
            "x = $1and y = 1",
            "x = 1$1",
            "x = 1$a$",
            "x IN (1$a$, 2$a$)",
        ] {
            refused(Postgres, text, "must not contain bind parameters");
        }
        for text in [
            "id = ?", "id = ?1", "id = :id", "id = @id", "id = $id", "id = #id",
        ] {
            refused(Sqlite, text, "must not contain bind parameters");
        }
        refused(Mssql, "id = @P1", "must not contain bind parameters");
        refused(Mssql, "id = @id", "must not contain bind parameters");
        refused(Mssql, "[a = 1", "has an unterminated quote");
    }

    #[test]
    fn check_condition_accepts_ordinary_conditions() {
        for engine in ALL {
            for text in [
                "name = 'a;b'",
                "note = ')'",
                "name = 'O''Brien'",
                "(a = 1 OR b IN (1, 2))",
                "note = '-- x /* y'",
            ] {
                assert!(check_condition(engine, text).is_ok(), "{engine:?}: {text}");
            }
        }
        for (engine, text) in [
            (Mssql, "[weird name] = 1"),
            (Mssql, "path = 'C:\\'"),
            (Mssql, "@@ROWCOUNT >= 0"),
            (Postgres, "data ? 'key' AND n::int = 1"),
            (Postgres, "a$1 = 1 AND @ x > 0"),
            (Mysql, "a--1 = 2"),
            (Sqlite, "[weird name] = 1"),
        ] {
            assert!(check_condition(engine, text).is_ok(), "{engine:?}: {text}");
        }
    }

    #[test]
    fn read_only_rejects_transaction_and_session_control() {
        let control = "BEGIN|START TRANSACTION|COMMIT|END|ROLLBACK|ABORT|SAVEPOINT a|RELEASE a|\
            SET x = 1|RESET ALL|DO $$ BEGIN END $$|CALL p()|LOCK TABLE t|COPY t TO STDOUT|VACUUM|\
            ANALYZE t|LISTEN c|NOTIFY c";
        for sql in control.split('|') {
            for engine in [Postgres, Mysql, Mariadb, Mssql, Sqlite] {
                writes(engine, sql);
            }
        }
    }

    #[test]
    fn detects_transaction_control() {
        let control = [
            (
                Postgres,
                "begin|SELECT 1; COMMIT|start transaction|END|rollback to savepoint a",
            ),
            (
                Postgres,
                "ABORT|RELEASE SAVEPOINT a|PREPARE TRANSACTION 'x'|COMMIT PREPARED 'x'",
            ),
            (
                Sqlite,
                "BEGIN IMMEDIATE|END|COMMIT|SAVEPOINT a|RELEASE a|ROLLBACK",
            ),
        ];
        let plain = [
            (
                Postgres,
                "SELECT 'commit'|UPDATE t SET begin = 1|-- commit\nSELECT 1",
            ),
            (Postgres, "PREPARE s AS SELECT 1|START REPLICA"),
            (
                Sqlite,
                "SELECT 'begin'|ABORT|CREATE TRIGGER g AFTER INSERT ON t BEGIN SELECT 1; END",
            ),
        ];
        for (expected, cases) in [(true, &control[..]), (false, &plain[..])] {
            for &(engine, list) in cases {
                for sql in list.split('|') {
                    let got = controls_transaction(engine, sql);
                    assert_eq!(got, expected, "{engine:?}: {sql}");
                }
            }
        }
    }

    fn statement_risks(engine: Engine, sql: &str) -> Vec<Risk> {
        let split = split_with_risks(engine, sql);
        sorted_unique(split.into_iter().flat_map(|(_, risks)| risks))
    }

    #[test]
    fn risks_name_what_drops_empties_or_rewrites_every_row() {
        use Risk::*;
        for (sql, expected) in [
            ("DROP TABLE t", vec![Drop]),
            ("truncate t", vec![Truncate]),
            ("ALTER TABLE t DROP COLUMN c", vec![Alter]),
            ("DELETE FROM t", vec![DeleteAll]),
            ("UPDATE t SET a = 1", vec![UpdateAll]),
            (
                "UPDATE t SET a = (SELECT b FROM u WHERE u.id = 1)",
                vec![UpdateAll],
            ),
            (
                "WITH d AS (DELETE FROM t) SELECT 1 WHERE 1 = 1",
                vec![DeleteAll],
            ),
            ("EXPLAIN ANALYZE DELETE FROM t", vec![DeleteAll]),
            (
                "DELETE FROM b; DROP TABLE a; DROP TABLE c",
                vec![Drop, DeleteAll],
            ),
        ] {
            assert_eq!(statement_risks(Postgres, sql), expected, "{sql}");
        }
    }

    #[test]
    fn risks_pass_filtered_writes_and_clauses() {
        for sql in [
            "DELETE FROM t WHERE id = 1",
            "UPDATE t SET a = 1 WHERE id IN (SELECT id FROM u)",
            "WITH c AS (SELECT 1) DELETE FROM t WHERE id IN (SELECT * FROM c)",
            "SELECT * FROM t FOR UPDATE",
            "SELECT * FROM t FOR NO KEY UPDATE",
            "INSERT INTO t VALUES (1) ON CONFLICT (id) DO UPDATE SET a = 1",
            "GRANT SELECT, UPDATE, DELETE ON t TO r",
            "EXPLAIN DELETE FROM t",
            "SELECT 'DROP TABLE t', \"delete\" FROM t",
            "",
        ] {
            assert!(statement_risks(Postgres, sql).is_empty(), "{sql}");
        }
        let trigger = "CREATE TRIGGER g AFTER UPDATE ON t BEGIN DELETE FROM u; END";
        assert!(statement_risks(Sqlite, trigger).is_empty());
        let upsert = "INSERT INTO t VALUES (1) ON DUPLICATE KEY UPDATE a = 1";
        assert!(statement_risks(Mysql, upsert).is_empty());
        assert!(statement_risks(Mysql, "SELECT TRUNCATE(1.5, 0)").is_empty());
    }

    #[test]
    fn risks_find_mssql_statements_without_separators() {
        use Risk::*;
        for (sql, expected) in [
            ("SELECT 1 DROP TABLE t", vec![Drop]),
            ("SELECT 1 DELETE FROM t", vec![DeleteAll]),
            ("DELETE FROM t SELECT * FROM u WHERE a = 1", vec![DeleteAll]),
            ("ALTER TABLE t DROP COLUMN c", vec![Alter]),
            ("UPDATE STATISTICS t", vec![]),
            (
                "MERGE t USING u ON t.id = u.id WHEN MATCHED THEN DELETE",
                vec![DeleteAll],
            ),
            ("GRANT ALTER ON SCHEMA::dbo TO r", vec![]),
        ] {
            assert_eq!(statement_risks(Mssql, sql), expected, "{sql}");
        }
    }

    #[test]
    fn explain_wraps_one_plannable_statement() {
        let into = "UPDATE t SET a = 1 OUTPUT inserted.a INTO #x";
        for (engine, sql, expected) in [
            (Postgres, " -- c\nSELECT 1; ", Some("EXPLAIN SELECT 1")),
            (
                Sqlite,
                "DELETE FROM t",
                Some("EXPLAIN QUERY PLAN DELETE FROM t"),
            ),
            (
                Mariadb,
                "UPDATE t SET a = 1",
                Some("EXPLAIN UPDATE t SET a = 1"),
            ),
            (Mssql, into, Some(into)),
            (Postgres, "SELECT 1; SELECT 2", None),
            (Postgres, "(ANALYZE) DELETE FROM t", None),
            (Postgres, "ANALYZE t", None),
            (Postgres, "EXPLAIN SELECT 1", None),
            (Postgres, "DROP TABLE t", None),
            (Postgres, "", None),
            (Mysql, "SELECT 'a\\'; DELETE FROM t; -- '", None),
            (Mssql, "SELECT 1 EXEC('DELETE FROM t')", None),
            (Mssql, "SELECT 1 DROP TABLE t", None),
        ] {
            let got = explain_sql(engine, sql).map(|e| e.sql);
            assert_eq!(got.as_deref(), expected, "{engine:?}: {sql}");
        }
        let writes = |engine: Engine, sql: &str| explain_sql(engine, sql).map(|e| e.writes);
        assert_eq!(writes(Mysql, "WITH c AS (SELECT 1) SELECT 2"), Some(false));
        assert_eq!(writes(Mysql, "DELETE FROM t"), Some(true));
    }

    #[test]
    fn explain_on_mssql_takes_set_only_as_an_update_clause() {
        let merge = "MERGE t USING u ON t.id = u.id WHEN MATCHED THEN UPDATE SET t.a = u.a";
        for sql in ["UPDATE t SET a += 1, b = 2 WHERE id = 1", merge] {
            assert!(explain_sql(Mssql, sql).is_some(), "{sql}");
        }
        for sql in [
            "UPDATE t SET a = 1 SET SHOWPLAN_TEXT OFF DELETE FROM t",
            "UPDATE t SET SHOWPLAN_TEXT OFF",
            "UPDATE t SET a = 1 SET NOEXEC OFF",
            "SELECT 1 SET PARSEONLY OFF",
            "SELECT 1 SET FMTONLY OFF",
            "SELECT 1 SET STATISTICS IO ON",
            "SELECT 1 SET XACT_ABORT ON",
        ] {
            assert!(explain_sql(Mssql, sql).is_none(), "{sql}");
        }
    }

    #[test]
    fn risks_hold_under_either_mysql_string_escaping() {
        let hidden = "SELECT 'a\\'; DROP TABLE t; -- '";
        for engine in [Mysql, Mariadb] {
            let split = split_with_risks(engine, hidden);
            assert_eq!(split, [(0..hidden.len(), vec![Risk::Drop])], "{engine:?}");
        }
    }

    #[test]
    fn a_begin_outside_a_routine_body_never_hides_later_statements() {
        let column = "CREATE TABLE t (begin int); DROP TABLE x;";
        assert_eq!(pieces(Postgres, column).len(), 2);
        assert_eq!(statement_risks(Postgres, column), [Risk::Drop]);
        let named = "CREATE TABLE begin (a int); DROP TABLE x; END;";
        assert_eq!(statement_risks(Mysql, named), [Risk::Drop]);
        let open = "CREATE PROCEDURE p() BEGIN SELECT 1; DROP TABLE x;";
        assert_eq!(statement_risks(Mysql, open), [Risk::Drop]);
        let created = "CREATE TABLE t (begin int); SELECT 1";
        assert!(!is_read_only_statement(Postgres, created));
        assert!(!is_read_only_statement(Mysql, open));
    }

    #[test]
    fn risks_see_statements_behind_executable_comments() {
        use Risk::*;
        for (engine, sql, expected) in [
            (Mysql, "/*!40101 SET x=1 */ TRUNCATE t", vec![Truncate]),
            (Mariadb, "/*M!100100 SET x=1 */ DROP TABLE t", vec![Drop]),
            (Mysql, "/*!99999 EXPLAIN */ DELETE FROM t", vec![DeleteAll]),
            (Mysql, "/*!99999 CREATE */ DROP TABLE t", vec![Drop]),
        ] {
            assert_eq!(statement_risks(engine, sql), expected, "{sql}");
        }
    }
}
