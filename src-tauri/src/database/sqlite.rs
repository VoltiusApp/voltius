use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::config::DbConfig;
use rusqlite::fallible_iterator::FallibleIterator;
use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use rusqlite::limits::Limit;
use rusqlite::types::{Value, ValueRef};
use rusqlite::{params_from_iter, Batch, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Duration;

/// Largest single value SQLite may produce, and the per-row export budget.
pub(super) const MAX_VALUE_BYTES: usize = 4 * 1024 * 1024;
const MAX_SQL: usize = 1024 * 1024;

/// Rows and serialized bytes one request may return to the UI.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Limits {
    pub rows: usize,
    pub bytes: usize,
}

impl Limits {
    const DEFAULT_ROWS: u32 = 500;
    const MAX_ROWS: u32 = 10_000;
    /// Replies stay well below the 16 MiB line the JDBC reader accepts.
    const MAX_BYTES: usize = 12 * 1024 * 1024;

    /// `max_rows` defaults to 500 and is clamped to 1..=10,000. The byte budget grows
    /// with the row limit from 4 MiB (500 rows) up to 12 MiB.
    pub fn new(max_rows: Option<u32>) -> Self {
        let rows = max_rows
            .unwrap_or(Self::DEFAULT_ROWS)
            .clamp(1, Self::MAX_ROWS) as usize;
        let scaled = MAX_VALUE_BYTES * rows / Self::DEFAULT_ROWS as usize;
        Self {
            rows,
            bytes: scaled.clamp(MAX_VALUE_BYTES, Self::MAX_BYTES),
        }
    }
}

impl Default for Limits {
    fn default() -> Self {
        Self::new(None)
    }
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "type", content = "value", rename_all = "lowercase")]
pub enum Cell {
    Null,
    Integer(String),
    Real(String),
    Text(String),
    Blob(String),
}

impl Cell {
    fn parameter(&self) -> Result<Value, String> {
        Ok(match self {
            Self::Null => Value::Null,
            Self::Integer(s) => Value::Integer(s.parse().map_err(|_| "Invalid integer")?),
            Self::Real(s) => Value::Real(s.parse().map_err(|_| "Invalid real number")?),
            Self::Text(s) => Value::Text(s.clone()),
            Self::Blob(s) => Value::Blob(STANDARD.decode(s).map_err(|_| "Invalid binary value")?),
        })
    }

