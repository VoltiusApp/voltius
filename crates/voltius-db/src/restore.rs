use crate::dump::{engine_named, DATABASE_LINE, ENGINE_LINE, TITLE};
use crate::edit::invalid;
use crate::export::string_literal;
use crate::import::{grouped, read_error, Encoding};
use crate::session::{guarded, no_open_transaction, Driver, Guard, Tx};
use crate::sql::{identity_inserts, quote_ident, split_batches, unit_facts};
use crate::{DbError, DbErrorKind, Engine, Value};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::ops::Range;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const MAX_SCRIPT_BYTES: u64 = 200 * 1024 * 1024;
const PREVIEW_STATEMENTS: usize = 20;
const MAX_ERRORS: usize = 100;
const FIRST_LINE_CHARS: usize = 120;
const PROGRESS_EVERY: Duration = Duration::from_millis(100);
const BOM: char = '\u{FEFF}';

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreOptions {
    pub transaction: bool,
    pub stop_on_error: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestorePreview {
    pub statements: u32,
    pub first: Vec<String>,
    pub manages_transactions: Option<u32>,
    pub uses_database: Option<u32>,
    pub drops: u32,
    /// From a Voltius dump's header.
    pub dump_engine: Option<Engine>,
    pub dump_database: Option<String>,
    pub encoding: String,
    pub size: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreProgress {
    pub done: u32,
    pub total: u32,
    pub errors: u32,
    pub bytes: u64,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreError {
    pub statement: u32,
    pub first_line: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreSummary {
    pub done: u32,
    pub failed: u32,
    pub errors: Vec<RestoreError>,
    pub elapsed_ms: u64,
}

/// A script read and split once, before a restore holds the connection.
pub struct RestoreScript {
    text: String,
    units: Vec<Range<usize>>,
    manages: Option<u32>,
    uses: Option<u32>,
    drops: u32,
    encoding: Encoding,
}

fn read_script(path: &Path) -> Result<(String, Encoding), DbError> {
    let size = std::fs::metadata(path).map_err(read_error)?.len();
    if size > MAX_SCRIPT_BYTES {
        return Err(invalid("The file is larger than 200 MB".to_owned()));
    }
    let bytes = std::fs::read(path).map_err(read_error)?;
    let (mut text, encoding) = match String::from_utf8(bytes) {
        Ok(text) => (text, Encoding::Utf8),
        Err(e) => (
            Encoding::Windows1252.decode(e.as_bytes()),
            Encoding::Windows1252,
        ),
    };
    if text.starts_with(BOM) {
        text.replace_range(..BOM.len_utf8(), "");
    }
    Ok((text, encoding))
}

fn first_line(sql: &str) -> String {
    let line = sql.lines().next().unwrap_or_default().trim_end();
    match line.char_indices().nth(FIRST_LINE_CHARS) {
        Some((at, _)) => format!("{}…", &line[..at]),
        None => line.to_owned(),
    }
}

fn copy_refused(number: u32, sql: &str) -> DbError {
    let named = named(number, sql, "loads COPY data from stdin");
    invalid(format!(
        "{named}, which restore cannot run; use a dump made with --inserts"
    ))
}

fn dump_source(text: &str) -> (Option<Engine>, Option<String>) {
    let mut lines = text.lines().map(|l| l.trim_end().strip_prefix("-- "));
    if lines.next().flatten() != Some(TITLE) {
        return (None, None);
    }
    let (mut engine, mut database) = (None, None);
    for line in lines.map_while(|l| l) {
        if let Some(name) = line.strip_prefix(ENGINE_LINE) {
            engine = engine_named(name);
        } else if let Some(name) = line.strip_prefix(DATABASE_LINE) {
            database = Some(name.to_owned());
        }
    }
    (engine, database)
}

impl RestoreScript {
    pub fn new(engine: Engine, text: String) -> Result<Self, DbError> {
        Self::split(engine, text, Encoding::Utf8)
    }

    /// `size` and the progress `bytes` count the decoded script, without a byte order mark.
    pub fn load(engine: Engine, path: &Path) -> Result<Self, DbError> {
        let (text, encoding) = read_script(path)?;
        Self::split(engine, text, encoding)
    }

    fn split(engine: Engine, text: String, encoding: Encoding) -> Result<Self, DbError> {
        let units = split_batches(engine, &text)?;
        let (mut manages, mut uses, mut drops) = (None, None, 0);
        for (number, range) in (1..).zip(&units) {
            let sql = &text[range.clone()];
            let facts = unit_facts(engine, sql);
            if facts.copy_from_stdin {
                return Err(copy_refused(number, sql));
            }
            if facts.transaction {
                manages.get_or_insert(number);
            }
            if facts.uses_database {
                uses.get_or_insert(number);
            }
            drops += u32::from(facts.drops);
        }
        Ok(Self {
            text,
            units,
            manages,
            uses,
            drops,
            encoding,
        })
    }

    fn unit(&self, number: u32) -> &str {
        &self.text[self.units[number as usize - 1].clone()]
    }

    pub fn preview(&self) -> RestorePreview {
        let (dump_engine, dump_database) = dump_source(&self.text);
        let first = self.units.iter().take(PREVIEW_STATEMENTS);
        RestorePreview {
            statements: self.units.len() as u32,
            first: first.map(|r| first_line(&self.text[r.clone()])).collect(),
            manages_transactions: self.manages,
            uses_database: self.uses,
            drops: self.drops,
            dump_engine,
            dump_database,
            encoding: self.encoding.name().to_owned(),
            size: self.text.len() as u64,
        }
    }
}

pub fn inspect_script(engine: Engine, path: &Path) -> Result<RestorePreview, DbError> {
    RestoreScript::load(engine, path).map(|script| script.preview())
}

fn named(number: u32, sql: &str, what: &str) -> String {
    let (number, line) = (grouped(number.into()), first_line(sql));
    format!("Statement {number} {what} ({line})")
}

pub(crate) fn statement_failed(e: DbError, number: u32, sql: &str) -> DbError {
    DbError {
        message: format!("{}: {}", named(number, sql, "failed"), e.message),
        ..e
    }
}

fn own_transaction(number: u32, sql: &str) -> DbError {
    let named = named(number, sql, "manages transactions itself");
    invalid(format!(
        "{named}, so the script cannot run in one transaction"
    ))
}

fn cancelled(transaction: bool, next: u32) -> DbError {
    if transaction {
        let message = "Restore cancelled; the transaction was rolled back";
        return DbError::new(DbErrorKind::Cancelled, message);
    }
    let message = format!(
        "Restore cancelled before statement {}; the ones before it were kept",
        grouped(next.into())
    );
    DbError {
        statement: Some(next),
        ..DbError::new(DbErrorKind::Cancelled, message)
    }
}

fn identity_offs<'t>(tables: impl IntoIterator<Item = &'t str>) -> Vec<String> {
    let tables = tables.into_iter();
    tables
        .map(|t| format!("SET IDENTITY_INSERT {t} OFF"))
        .collect()
}

fn use_database(engine: Engine, name: &str) -> String {
    format!("USE {}", quote_ident(engine, name))
}

pub(crate) fn search_path(engine: Engine, path: &str) -> String {
    let path = string_literal(engine, path);
    format!("SELECT pg_catalog.set_config('search_path', {path}, false)")
}

// Statements that put back what a script may change for the whole session.
async fn session_resets<D: Driver>(driver: &mut D, engine: Engine) -> Result<Vec<String>, DbError> {
    let mut resets = Vec::new();
    let checks = match engine {
        Engine::Mysql | Engine::Mariadb => {
            Some(("SELECT @@FOREIGN_KEY_CHECKS", "SET FOREIGN_KEY_CHECKS"))
        }
        Engine::Sqlite => Some(("PRAGMA foreign_keys", "PRAGMA foreign_keys")),
        Engine::Postgres | Engine::Mssql => None,
    };
    if let Some((read, set)) = checks {
        let on = driver.scalar(read).await?.truthy();
        resets.push(format!("{set}={}", u8::from(on)));
    }
    let (read, reset): (&str, fn(Engine, &str) -> String) = match engine {
        Engine::Postgres => ("SHOW search_path", search_path),
        Engine::Mysql | Engine::Mariadb => ("SELECT DATABASE()", use_database),
        Engine::Mssql => ("SELECT DB_NAME()", use_database),
        Engine::Sqlite => return Ok(resets),
    };
    match driver.scalar(read).await? {
        Value::Null => {}
        current => resets.push(reset(engine, &current.text())),
    }
    Ok(resets)
}

async fn reset_session<D: Driver>(driver: &mut D, resets: &[String]) {
    for reset in resets {
        let _ = driver.batch(reset).await;
    }
}

struct Savepoint {
    set: &'static str,
    keep: Option<&'static str>,
    undo: &'static str,
}

// A failed statement aborts a PostgreSQL transaction, and a SQL Server batch can fail halfway.
fn savepoint(engine: Engine) -> Option<Savepoint> {
    match engine {
        Engine::Postgres => Some(Savepoint {
            set: "SAVEPOINT voltius_restore",
            keep: Some("RELEASE SAVEPOINT voltius_restore"),
            undo: "ROLLBACK TO SAVEPOINT voltius_restore",
        }),
        Engine::Mssql => Some(Savepoint {
            set: "SAVE TRANSACTION voltius_restore",
            keep: None,
            undo: "ROLLBACK TRANSACTION voltius_restore",
        }),
        Engine::Mysql | Engine::Mariadb | Engine::Sqlite => None,
    }
}

async fn attempt<D: Driver>(
    driver: &mut D,
    sql: &str,
    savepoint: Option<&Savepoint>,
) -> Result<Option<DbError>, DbError> {
    let Some(savepoint) = savepoint else {
        return Ok(driver.batch(sql).await.err());
    };
    driver.batch(savepoint.set).await?;
    if let Err(e) = driver.batch(sql).await {
        return match driver.batch(savepoint.undo).await {
            Ok(()) => Ok(Some(e)),
            Err(_) => Err(e),
        };
    }
    if let Some(keep) = savepoint.keep {
        driver.batch(keep).await?;
    }
    Ok(None)
}

struct Plan<'a> {
    engine: Engine,
    script: &'a RestoreScript,
    opts: &'a RestoreOptions,
    savepoint: Option<Savepoint>,
}

#[derive(Default)]
struct Tally {
    done: u32,
    failed: u32,
    errors: Vec<RestoreError>,
}

fn lost(e: &DbError) -> bool {
    matches!(e.kind, DbErrorKind::Network | DbErrorKind::Closed)
}

async fn each_unit<D: Driver>(
    driver: &mut D,
    plan: &Plan<'_>,
    identities: &mut BTreeSet<String>,
    cancel: &AtomicBool,
    progress: &mut (dyn FnMut(RestoreProgress) + Send),
) -> Result<Tally, DbError> {
    let (opts, text) = (plan.opts, plan.script.text.as_str());
    let total = plan.script.units.len() as u32;
    let mut tally = Tally::default();
    let mut reported: Option<Instant> = None;
    for (number, range) in (1..).zip(&plan.script.units) {
        if cancel.load(Ordering::SeqCst) {
            return Err(cancelled(opts.transaction, number));
        }
        let sql = &text[range.clone()];
        let turned_on = match plan.engine {
            Engine::Mssql => identity_inserts(sql),
            _ => Vec::new(),
        };
        identities.extend(turned_on.iter().copied().map(str::to_owned));
        let failed = |e: DbError| statement_failed(e, number, sql);
        let attempted = attempt(driver, sql, plan.savepoint.as_ref()).await;
        match attempted.map_err(failed)? {
            None => tally.done += 1,
            Some(e) if opts.stop_on_error || lost(&e) => return Err(failed(e)),
            Some(e) => {
                // A failed batch can leave IDENTITY_INSERT on, which the next table's batch needs.
                reset_session(driver, &identity_offs(turned_on)).await;
                tally.failed += 1;
                if tally.errors.len() < MAX_ERRORS {
                    tally.errors.push(RestoreError {
                        statement: number,
                        first_line: first_line(sql),
                        message: e.message,
                    });
                }
            }
        }
        if number == total || reported.is_none_or(|at| at.elapsed() >= PROGRESS_EVERY) {
            reported = Some(Instant::now());
            progress(RestoreProgress {
                done: tally.done,
                total,
                errors: tally.failed,
                bytes: range.end as u64,
                size: text.len() as u64,
            });
        }
    }
    Ok(tally)
}

pub(crate) async fn run_script<D: Driver>(
    driver: &mut D,
    engine: Engine,
    script: &RestoreScript,
    opts: &RestoreOptions,
    cancel: &AtomicBool,
    progress: &mut (dyn FnMut(RestoreProgress) + Send),
) -> Result<RestoreSummary, DbError> {
    let started = Instant::now();
    if let Some(number) = script.manages.filter(|_| opts.transaction) {
        return Err(own_transaction(number, script.unit(number)));
    }
    let continuing = opts.transaction && !opts.stop_on_error;
    let tx = if opts.transaction {
        let tx = Tx::new(engine, false, true);
        Some(Guard::Tx(if continuing { tx.lenient(engine) } else { tx }))
    } else {
        no_open_transaction(driver).await?;
        None
    };
    let plan = Plan {
        engine,
        script,
        opts,
        savepoint: savepoint(engine).filter(|_| continuing),
    };
    let resets = session_resets(driver, engine).await?;
    let mut identities = BTreeSet::new();
    let result = guarded!(
        driver,
        tx,
        each_unit(driver, &plan, &mut identities, cancel, progress)
    );
    reset_session(
        driver,
        &identity_offs(identities.iter().map(String::as_str)),
    )
    .await;
    reset_session(driver, &resets).await;
    let tally = result?;
    Ok(RestoreSummary {
        done: tally.done,
        failed: tally.failed,
        errors: tally.errors,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::tests::{database, file, run, table};
    use crate::session::tests::Script;
    use crate::session::MSSQL_BEGIN_LENIENT;
    use crate::Session;
    use tempfile::NamedTempFile;

    const STOP: RestoreOptions = RestoreOptions {
        transaction: true,
        stop_on_error: true,
    };
    const CONTINUE: RestoreOptions = RestoreOptions {
        transaction: true,
        stop_on_error: false,
    };
    const THREE: &str = "-- Voltius SQL dump\n-- Engine: SQLite\n\n\
        INSERT INTO t (id) VALUES (1);\nINSERT INTO t (id)\n  VALUES (-1);\nINSERT INTO t (id) VALUES (2);\n";

    async fn count(session: &mut dyn Session, table: &str) -> Value {
        let sql = format!("SELECT count(*) FROM {table}");
        run(session, &sql).await.remove(0).remove(0)
    }

    async fn restore(
        session: &mut dyn Session,
        text: &str,
        opts: RestoreOptions,
    ) -> Result<RestoreSummary, DbError> {
        let script = RestoreScript::new(session.engine(), text.to_owned())?;
        let cancel = AtomicBool::new(false);
        let mut ignore = |_: RestoreProgress| {};
        session
            .restore_script(&script, &opts, &cancel, &mut ignore)
            .await
    }

    #[test]
    fn preview_counts_statements_and_shows_their_first_code_line() {
        let f = file(THREE.as_bytes());
        let preview = inspect_script(Engine::Sqlite, f.path()).unwrap();
        assert_eq!(preview.statements, 3);
        assert_eq!(
            preview.first,
            [
                "INSERT INTO t (id) VALUES (1)",
                "INSERT INTO t (id)",
                "INSERT INTO t (id) VALUES (2)"
            ]
        );
        assert_eq!(preview.size, THREE.len() as u64);
        assert_eq!(
            (
                preview.dump_engine,
                preview.dump_database,
                preview.encoding.as_str()
            ),
            (Some(Engine::Sqlite), None, "UTF-8")
        );
        let body =
            "\u{FEFF}-- f\nCREATE FUNCTION f() RETURNS int AS $$\nSELECT 1;\n$$ LANGUAGE sql;\n\
                    SELECT f();";
        let preview = inspect_script(Engine::Postgres, file(body.as_bytes()).path()).unwrap();
        assert_eq!(
            preview.first,
            ["CREATE FUNCTION f() RETURNS int AS $$", "SELECT f()"]
        );
        assert_eq!(preview.size, body.len() as u64 - 3);
        assert_eq!(preview.manages_transactions, None);
        let long = format!("SELECT '{}';", "x".repeat(200));
        let preview = inspect_script(Engine::Mysql, file(long.as_bytes()).path()).unwrap();
        assert_eq!(preview.first[0].chars().count(), FIRST_LINE_CHARS + 1);
        assert!(preview.first[0].ends_with("xx…"));
    }

    #[test]
    fn preview_refuses_files_over_200_mb_and_repeated_batches() {
        let f = NamedTempFile::new().unwrap();
        f.as_file().set_len(MAX_SCRIPT_BYTES + 1).unwrap();
        let err = inspect_script(Engine::Sqlite, f.path()).unwrap_err();
        assert_eq!(err.message, "The file is larger than 200 MB");
        let repeated = file(b"SELECT 1\nGO 2\n");
        let err = inspect_script(Engine::Mssql, repeated.path()).unwrap_err();
        assert!(err.message.starts_with("Line 2 repeats a batch"), "{err:?}");
    }

    #[test]
    fn windows_1252_scripts_are_decoded() {
        let f = file(b"INSERT INTO t VALUES ('\xe9t\xe9');");
        let preview = inspect_script(Engine::Sqlite, f.path()).unwrap();
        assert_eq!(preview.first, ["INSERT INTO t VALUES ('été')"]);
        assert_eq!(preview.encoding, "Windows-1252");
    }

    #[test]
    fn preview_reads_the_dump_header_and_flags_drops_and_database_switches() {
        let dump = "-- Voltius SQL dump\n-- Engine: MariaDB\n-- Database: shop\n-- Created: x\n\n\
                    DROP TABLE IF EXISTS `a`;\nUSE `other`;\nDROP VIEW IF EXISTS `v`;\nSELECT 'USE x';\n\
                    -- Database: not the header\n";
        let preview = inspect_script(Engine::Mariadb, file(dump.as_bytes()).path()).unwrap();
        assert_eq!(
            (preview.statements, preview.drops, preview.uses_database),
            (4, 2, Some(2))
        );
        assert_eq!(
            (preview.dump_engine, preview.dump_database.as_deref()),
            (Some(Engine::Mariadb), Some("shop"))
        );
        let plain = inspect_script(Engine::Mysql, file(b"-- Engine: MySQL\nSELECT 1;").path());
        let plain = plain.unwrap();
        assert_eq!(
            (plain.dump_engine, plain.drops, plain.uses_database),
            (None, 0, None)
        );
    }

    #[test]
    fn copy_from_stdin_is_refused_with_a_hint() {
        let pg_dump =
            "SET client_encoding = 'UTF8';\nCOPY public.t (id, note) FROM stdin;\n1\tit's\n\\.\n";
        let err = inspect_script(Engine::Postgres, file(pg_dump.as_bytes()).path()).unwrap_err();
        assert_eq!(
            err.message,
            "Statement 2 loads COPY data from stdin (COPY public.t (id, note) FROM stdin), \
             which restore cannot run; use a dump made with --inserts"
        );
    }

    #[tokio::test]
    async fn stop_in_a_transaction_keeps_nothing_and_names_the_statement() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = table(&dir, &[]).await;
        let err = restore(session.as_mut(), THREE, STOP).await.unwrap_err();
        let named = "Statement 2 failed (INSERT INTO t (id)): CHECK constraint failed";
        assert!(err.message.starts_with(named), "{}", err.message);
        assert_eq!(count(session.as_mut(), "t").await, Value::Int(0));
    }

    #[tokio::test]
    async fn continue_runs_the_rest_and_lists_the_failure() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = table(&dir, &[]).await;
        for transaction in [true, false] {
            run(session.as_mut(), "DELETE FROM t").await;
            let opts = RestoreOptions {
                transaction,
                ..CONTINUE
            };
            let summary = restore(session.as_mut(), THREE, opts).await.unwrap();
            assert_eq!((summary.done, summary.failed), (2, 1));
            let error = &summary.errors[0];
            assert_eq!(
                (error.statement, error.first_line.as_str()),
                (2, "INSERT INTO t (id)")
            );
            assert!(
                error.message.starts_with("CHECK constraint failed"),
                "{error:?}"
            );
            assert_eq!(count(session.as_mut(), "t").await, Value::Int(2));
        }
    }

    #[tokio::test]
    async fn cancel_before_the_next_statement_rolls_back() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = table(&dir, &[]).await;
        let cancel = AtomicBool::new(false);
        let mut seen = Vec::new();
        let mut stop = |p: RestoreProgress| {
            seen.push(p);
            cancel.store(true, Ordering::SeqCst);
        };
        let script = RestoreScript::new(Engine::Sqlite, THREE.to_owned()).unwrap();
        let restored = session
            .restore_script(&script, &STOP, &cancel, &mut stop)
            .await;
        let err = restored.unwrap_err();
        assert_eq!(err.kind, DbErrorKind::Cancelled);
        assert_eq!(
            err.message,
            "Restore cancelled; the transaction was rolled back"
        );
        assert_eq!(count(session.as_mut(), "t").await, Value::Int(0));
        let after_first = THREE.find("(1);").unwrap() as u64 + 3;
        assert_eq!(
            (seen[0].done, seen[0].total, seen[0].bytes),
            (1, 3, after_first)
        );
    }

    #[tokio::test]
    async fn cancel_outside_a_transaction_names_the_next_statement() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = table(&dir, &[]).await;
        let script = RestoreScript::new(Engine::Sqlite, THREE.to_owned()).unwrap();
        let cancel = AtomicBool::new(false);
        let mut stop = |_: RestoreProgress| cancel.store(true, Ordering::SeqCst);
        let opts = RestoreOptions {
            transaction: false,
            ..STOP
        };
        let err = session
            .restore_script(&script, &opts, &cancel, &mut stop)
            .await
            .unwrap_err();
        assert_eq!((err.kind, err.statement), (DbErrorKind::Cancelled, Some(2)));
        assert_eq!(
            err.message,
            "Restore cancelled before statement 2; the ones before it were kept"
        );
        assert_eq!(count(session.as_mut(), "t").await, Value::Int(1));
    }

    #[tokio::test]
    async fn read_only_session_refuses() {
        let dir = tempfile::tempdir().unwrap();
        table(&dir, &[]).await.close().await;
        let mut session = database(&dir, true).await;
        let err = restore(session.as_mut(), THREE, STOP).await.unwrap_err();
        assert_eq!(err.kind, DbErrorKind::ReadOnly);
    }

    // The dump's foreign_keys pragmas are no-ops inside BEGIN; defer_foreign_keys holds checks until COMMIT.
    #[tokio::test]
    async fn sqlite_dump_restores_self_references_out_of_order_in_a_transaction() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = database(&dir, false).await;
        run(session.as_mut(), "PRAGMA foreign_keys=ON").await;
        let script = |rows: &str| {
            format!(
                "-- Voltius SQL dump\nPRAGMA foreign_keys=OFF;\n\nPRAGMA defer_foreign_keys=ON;\n\n\
                 {rows}\nPRAGMA foreign_keys=ON;\n\n"
            )
        };
        let create = "CREATE TABLE node (id INTEGER PRIMARY KEY, up INTEGER REFERENCES node (id));\n\
                      INSERT INTO node (id, up) VALUES (1, 2);\nINSERT INTO node (id, up) VALUES (2, NULL);";
        let summary = restore(session.as_mut(), &script(create), STOP)
            .await
            .unwrap();
        assert_eq!(summary.done, 6);
        assert_eq!(count(session.as_mut(), "node").await, Value::Int(2));

        let dangling = script("INSERT INTO node (id, up) VALUES (3, 99);");
        let err = restore(session.as_mut(), &dangling, STOP)
            .await
            .unwrap_err();
        assert!(
            err.message.contains("FOREIGN KEY constraint failed"),
            "{err:?}"
        );
        let fine = script("INSERT INTO node (id, up) VALUES (3, 1);");
        restore(session.as_mut(), &fine, STOP).await.unwrap();
        assert_eq!(count(session.as_mut(), "node").await, Value::Int(3));
        let enforced = run(session.as_mut(), "PRAGMA foreign_keys").await;
        assert_eq!(enforced, [[Value::Int(1)]]);
    }

    #[tokio::test]
    async fn a_failed_run_puts_the_sessions_foreign_key_setting_back() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = table(&dir, &[]).await;
        run(session.as_mut(), "PRAGMA foreign_keys=ON").await;
        let script =
            "PRAGMA foreign_keys=OFF;\nINSERT INTO t (id) VALUES (-1);\nPRAGMA foreign_keys=ON;";
        let opts = RestoreOptions {
            transaction: false,
            ..STOP
        };
        let err = restore(session.as_mut(), script, opts).await.unwrap_err();
        assert!(err.message.starts_with("Statement 2 failed"), "{err:?}");
        let enforced = run(session.as_mut(), "PRAGMA foreign_keys").await;
        assert_eq!(enforced, [[Value::Int(1)]]);
    }

    const SQLITE_DUMP: &str = "PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\n\
        CREATE TABLE u (id INTEGER PRIMARY KEY);\nINSERT INTO u VALUES(1);\nCOMMIT;\n";

    #[tokio::test]
    async fn scripts_with_their_own_transactions_run_only_outside_one() {
        let preview = inspect_script(Engine::Sqlite, file(SQLITE_DUMP.as_bytes()).path()).unwrap();
        assert_eq!(preview.manages_transactions, Some(2));
        let dir = tempfile::tempdir().unwrap();
        let mut session = database(&dir, false).await;
        let err = restore(session.as_mut(), SQLITE_DUMP, STOP)
            .await
            .unwrap_err();
        assert_eq!(
            err.message,
            "Statement 2 manages transactions itself (BEGIN TRANSACTION), \
             so the script cannot run in one transaction"
        );
        let outside = RestoreOptions {
            transaction: false,
            ..STOP
        };
        let summary = restore(session.as_mut(), SQLITE_DUMP, outside)
            .await
            .unwrap();
        assert_eq!(summary.done, 5);
        assert_eq!(count(session.as_mut(), "u").await, Value::Int(1));
    }

    async fn scripted_on(
        mut driver: Script,
        engine: Engine,
        text: &str,
        opts: RestoreOptions,
    ) -> (Script, Result<RestoreSummary, DbError>) {
        driver.fails = Some(DbErrorKind::Other);
        let script = RestoreScript::new(engine, text.to_owned()).unwrap();
        let cancel = AtomicBool::new(false);
        let mut ignore = |_: RestoreProgress| {};
        let result = run_script(&mut driver, engine, &script, &opts, &cancel, &mut ignore).await;
        (driver, result)
    }

    async fn scripted(
        engine: Engine,
        text: &str,
        opts: RestoreOptions,
    ) -> (Script, Result<RestoreSummary, DbError>) {
        scripted_on(Script::default(), engine, text, opts).await
    }

    const OUTSIDE: RestoreOptions = RestoreOptions {
        transaction: false,
        stop_on_error: true,
    };

    #[tokio::test]
    async fn outside_a_transaction_an_open_one_is_still_refused() {
        let open = Script {
            open: true,
            ..Script::default()
        };
        let (driver, result) = scripted_on(open, Engine::Postgres, "a; b", OUTSIDE).await;
        assert_eq!(
            result.unwrap_err().message,
            "The session has an open transaction; commit or roll it back first"
        );
        assert_eq!(driver.log, ["probe"]);
    }

    #[tokio::test]
    async fn the_database_and_search_path_a_script_switches_are_put_back() {
        let answers = vec![
            ("SELECT DATABASE()", "app"),
            ("SELECT @@FOREIGN_KEY_CHECKS", "1"),
        ];
        let mysql = Script {
            answers,
            ..Script::default()
        };
        let (driver, result) = scripted_on(mysql, Engine::Mysql, "USE `other`; q", OUTSIDE).await;
        assert!(result.is_err());
        let expected = [
            "probe",
            "SELECT @@FOREIGN_KEY_CHECKS",
            "SELECT DATABASE()",
            "USE `other`",
            "q",
            "SET FOREIGN_KEY_CHECKS=1",
            "USE `app`",
        ];
        assert_eq!(driver.log, expected);

        let mssql = Script {
            answers: vec![("SELECT DB_NAME()", "app")],
            ..Script::default()
        };
        let (driver, _) = scripted_on(mssql, Engine::Mssql, "USE [other]\nGO\nb", OUTSIDE).await;
        assert_eq!(driver.log.last().unwrap(), "USE [app]");

        let path = "\"$user\", public";
        let postgres = Script {
            answers: vec![("SHOW search_path", path)],
            ..Script::default()
        };
        let emptied = "SELECT pg_catalog.set_config('search_path', '', false); b";
        let (driver, result) = scripted_on(postgres, Engine::Postgres, emptied, STOP).await;
        assert_eq!(result.unwrap().done, 2);
        assert_eq!(
            driver.log.last().unwrap(),
            "SELECT pg_catalog.set_config('search_path', '\"$user\", public', false)"
        );
    }

    #[tokio::test]
    async fn postgres_continues_past_a_failure_through_savepoints() {
        let (driver, result) = scripted(Engine::Postgres, "a; q; b", CONTINUE).await;
        assert_eq!(result.unwrap().done, 2);
        let (set, keep, undo) = (
            "SAVEPOINT voltius_restore",
            "RELEASE SAVEPOINT voltius_restore",
            "ROLLBACK TO SAVEPOINT voltius_restore",
        );
        let expected = [
            "SHOW search_path",
            "probe",
            "BEGIN",
            set,
            "a",
            keep,
            set,
            "q",
            undo,
            set,
            "b",
            keep,
            "COMMIT",
        ];
        assert_eq!(driver.log, expected);

        let (driver, result) = scripted(Engine::Postgres, "a; q; b", STOP).await;
        assert_eq!(result.unwrap_err().message, "Statement 2 failed (q): boom");
        let stopped = ["SHOW search_path", "probe", "BEGIN", "a", "q", "ROLLBACK"];
        assert_eq!(driver.log, stopped);
    }

    #[tokio::test]
    async fn sql_server_continues_without_xact_abort_through_savepoints() {
        let (driver, result) = scripted(Engine::Mssql, "a\nGO\nq\nGO\nb", CONTINUE).await;
        assert_eq!(result.unwrap().failed, 1);
        let (set, undo) = (
            "SAVE TRANSACTION voltius_restore",
            "ROLLBACK TRANSACTION voltius_restore",
        );
        let expected = [
            "SELECT DB_NAME()",
            "probe",
            MSSQL_BEGIN_LENIENT,
            set,
            "a",
            set,
            "q",
            undo,
            set,
            "b",
            "COMMIT TRANSACTION",
        ];
        assert_eq!(driver.log, expected);

        let (driver, _) = scripted(Engine::Mssql, "a\nGO\nq", STOP).await;
        assert!(
            driver.log[2].contains("SET XACT_ABORT ON"),
            "{:?}",
            driver.log
        );
    }

    #[tokio::test]
    async fn sql_server_turns_identity_insert_off_after_a_failed_batch_and_at_the_end() {
        let on = "SET IDENTITY_INSERT [t] ON;\nINSERT INTO [t] VALUES (1);\nq";
        let script = format!("{on}\nGO\nb\nGO\nSET IDENTITY_INSERT [u] ON\nGO\nq");
        let outside = RestoreOptions {
            transaction: false,
            stop_on_error: false,
        };
        let (driver, result) = scripted(Engine::Mssql, &script, outside).await;
        assert_eq!(result.unwrap().done, 2);
        let (t, u) = ("SET IDENTITY_INSERT [t] OFF", "SET IDENTITY_INSERT [u] OFF");
        let expected = [
            "probe",
            "SELECT DB_NAME()",
            on,
            t,
            "b",
            "SET IDENTITY_INSERT [u] ON",
            "q",
            t,
            u,
        ];
        assert_eq!(driver.log, expected);
    }

    #[tokio::test]
    async fn mysql_puts_foreign_key_checks_back_after_a_failure() {
        let (driver, result) = scripted(Engine::Mysql, "SET FOREIGN_KEY_CHECKS=0; q", STOP).await;
        assert!(result.is_err());
        let read = "SELECT @@FOREIGN_KEY_CHECKS";
        let unchecked = "SET FOREIGN_KEY_CHECKS=0";
        let expected = [
            read,
            "SELECT DATABASE()",
            "probe",
            "START TRANSACTION",
            unchecked,
            "q",
            "ROLLBACK",
            unchecked,
        ];
        assert_eq!(driver.log, expected);
    }
}
