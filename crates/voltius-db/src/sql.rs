use crate::Engine;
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
}

struct Lexer<'a> {
    engine: Engine,
    sql: &'a str,
    bytes: &'a [u8],
    pos: usize,
    exec_comments: usize,
    backslash: bool,
}

fn is_mysql(engine: Engine) -> bool {
    matches!(engine, Engine::Mysql | Engine::Mariadb)
}

fn word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$' || b == b'@' || b >= 0x80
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

impl Lexer<'_> {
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
    }

    fn skip_dollar_quote(&mut self) -> bool {
        let tag_len = self.bytes[self.pos + 1..]
            .iter()
            .take_while(|b| b.is_ascii_alphanumeric() || **b == b'_')
            .count();
        let tag_end = self.pos + 1 + tag_len;
        let starts_with_digit = self.peek(1).is_some_and(|b| b.is_ascii_digit());
        if starts_with_digit || self.bytes.get(tag_end) != Some(&b'$') {
            return false;
        }
        let tag = &self.sql[self.pos..=tag_end];
        self.pos = match self.sql[tag_end + 1..].find(tag) {
            Some(at) => tag_end + 1 + at + tag.len(),
            None => self.bytes.len(),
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
                _ if word_byte(b) => {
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
            });
        }
        None
    }

    fn skip_word(&mut self) {
        while self.peek(0).is_some_and(word_byte) {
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
        let first = self.tokens.first().map_or(0, |t| t.start);
        let last = self.tokens.last().map_or(0, |t| t.end);
        first..last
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

    fn calls(&self, function: &str) -> bool {
        self.tokens.iter().any(|t| {
            let text = &self.sql[t.start..t.end];
            let quoted = text.strip_prefix('"').and_then(|q| q.strip_suffix('"'));
            let name = if t.kind == Kind::Word {
                Some(text)
            } else {
                quoted
            };
            name.is_some_and(|n| n.eq_ignore_ascii_case(function))
        })
    }

    fn has_punct(&self, punct: u8) -> bool {
        self.tokens.iter().any(|t| t.kind == Kind::Punct(punct))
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
            Engine::Mssql => self.has_word(MSSQL_DENIED),
            Engine::Postgres => self.calls("set_config"),
            _ => false,
        };
        if denied {
            return false;
        }
        match first.to_ascii_uppercase().as_str() {
            "SELECT" | "WITH" | "VALUES" => !self.writes(),
            "TABLE" => engine == Engine::Postgres,
            "SHOW" => true,
            "EXPLAIN" | "DESCRIBE" | "DESC" => {
                !(self.has_word(&["ANALYZE", "ANALYSE"]) && self.writes())
            }
            "PRAGMA" => engine == Engine::Sqlite && !self.has_punct(b'='),
            _ => false,
        }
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

fn with_statements<T>(
    engine: Engine,
    backslash: bool,
    sql: &str,
    f: impl FnOnce(Vec<Statement<'_>>) -> T,
) -> T {
    let mut lexer = Lexer {
        engine,
        sql,
        bytes: sql.as_bytes(),
        pos: 0,
        exec_comments: 0,
        backslash,
    };
    let tokens: Vec<Token> = std::iter::from_fn(|| lexer.next_token()).collect();
    let word = |i: usize| {
        let token = tokens.get(i).filter(|t| t.kind == Kind::Word)?;
        Some(&sql[token.start..token.end])
    };
    let mut statements = Vec::new();
    let (mut start, mut depth) = (0, 0isize);
    for (i, token) in tokens.iter().enumerate() {
        let in_create = word(start).is_some_and(|w| is_any(w, &["CREATE"]));
        if let Some(current) = word(i).filter(|_| in_create) {
            let prev = i.checked_sub(1).and_then(word);
            depth = (depth + block_step(prev, current, word(i + 1))).max(0);
        }
        if token.kind == Kind::Punct(b';') && depth == 0 {
            if i > start {
                statements.push(Statement {
                    sql,
                    tokens: &tokens[start..i],
                });
            }
            start = i + 1;
        }
    }
    if start < tokens.len() {
        statements.push(Statement {
            sql,
            tokens: &tokens[start..],
        });
    }
    f(statements)
}

pub fn split_statements(engine: Engine, sql: &str) -> Vec<Range<usize>> {
    with_statements(engine, is_mysql(engine), sql, |statements| {
        statements.iter().map(Statement::range).collect()
    })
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

pub fn is_read_only_statement(engine: Engine, sql: &str) -> bool {
    backslash_modes(engine).iter().all(|&backslash| {
        with_statements(engine, backslash, sql, |statements| {
            statements.iter().all(|s| s.read_only(engine))
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use Engine::*;

    fn pieces(engine: Engine, sql: &str) -> Vec<&str> {
        let ranges = split_statements(engine, sql);
        ranges.into_iter().map(|r| &sql[r]).collect()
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
        ] {
            writes(Postgres, sql);
        }
        assert!(is_read_only_statement(Postgres, "SELECT 'set_config'"));
    }

    #[test]
    fn read_only_rejects_mysql_hidden_statements() {
        let mariadb = "SELECT 1 /*M! ; SET SESSION TRANSACTION READ WRITE; DELETE FROM t */";
        for engine in [Mysql, Mariadb] {
            writes(engine, mariadb);
            writes(engine, "SELECT 1 /*M!100100 ; DELETE FROM t */");
            writes(engine, "SELECT 'a\\'; DELETE FROM t; -- '");
            writes(engine, "DESCRIBE ANALYZE DELETE FROM t");
        }
        assert!(is_read_only_statement(Mariadb, "DESCRIBE t"));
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
}