    pub(super) fn read(value: ValueRef<'_>, budget: &mut usize) -> Result<Self, String> {
        let size = match value {
            ValueRef::Blob(bytes) => bytes.len().div_ceil(3) * 4,
            ValueRef::Text(bytes) => bytes.len(),
            _ => 32,
        };
        *budget = budget
            .checked_sub(size + 32)
            .ok_or("Result exceeds the size limit. Select fewer rows or smaller columns.")?;
        Ok(match value {
            ValueRef::Null => Self::Null,
            ValueRef::Integer(n) => Self::Integer(n.to_string()),
            ValueRef::Real(n) => Self::Real(n.to_string()),
            ValueRef::Text(bytes) => Self::Text(
                std::str::from_utf8(bytes)
                    .map_err(|_| "Invalid UTF-8 in text column. Select it as a BLOB.")?
                    .to_owned(),
            ),
            ValueRef::Blob(bytes) => Self::Blob(STANDARD.encode(bytes)),
        })
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ResultSet {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Cell>>,
    pub affected: Option<u64>,
    pub truncated: bool,
}

fn db_error(e: rusqlite::Error) -> String {
    e.to_string()
}

pub fn open(path: &Path, writable: bool) -> Result<Connection, String> {
    let mode = if writable {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    // Omit URI, CREATE and shared-cache flags. Only the file picked by the user is opened.
    let mut db = Connection::open_with_flags(path, mode | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(db_error)?;
    configure(&mut db)?;
    Ok(db)
}

fn configure(db: &mut Connection) -> Result<(), String> {
    db.busy_timeout(Duration::from_secs(3)).map_err(db_error)?;
    db.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)
        .map_err(db_error)?;
    db.set_db_config(DbConfig::SQLITE_DBCONFIG_TRUSTED_SCHEMA, false)
        .map_err(db_error)?;
    db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY")
        .map_err(db_error)?;
    db.set_limit(Limit::SQLITE_LIMIT_ATTACHED, 0)
        .map_err(db_error)?;
    db.set_limit(Limit::SQLITE_LIMIT_LENGTH, MAX_VALUE_BYTES as i32)
        .map_err(db_error)?;
    db.set_limit(Limit::SQLITE_LIMIT_SQL_LENGTH, MAX_SQL as i32)
        .map_err(db_error)?;
    db.authorizer(Some(|ctx: AuthContext<'_>| match ctx.action {
        AuthAction::Attach { .. } | AuthAction::Detach { .. } => Authorization::Deny,
        AuthAction::Pragma { pragma_name, .. }
            if [
                "trusted_schema",
                "writable_schema",
                "temp_store_directory",
                "data_store_directory",
                "journal_mode",
                "locking_mode",
                "temp_store",
                "hard_heap_limit",
                "soft_heap_limit",
            ]
            .iter()
            .any(|name| pragma_name.eq_ignore_ascii_case(name)) =>
        {
            Authorization::Deny
        }
        AuthAction::Function { function_name }
            if function_name.eq_ignore_ascii_case("load_extension") =>
        {
            Authorization::Deny
        }
        _ => Authorization::Allow,
    }))
    .map_err(db_error)?;
    db.query_row("SELECT count(*) FROM main.sqlite_schema", [], |_| Ok(()))
        .map_err(db_error)?;
    Ok(())
}

/// SQLite library version as shown in the status bar.
pub fn version(db: &Connection) -> Result<String, String> {
    db.query_row("SELECT sqlite_version()", [], |row| row.get::<_, String>(0))
        .map(|v| format!("SQLite {v}"))
        .map_err(db_error)
}

#[cfg(test)]
pub(super) fn open_memory() -> Connection {
    let mut db = Connection::open_in_memory().unwrap();
    configure(&mut db).unwrap();
    db
}

pub fn run(
    db: &Connection,
    sql: &str,
    params: &[Cell],
    limits: Limits,
) -> Result<ResultSet, String> {
    if sql.len() > MAX_SQL || sql.contains('\0') {
        return Err("Invalid or oversized SQL".into());
    }
    let mut batch = Batch::new(db, sql);
    let stmt = batch
        .next()
        .map_err(db_error)?
        .ok_or("Enter a SQL statement")?;
    if batch.next().map_err(db_error)?.is_some() {
        return Err("Select one SQL statement to run".into());
    }
    run_prepared(db, stmt, params, limits)
}

pub fn script(db: &Connection, sql: &str) -> Result<usize, String> {
    if sql.len() > MAX_SQL || sql.contains('\0') {
        return Err("Invalid or oversized SQL script".into());
    }
    let mut completed = 0;
    let mut batch = Batch::new(db, sql);
    let diagnostic =
        |n: usize, e: String| format!("Statement {} failed after {} completed: {}", n + 1, n, e);
    while let Some(stmt) = batch
        .next()
        .map_err(|e| diagnostic(completed, db_error(e)))?
    {
        run_prepared(db, stmt, &[], Limits::default()).map_err(|e| diagnostic(completed, e))?;
        completed += 1;
    }
    Ok(completed)
}

fn run_prepared(
    db: &Connection,
    mut stmt: rusqlite::Statement<'_>,
    params: &[Cell],
    limits: Limits,
) -> Result<ResultSet, String> {
    let values = params
        .iter()
        .map(Cell::parameter)
        .collect::<Result<Vec<_>, _>>()?;
    let columns: Vec<String> = stmt.column_names().into_iter().map(str::to_owned).collect();
    let readonly = stmt.readonly();
    let before = db.total_changes();
    let mut rows = Vec::new();
    let mut budget = limits.bytes;
    let mut truncated = false;
    let returning = !readonly && !columns.is_empty();
    if returning {
        db.execute_batch("SAVEPOINT voltius_returning")
            .map_err(db_error)?;
    }
    let read = (|| -> Result<(), String> {
        let mut cursor = stmt.query(params_from_iter(values)).map_err(db_error)?;
        while let Some(row) = cursor.next().map_err(db_error)? {
            if rows.len() == limits.rows {
                truncated = true;
                break;
            }
            let cells = (0..columns.len())
                .map(|i| Cell::read(row.get_ref(i).map_err(db_error)?, &mut budget))
                .collect::<Result<Vec<_>, _>>()?;
            rows.push(cells);
        }
        Ok(())
    })();
    if returning {
        if read.is_err() {
            db.execute_batch("ROLLBACK TO voltius_returning")
                .map_err(db_error)?;
        }
        db.execute_batch("RELEASE voltius_returning")
            .map_err(db_error)?;
    }
    read?;
    let affected = (!readonly).then(|| {
        if db.total_changes() == before {
            0
        } else {
            db.changes()
        }
    });
    Ok(ResultSet {
        columns,
        rows,
        affected,
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn memory() -> Connection {
        open_memory()
    }
    fn run(db: &Connection, sql: &str, params: &[Cell]) -> Result<ResultSet, String> {
        super::run(db, sql, params, Limits::default())
    }
    #[test]
    fn preserves_64_bit_integers_null_text_and_binary() {
        let db = memory();
        let out = run(
            &db,
            "SELECT 9223372036854775807, NULL, ?, x'00FF'",
            &[Cell::Text("x'y".into())],
        )
        .unwrap();
        assert_eq!(
            out.rows[0],
            vec![
                Cell::Integer(i64::MAX.to_string()),
                Cell::Null,
                Cell::Text("x'y".into()),
                Cell::Blob("AP8=".into())
            ]
        );
    }
    #[test]
    fn blocks_other_files_and_schema_trust_overrides() {
        let db = memory();
        for sql in [
            "ATTACH ':memory:' AS other",
            "PRAGMA trusted_schema=ON",
            "PRAGMA writable_schema=ON",
        ] {
            assert!(run(&db, sql, &[]).is_err());
        }
    }
    #[test]
    fn rejects_a_script_before_its_first_write() {
        let db = memory();
        db.execute_batch("CREATE TABLE t(v)").unwrap();
        assert!(run(&db, "INSERT INTO t VALUES(1); SELECT 2", &[]).is_err());
        assert_eq!(
            run(&db, "SELECT count(*) FROM t", &[]).unwrap().rows[0][0],
            Cell::Integer("0".into())
        );
    }
    #[test]
    fn scripts_allow_dependent_ddl_and_trigger_bodies() {
        let db = memory();
        let sql = "CREATE TABLE v(n INTEGER); CREATE TRIGGER adjust AFTER INSERT ON v BEGIN UPDATE v SET n=42; END; INSERT INTO v VALUES(1);";
        assert_eq!(script(&db, sql).unwrap(), 3);
        assert_eq!(
            run(&db, "SELECT n FROM v", &[]).unwrap().rows[0][0],
            Cell::Integer("42".into())
        );
        assert!(script(&db, "BEGIN; SELECT missing FROM v; COMMIT;")
            .unwrap_err()
            .contains("after 1 completed"));
        assert!(!db.is_autocommit());
        db.execute_batch("ROLLBACK").unwrap();
    }
    #[test]
    fn returning_errors_roll_back_inside_an_outer_transaction() {
        let db = memory();
        db.execute_batch("CREATE TABLE t(v); BEGIN; INSERT INTO t VALUES('keep')")
            .unwrap();
        assert!(run(
            &db,
            "INSERT INTO t VALUES('undo') RETURNING CAST(x'ff' AS TEXT)",
            &[]
        )
        .is_err());
        db.execute_batch("COMMIT").unwrap();
        assert_eq!(
            run(&db, "SELECT v FROM t", &[]).unwrap().rows,
            vec![vec![Cell::Text("keep".into())]]
        );
    }
    #[test]
    fn count_excludes_effects_of_triggers_and_limit_is_explicit() {
        let db = memory();
        db.execute_batch("CREATE TABLE t(v); CREATE TABLE audit(v); CREATE TRIGGER tr AFTER INSERT ON t BEGIN INSERT INTO audit VALUES(NEW.v); END").unwrap();
        assert_eq!(
            run(&db, "INSERT INTO t VALUES(1)", &[]).unwrap().affected,
            Some(1)
        );
        let out=run(&db,"WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i<600) SELECT i FROM n",&[]).unwrap();
        assert!(out.truncated);
        assert_eq!(out.rows.len(), 500);
    }
    #[test]
    fn row_limit_is_per_request_and_scales_the_byte_budget() {
        let db = memory();
        let sql = "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<600) SELECT i FROM n";
        let all = super::run(&db, sql, &[], Limits::new(Some(1000))).unwrap();
        assert_eq!((all.rows.len(), all.truncated), (600, false));
        let few = super::run(&db, sql, &[], Limits::new(Some(10))).unwrap();
        assert_eq!((few.rows.len(), few.truncated), (10, true));
        assert_eq!(Limits::new(Some(0)).rows, 1);
        assert_eq!(Limits::new(Some(50_000)).rows, 10_000);
        assert_eq!(
            Limits::default(),
            Limits {
                rows: 500,
                bytes: 4 << 20
            }
        );
        assert_eq!(Limits::new(Some(1000)).bytes, 8 << 20);
        assert_eq!(Limits::new(Some(10_000)).bytes, 12 << 20);
        let wide = "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<5) SELECT zeroblob(1000000) FROM n";
        assert!(super::run(&db, wide, &[], Limits::new(Some(1))).is_ok());
        assert!(super::run(&db, wide, &[], Limits::default())
            .unwrap_err()
            .contains("size limit"));
    }
    #[test]
    fn reports_the_library_version() {
        assert!(version(&memory()).unwrap().starts_with("SQLite 3."));
    }
    #[test]
    fn read_only_flag_prevents_writes_at_the_driver() {
        let path =
            std::env::temp_dir().join(format!("voltius-db-test-{}.sqlite", uuid::Uuid::new_v4()));
        Connection::open(&path)
            .unwrap()
            .execute_batch("CREATE TABLE t(v)")
            .unwrap();
        {
            let db = open(&path, false).unwrap();
            assert!(run(&db, "INSERT INTO t VALUES(1)", &[]).is_err());
        }
        std::fs::remove_file(path).unwrap();
    }
}
