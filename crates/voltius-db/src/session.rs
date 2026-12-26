use crate::browse::{self, RowFilter, RowsChunk, RowsRequest};
use crate::copy::{self, CopyProgress, CopyRows, CopySummary};
use crate::describe::{describe_schema, describe_table, TableDetails};
use crate::design::{self, DesignOutcome, DesignRun};
use crate::edit::{self, Built, ColumnTypes, EditTarget, Render, RowChange, RowValues};
use crate::import::{self, CsvRows, ImportProgress, ImportRequest, ImportSummary};
use crate::monitor::{self, EndMode, EndOutcome, EndTarget, ServerActivity};
use crate::objects;
use crate::principals::{self, Grant, PrincipalChange, PrincipalId, PrincipalKind, UsersOverview};
use crate::restore::{self, RestoreOptions, RestoreProgress, RestoreScript, RestoreSummary};
use crate::sql::{
    controls_transaction, edit_source, explain_sql, is_read_only_statement, EditSource,
};
use crate::value::{opt_text, TEXT_PREVIEW_BYTES};
use crate::{
    Collected, Column, ColumnNode, ConnectOptions, DatabaseList, DbError, DbErrorKind, Engine,
    ExecOptions, ExecSummary, ObjectRef, Origin, ResultSink, SchemaNode, SchemaTree, TableKind,
    TableNode, TableRef, TxState, Value,
};
use futures_util::future::BoxFuture;
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

#[async_trait::async_trait]
pub trait Session: Send {
    fn engine(&self) -> Engine;
    async fn execute(
        &mut self,
        sql: &str,
        opts: &ExecOptions,
        sink: &mut dyn ResultSink,
    ) -> Result<ExecSummary, DbError>;
    async fn schema(&mut self) -> Result<SchemaTree, DbError>;
    async fn object_names(&mut self) -> Result<SchemaTree, DbError>;
    /// Databases this login can open, system ones excluded; always includes the current one.
    async fn databases(&mut self) -> Result<DatabaseList, DbError>;
    /// Runs every change in one transaction or savepoint; a change that hits no row undoes them all.
    async fn apply_changes(
        &mut self,
        target: &EditTarget,
        changes: &[RowChange],
        manual: bool,
    ) -> Result<usize, DbError>;
    async fn preview_changes(
        &mut self,
        target: &EditTarget,
        changes: &[RowChange],
    ) -> Result<Vec<String>, DbError>;
    /// The one table a plain `SELECT` reads; an unqualified name gets the schema it resolves to here.
    async fn edit_source(&mut self, sql: &str) -> Result<Option<EditSource>, DbError>;
    async fn describe_table(&mut self, table: &TableRef) -> Result<TableDetails, DbError>;
    async fn object_definition(&mut self, object: &ObjectRef) -> Result<String, DbError>;
    /// Describes `tables` of `schema`, which must exist; PostgreSQL names come back qualified.
    async fn describe_schema(
        &mut self,
        schema: &str,
        tables: &[TableRef],
        cancel: &AtomicBool,
        progress: &mut (dyn FnMut(usize) + Send),
    ) -> Result<Vec<TableDetails>, DbError>;
    async fn table_rows(&mut self, req: &RowsRequest) -> Result<RowsChunk, DbError>;
    /// `exact` false: the catalog's estimate; `None` when there is none or a filter is set.
    async fn table_count(
        &mut self,
        table: &TableRef,
        filter: &RowFilter,
        exact: bool,
    ) -> Result<Option<u64>, DbError>;
    /// The first chunk's SELECT with its values written inline.
    async fn table_query_text(&mut self, req: &RowsRequest) -> Result<String, DbError>;
    /// Whole values of `column` for each key, `None` where no row matches any more.
    async fn table_values(
        &mut self,
        target: &EditTarget,
        column: &str,
        keys: &[RowValues],
    ) -> Result<Vec<Option<Value>>, DbError>;
    /// The user's transaction as of the last call; no I/O.
    fn transaction(&self) -> TxState;
    async fn end_transaction(&mut self, commit: bool) -> Result<TxState, DbError>;
    /// Inserts every row in one transaction; an error or `cancel` rolls them all back.
    async fn import_rows(
        &mut self,
        req: &ImportRequest,
        rows: &mut CsvRows,
        cancel: &AtomicBool,
        progress: &mut (dyn FnMut(ImportProgress) + Send),
    ) -> Result<ImportSummary, DbError>;
    /// Writes a copy's spooled rows in one transaction, creating its table first when planned.
    async fn copy_rows(
        &mut self,
        rows: &mut CopyRows,
        cancel: &AtomicBool,
        progress: &mut (dyn FnMut(CopyProgress) + Send),
    ) -> Result<CopySummary, DbError>;
    /// Runs a script statement by statement (SQL Server: batch by batch between `GO` lines).
    async fn restore_script(
        &mut self,
        script: &RestoreScript,
        opts: &RestoreOptions,
        cancel: &AtomicBool,
        progress: &mut (dyn FnMut(RestoreProgress) + Send),
    ) -> Result<RestoreSummary, DbError>;
    async fn server_activity(&mut self) -> Result<ServerActivity, DbError>;
    /// Acts only while `target` still matches the session its snapshot listed.
    async fn end_session(
        &mut self,
        target: &EndTarget,
        mode: EndMode,
    ) -> Result<EndOutcome, DbError>;
    async fn principals(&mut self) -> Result<UsersOverview, DbError>;
    /// `kind` `Login`: a SQL Server login with no user in this database.
    async fn principal_grants(
        &mut self,
        id: &PrincipalId,
        kind: PrincipalKind,
    ) -> Result<Vec<Grant>, DbError>;
    /// What `change_principal` runs, with any password masked.
    async fn principal_statements(
        &mut self,
        change: &PrincipalChange,
    ) -> Result<Vec<String>, DbError>;
    async fn change_principal(&mut self, change: &PrincipalChange) -> Result<(), DbError>;
    /// The server's id for this connection, read once at connect.
    fn backend_id(&self) -> Option<i64>;
    async fn run_design(
        &mut self,
        run: &DesignRun,
        cancel: &AtomicBool,
    ) -> Result<DesignOutcome, DbError>;
    fn canceller(&self) -> Canceller;
    async fn close(self: Box<Self>);
}

type CancelFn = dyn Fn() -> BoxFuture<'static, ()> + Send + Sync;

#[derive(Clone)]
pub struct Canceller {
    cancel: Arc<CancelFn>,
    closes: bool,
}

impl Canceller {
    pub async fn cancel(&self) {
        (self.cancel)().await
    }

    pub fn closes(&self) -> bool {
        self.closes
    }

    fn new<F, Fut>(closes: bool, cancel: F) -> Self
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = ()> + Send + 'static,
    {
        Self {
            cancel: Arc::new(move || Box::pin(cancel())),
            closes,
        }
    }

    pub(crate) fn closing(gate: Gate) -> Self {
        Self::new(true, move || {
            gate.close();
            std::future::ready(())
        })
    }

    pub(crate) fn requesting<F, Fut>(gate: Gate, cancel: F) -> Self
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = ()> + Send + 'static,
    {
        Self::new(false, move || {
            gate.request();
            cancel()
        })
    }

    pub(crate) fn out_of_band<F, Fut>(gate: Gate, direct: bool, wait: Duration, cancel: F) -> Self
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future + Send + 'static,
    {
        if !direct {
            return Self::closing(gate);
        }
        Self::requesting(gate, move || {
            let sent = cancel();
            async move {
                let _ = tokio::time::timeout(wait, sent).await;
            }
        })
    }
}

#[derive(Clone, Default)]
pub(crate) struct Gate {
    requested: Arc<AtomicBool>,
    closed: CancellationToken,
}

impl Gate {
    pub(crate) fn request(&self) {
        self.requested.store(true, Ordering::SeqCst);
    }

    pub(crate) fn close(&self) {
        self.request();
        self.closed.cancel();
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.closed.is_cancelled()
    }

    pub(crate) fn spawn_until(&self, work: impl Future + Send + 'static) {
        let closed = self.closed.clone();
        tokio::spawn(async move {
            tokio::select! {
                _ = work => {}
                () = closed.cancelled() => {}
            }
        });
    }

    async fn run<T>(&self, work: impl Future<Output = Result<T, DbError>>) -> Result<T, DbError> {
        if self.is_closed() {
            return Err(session_closed());
        }
        self.requested.store(false, Ordering::SeqCst);
        let result = tokio::select! {
            result = work => result,
            () = self.closed.cancelled() => Err(session_closed()),
        };
        // A cancelled MySQL SLEEP() returns normally, so the request decides, not the result.
        if self.requested.swap(false, Ordering::SeqCst) {
            return Err(if self.is_closed() {
                session_closed()
            } else {
                DbError::cancelled()
            });
        }
        result
    }
}

fn session_closed() -> DbError {
    DbError::new(DbErrorKind::Closed, "session closed")
}

fn read_only_session() -> DbError {
    DbError::new(DbErrorKind::ReadOnly, "read-only session")
}

const EVERY_ROW: ExecOptions = ExecOptions::rows(usize::MAX, 4096);

pub(crate) const MSSQL_ROLLBACK: &str = "IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION";

fn failed_commit() -> DbError {
    let message = "The transaction had failed, so it was rolled back: nothing was committed";
    DbError::new(DbErrorKind::Other, message)
}

// The server plans each statement and runs none until it is switched off again.
const SHOWPLAN: Tx = Tx {
    begin: "SET SHOWPLAN_TEXT ON",
    commit: "SET SHOWPLAN_TEXT OFF",
    rollback: "SET SHOWPLAN_TEXT OFF",
    restore: None,
    refuse_open: false,
};

// EXPLAIN UPDATE opens its table for writing, which a read-only transaction refuses.
const MYSQL_EXPLAIN_WRITE: Tx = Tx {
    begin: "START TRANSACTION",
    commit: "ROLLBACK",
    rollback: "ROLLBACK",
    restore: None,
    refuse_open: true,
};

fn open_transaction() -> DbError {
    let message = "The session has an open transaction; commit or roll it back first";
    DbError::new(DbErrorKind::Other, message)
}

pub(crate) const MSSQL_BEGIN: &str = "SELECT CASE WHEN @@OPTIONS & 16384 = 0 THEN 1 ELSE 0 END; \
    SET XACT_ABORT ON; BEGIN TRANSACTION";

// Without XACT_ABORT a failed batch leaves the transaction open, so a savepoint can undo just it.
pub(crate) const MSSQL_BEGIN_LENIENT: &str =
    "SELECT CASE WHEN @@OPTIONS & 16384 = 0 THEN 0 ELSE 1 END; \
    SET XACT_ABORT OFF; BEGIN TRANSACTION";

pub(crate) async fn no_open_transaction<D: Driver>(driver: &mut D) -> Result<(), DbError> {
    if driver.in_transaction().await? != TxStatus::Idle {
        return Err(open_transaction());
    }
    Ok(())
}

#[derive(Clone, Copy)]
pub(crate) struct Switch {
    read: &'static str,
    set: &'static str,
}

impl Switch {
    pub(crate) const LEGACY_ALTER_TABLE: Self = Self {
        read: "PRAGMA legacy_alter_table",
        set: "PRAGMA legacy_alter_table",
    };

    pub(crate) const SQLITE_FOREIGN_KEYS: Self = Self {
        read: "PRAGMA foreign_keys",
        set: "PRAGMA foreign_keys",
    };

    pub(crate) fn foreign_keys(engine: Engine) -> Option<Self> {
        match engine {
            Engine::Mysql | Engine::Mariadb => Some(Self {
                read: "SELECT @@FOREIGN_KEY_CHECKS",
                set: "SET FOREIGN_KEY_CHECKS",
            }),
            Engine::Sqlite => Some(Self::SQLITE_FOREIGN_KEYS),
            Engine::Postgres | Engine::Mssql => None,
        }
    }

    pub(crate) fn to(self, on: bool) -> String {
        format!("{}={}", self.set, u8::from(on))
    }
}

pub(crate) async fn switches_now<D: Driver>(
    driver: &mut D,
    switches: &[Switch],
) -> Result<Vec<String>, DbError> {
    let mut resets = Vec::new();
    for switch in switches {
        let on = driver.scalar(switch.read).await?.truthy();
        resets.push(switch.to(on));
    }
    Ok(resets)
}

pub(crate) async fn run_all<D: Driver>(
    driver: &mut D,
    statements: &[String],
) -> Result<(), DbError> {
    let mut result = Ok(());
    for sql in statements {
        let ran = driver.batch(sql).await;
        result = result.and(ran);
    }
    result
}

#[derive(Clone, Copy)]
pub(crate) struct Tx {
    begin: &'static str,
    commit: &'static str,
    rollback: &'static str,
    // Runs after the transaction ends when `begin`'s first value is truthy.
    restore: Option<&'static str>,
    refuse_open: bool,
}

impl Tx {
    // A read-only run commits nothing: both of its endings roll back.
    pub(crate) fn new(engine: Engine, read_only: bool, refuse_open: bool) -> Self {
        let pick = |read: &'static str, write: &'static str| if read_only { read } else { write };
        let (begin, commit, rollback, restore) = match engine {
            Engine::Postgres => (
                pick("BEGIN TRANSACTION READ ONLY", "BEGIN"),
                "COMMIT",
                "ROLLBACK",
                None,
            ),
            Engine::Mysql | Engine::Mariadb => (
                pick("START TRANSACTION READ ONLY", "START TRANSACTION"),
                "COMMIT",
                "ROLLBACK",
                None,
            ),
            Engine::Mssql => (
                MSSQL_BEGIN,
                "COMMIT TRANSACTION",
                MSSQL_ROLLBACK,
                Some("SET XACT_ABORT OFF"),
            ),
            Engine::Sqlite if read_only => (
                "PRAGMA query_only = ON",
                "PRAGMA query_only = OFF",
                "PRAGMA query_only = OFF",
                None,
            ),
            Engine::Sqlite => ("BEGIN", "COMMIT", "ROLLBACK", None),
        };
        Self {
            begin,
            commit: pick(rollback, commit),
            rollback,
            restore,
            refuse_open,
        }
    }

    pub(crate) fn ends(self) -> (&'static str, &'static str) {
        (self.begin, self.commit)
    }

    pub(crate) fn lenient(self, engine: Engine) -> Self {
        match engine {
            Engine::Mssql => Self {
                begin: MSSQL_BEGIN_LENIENT,
                restore: Some("SET XACT_ABORT ON"),
                ..self
            },
            _ => self,
        }
    }

    pub(crate) async fn begin<D: Driver>(
        self,
        driver: &mut D,
    ) -> Result<Option<&'static str>, DbError> {
        if self.refuse_open {
            no_open_transaction(driver).await?;
        }
        match self.restore {
            Some(restore) => Ok(driver.scalar(self.begin).await?.truthy().then_some(restore)),
            None => driver.batch(self.begin).await.map(|()| None),
        }
    }

    pub(crate) async fn end<D: Driver, T>(
        self,
        driver: &mut D,
        restore: Option<&'static str>,
        result: Result<T, DbError>,
    ) -> Result<T, DbError> {
        let finish = if result.is_ok() {
            self.commit
        } else {
            self.rollback
        };
        let mut ended = driver.batch(finish).await;
        // SQLite keeps the transaction open when COMMIT fails on a deferred foreign key.
        if ended.is_err() && finish != self.rollback {
            let _ = driver.batch(self.rollback).await;
        }
        if let (Some(restore), Ok(())) = (restore, &ended) {
            ended = driver.batch(restore).await;
        }
        result.and_then(|value| ended.map(|()| value))
    }
}

fn transaction_end(engine: Engine, commit: bool) -> &'static str {
    match (engine, commit) {
        (Engine::Mssql, true) => "WHILE @@TRANCOUNT > 0 COMMIT TRANSACTION",
        (Engine::Mssql, false) => MSSQL_ROLLBACK,
        (_, true) => "COMMIT",
        (_, false) => "ROLLBACK",
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Step {
    begin: &'static str,
    undo: &'static str,
    release: Option<&'static str>,
}

impl Step {
    fn savepoint(engine: Engine) -> Self {
        match engine {
            Engine::Mssql => Self {
                begin: "SAVE TRANSACTION voltius_step",
                undo: "ROLLBACK TRANSACTION voltius_step",
                release: None,
            },
            _ => Self {
                begin: "SAVEPOINT voltius_step",
                undo: "ROLLBACK TO SAVEPOINT voltius_step",
                release: Some("RELEASE SAVEPOINT voltius_step"),
            },
        }
    }

    fn opening(engine: Engine) -> Self {
        // XACT_ABORT stays off on SQL Server: a failed statement must not doom the user's transaction.
        let begin = match engine {
            Engine::Mssql => "BEGIN TRANSACTION",
            _ => Tx::new(engine, false, false).begin,
        };
        Self {
            begin,
            undo: transaction_end(engine, false),
            release: None,
        }
    }

    async fn begin<D: Driver>(self, driver: &mut D) -> Result<(), DbError> {
        driver.batch(self.begin).await
    }

    async fn end<D: Driver, T>(
        self,
        driver: &mut D,
        result: Result<T, DbError>,
    ) -> Result<T, DbError> {
        let mut ended = match result {
            Ok(_) => Ok(()),
            Err(_) => driver.batch(self.undo).await,
        };
        if let (Some(release), Ok(())) = (self.release, &ended) {
            ended = driver.batch(release).await;
        }
        result.and_then(|value| ended.map(|()| value))
    }
}

#[derive(Clone, Copy)]
pub(crate) enum Guard {
    Tx(Tx),
    Step(Step),
}

const UNGUARDED: Option<Guard> = None;

impl Guard {
    pub(crate) async fn begin<D: Driver>(
        self,
        driver: &mut D,
    ) -> Result<Option<&'static str>, DbError> {
        match self {
            Self::Tx(tx) => tx.begin(driver).await,
            Self::Step(step) => step.begin(driver).await.map(|()| None),
        }
    }

    pub(crate) async fn end<D: Driver, T>(
        self,
        driver: &mut D,
        restore: Option<&'static str>,
        result: Result<T, DbError>,
    ) -> Result<T, DbError> {
        match self {
            Self::Tx(tx) => tx.end(driver, restore, result).await,
            Self::Step(step) => step.end(driver, result).await,
        }
    }
}

macro_rules! guarded {
    ($driver:ident, $guard:expr, $work:expr) => {
        match $guard {
            Some(guard) => {
                let restore = guard.begin($driver).await?;
                let result = $work.await;
                guard.end($driver, restore, result).await
            }
            None => $work.await,
        }
    };
}
pub(crate) use guarded;

pub(crate) async fn bound_rows<D: Driver>(
    driver: &mut D,
    sql: &str,
    params: &[Option<String>],
) -> Result<(Vec<Vec<Value>>, Option<u64>), DbError> {
    let mut collected = Collected::default();
    let mut out = Out::new(&mut collected, EVERY_ROW);
    driver.bound(sql, params, &mut out).await?;
    let affected = out.finish(Instant::now()).rows_affected;
    let last = collected.results.pop().map(|(_, rows)| rows);
    Ok((last.unwrap_or_default(), affected))
}

// A refused catalog read becomes a note; a broken connection still fails the read.
pub(crate) fn settled<T>(result: Result<T, DbError>) -> Result<Result<T, DbError>, DbError> {
    use DbErrorKind::*;
    match result {
        Err(e) if matches!(e.kind, Network | Closed | Timeout | Cancelled) => Err(e),
        other => Ok(other),
    }
}

// SQL Server reports a statement's own count as a row; the others as the affected count.
pub(crate) async fn counted_rows<D: Driver>(
    driver: &mut D,
    sql: &str,
    params: &[Option<String>],
) -> Result<Option<u64>, DbError> {
    let (rows, affected) = bound_rows(driver, sql, params).await?;
    Ok(match rows.first().and_then(|row| row.first()) {
        Some(Value::Int(n)) => u64::try_from(*n).ok(),
        _ => affected,
    })
}

async fn column_types<D: Driver>(
    driver: &mut D,
    engine: Engine,
    target: &EditTarget,
) -> Result<ColumnTypes, DbError> {
    table_types(driver, engine, &target.schema, &target.table).await
}

pub(crate) async fn table_types<D: Driver>(
    driver: &mut D,
    engine: Engine,
    schema: &str,
    table: &str,
) -> Result<ColumnTypes, DbError> {
    let sql = edit::column_types_sql(engine);
    let params = [Some(schema.to_owned()), Some(table.to_owned())];
    let (rows, _) = bound_rows(driver, sql, &params).await?;
    let types: ColumnTypes = rows
        .into_iter()
        .filter_map(|row| <[Value; 2]>::try_from(row).ok())
        .map(|[name, ty]| (name.text(), ty.text()))
        .collect();
    if types.is_empty() {
        let message = format!("Table {schema}.{table} not found");
        return Err(DbError::new(DbErrorKind::Other, message));
    }
    Ok(types)
}

async fn apply_each<D: Driver>(
    driver: &mut D,
    built: &[Built],
    target: &EditTarget,
    changes: &[RowChange],
) -> Result<(), DbError> {
    for (statement, change) in built.iter().zip(changes) {
        let counted = counted_rows(driver, &statement.sql, &statement.params).await?;
        if counted != Some(1) {
            return Err(DbError::conflict(edit::row_label(target, change)));
        }
    }
    Ok(())
}

async fn built_changes<D: Driver>(
    driver: &mut D,
    engine: Engine,
    target: &EditTarget,
    changes: &[RowChange],
    render: Render,
) -> Result<Vec<String>, DbError> {
    let types = column_types(driver, engine, target).await?;
    let built = edit::statements(engine, target, changes, &types, render)?;
    if render == Render::Bind {
        apply_each(driver, &built, target, changes).await?;
    }
    Ok(built.into_iter().map(|b| b.sql).collect())
}

fn import_targets(
    req: &ImportRequest,
    types: &ColumnTypes,
    width: usize,
) -> Result<Vec<String>, DbError> {
    if req.columns.is_empty() {
        return Err(edit::invalid("Map at least one column".to_owned()));
    }
    let check = |column: &import::ImportColumn| -> Result<String, DbError> {
        edit::column_type(types, &column.target)?;
        if column.source >= width {
            let message = format!("The file has no column {}", column.source + 1);
            return Err(edit::invalid(message));
        }
        Ok(column.target.clone())
    };
    req.columns.iter().map(check).collect()
}

/// Rows an insert run takes batch by batch: a CSV file's, a copy's spool.
pub(crate) trait Batches: Send {
    /// Names the run in its errors.
    const WHAT: &'static str;

    /// The next batch's INSERT and the numbers of its first and last rows.
    fn next_batch(&mut self) -> Result<Option<(Built, u64, u64)>, DbError>;

    fn inserted(&mut self, rows: u64);
}

/// Inserts every batch; a failure names its rows, and `cancel` stops before the next batch.
pub(crate) async fn insert_all<D: Driver, B: Batches>(
    driver: &mut D,
    batches: &mut B,
    cancel: &AtomicBool,
) -> Result<u64, DbError> {
    let mut total = 0;
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(import::cancelled(B::WHAT));
        }
        let Some((built, first, last)) = batches.next_batch()? else {
            return Ok(total);
        };
        let inserted = bound_rows(driver, &built.sql, &built.params).await;
        inserted.map_err(|e| import::failed_rows(e, B::WHAT, first, last))?;
        total += last + 1 - first;
        batches.inserted(total);
    }
}

struct CsvBatches<'a, 'p> {
    engine: Engine,
    req: &'a ImportRequest,
    targets: Vec<String>,
    types: &'a ColumnTypes,
    rows: &'a mut CsvRows,
    size: usize,
    progress: &'a mut (dyn FnMut(ImportProgress) + Send + 'p),
}

impl Batches for CsvBatches<'_, '_> {
    const WHAT: &'static str = "Import";

    fn next_batch(&mut self) -> Result<Option<(Built, u64, u64)>, DbError> {
        let first = self.rows.row();
        let Some(batch) = self.rows.next_batch(self.size)? else {
            return Ok(None);
        };
        let columns = &self.req.columns;
        let picked: Vec<Vec<Option<String>>> = batch
            .iter()
            .map(|row| {
                let cell = |c: &import::ImportColumn| row.get(c.source).cloned().flatten();
                columns.iter().map(cell).collect()
            })
            .collect();
        let (engine, table) = (self.engine, &self.req.table);
        let built = edit::insert_rows(engine, table, &self.targets, &picked, self.types)?;
        Ok(Some((built, first, self.rows.row() - 1)))
    }

    fn inserted(&mut self, rows: u64) {
        (self.progress)(ImportProgress {
            rows,
            bytes: self.rows.bytes_read(),
            size: self.rows.size(),
        });
    }
}

async fn insert_batches<D: Driver>(
    driver: &mut D,
    engine: Engine,
    req: &ImportRequest,
    types: &ColumnTypes,
    rows: &mut CsvRows,
    cancel: &AtomicBool,
    progress: &mut (dyn FnMut(ImportProgress) + Send),
) -> Result<(u64, Option<u64>), DbError> {
    let targets = import_targets(req, types, rows.columns().len())?;
    let replaced = if req.replace {
        counted_rows(driver, &edit::delete_all(engine, &req.table), &[]).await?
    } else {
        None
    };
    let size = import::batch_rows(engine, targets.len());
    let mut batches = CsvBatches {
        engine,
        req,
        targets,
        types,
        rows,
        size,
        progress,
    };
    let total = insert_all(driver, &mut batches, cancel).await?;
    if req.replace && total == 0 {
        let message = "The file has no rows: nothing was replaced".to_owned();
        return Err(edit::invalid(message));
    }
    Ok((total, replaced))
}

async fn import_into<D: Driver>(
    driver: &mut D,
    engine: Engine,
    req: &ImportRequest,
    rows: &mut CsvRows,
    cancel: &AtomicBool,
    progress: &mut (dyn FnMut(ImportProgress) + Send),
) -> Result<ImportSummary, DbError> {
    let started = Instant::now();
    let types = table_types(driver, engine, &req.table.schema, &req.table.table).await?;
    let tx = Some(Guard::Tx(Tx::new(engine, false, true)));
    let (inserted, replaced) = guarded!(
        driver,
        tx,
        insert_batches(driver, engine, req, &types, rows, cancel, progress)
    )?;
    Ok(ImportSummary {
        rows: inserted,
        replaced,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

async fn lookup_schema<D: Driver>(
    driver: &mut D,
    engine: Engine,
    table: &str,
) -> Result<Option<String>, DbError> {
    let (sql, params) = edit::schema_lookup(engine, table);
    let (rows, _) = bound_rows(driver, sql, &params).await?;
    let found = rows
        .into_iter()
        .next()
        .and_then(|row| row.into_iter().next());
    Ok(found.as_ref().and_then(opt_text))
}

type TypesKey = (String, String);

/// Runs `$work` on `$conn`'s driver behind its gate and settles the result.
macro_rules! gated {
    ($conn:ident, |$driver:ident, $engine:ident| $work:expr) => {{
        let ($engine, gate) = ($conn.engine, $conn.gate.clone());
        let $driver = $conn.driver()?;
        let result = gate.run($work).await;
        $conn.settle(result)
    }};
}

/// Runs `$work` like `guarded!` on `$conn`'s driver, behind its gate, and settles the result.
macro_rules! driving {
    ($conn:ident, $guard:expr, |$driver:ident, $engine:ident| $work:expr) => {{
        let guard = $guard;
        gated!($conn, |$driver, $engine| async move {
            guarded!($driver, guard, $work)
        })
    }};
}

/// `driving!` for a generated read, whose failure can end the user's transaction.
macro_rules! reading {
    ($conn:ident, |$driver:ident, $engine:ident| $work:expr) => {
        reading!($conn, $conn.read_guard(), |$driver, $engine| $work)
    };
    ($conn:ident, $guard:expr, |$driver:ident, $engine:ident| $work:expr) => {{
        let result = driving!($conn, $guard, |$driver, $engine| $work);
        $conn.checked(result).await
    }};
}

/// Runs `reading!` with the table's cached column types (none when `$fresh`) and caches the types `$work` returns.
macro_rules! typed_reading {
    ($conn:ident, $table:expr, $fresh:expr, |$driver:ident, $engine:ident, $cached:ident| $work:expr) => {{
        let key: TypesKey = ($table.schema.clone(), $table.table.clone());
        let $cached = if $fresh {
            None
        } else {
            $conn.types.get(&key).cloned()
        };
        let (types, out) = reading!($conn, |$driver, $engine| $work)?;
        keep_types(&mut $conn.types, key, types);
        out
    }};
}

fn keep_types(
    cache: &mut std::collections::HashMap<TypesKey, ColumnTypes>,
    key: TypesKey,
    found: impl Into<Option<ColumnTypes>>,
) {
    if let Some(types) = found.into() {
        cache.insert(key, types);
    }
}

async fn cached_types<D: Driver>(
    driver: &mut D,
    engine: Engine,
    schema: &str,
    table: &str,
    cached: Option<ColumnTypes>,
) -> Result<ColumnTypes, DbError> {
    match cached {
        Some(types) => Ok(types),
        None => table_types(driver, engine, schema, table).await,
    }
}

/// The key to page after, unless a key value can't travel back as text.
fn last_key(columns: &[Column], row: &[Value], key: &[String]) -> Option<Vec<Option<String>>> {
    let at = |name: &String| columns.iter().position(|c| &c.name == name);
    key.iter()
        .map(|name| match row.get(at(name)?)? {
            Value::Bytes { .. } | Value::TextPreview { .. } => None,
            Value::Null => Some(None),
            value => Some(Some(value.text())),
        })
        .collect()
}

// A rolled-back transaction would not undo what a free condition can call.
fn refuse_writes(
    engine: Engine,
    read_only: bool,
    filter: &RowFilter,
    sql: &str,
) -> Result<(), DbError> {
    let free = !filter.where_text.trim().is_empty();
    if read_only && free && !is_read_only_statement(engine, sql) {
        let message = "The condition calls something a read-only host doesn't allow";
        return Err(DbError::new(DbErrorKind::ReadOnly, message));
    }
    Ok(())
}

async fn browse_rows<D: Driver>(
    driver: &mut D,
    engine: Engine,
    req: &RowsRequest,
    cached: Option<ColumnTypes>,
    read_only: bool,
) -> Result<(ColumnTypes, RowsChunk), DbError> {
    let types = cached_types(driver, engine, &req.table.schema, &req.table.table, cached).await?;
    let built = browse::rows_sql(engine, req, &types)?;
    refuse_writes(engine, read_only, &req.filter, &built.sql)?;
    let opts = ExecOptions {
        text_preview: Some(TEXT_PREVIEW_BYTES),
        ..ExecOptions::rows(req.limit, req.limit)
    };
    let mut collected = Collected::default();
    let mut out = Out::new(&mut collected, opts);
    driver.bound(&built.sql, &built.params, &mut out).await?;
    out.finish(Instant::now());
    let (columns, rows) = collected.results.pop().unwrap_or_default();
    let more = req.limit > 0 && rows.len() == req.limit;
    let after = match rows.last() {
        Some(row) if more && browse::keyset(engine, req, &types) => {
            last_key(&columns, row, &req.primary_key)
        }
        _ => None,
    };
    let chunk = RowsChunk {
        columns,
        rows,
        more,
        after,
    };
    Ok((types, chunk))
}

pub(crate) fn count_value(value: Option<Value>) -> Option<u64> {
    match value? {
        Value::Int(n) => u64::try_from(n).ok(),
        Value::Text(t) => t.parse().ok(),
        Value::Float(f) if f >= 0.0 => Some(f as u64),
        _ => None,
    }
}

async fn count_rows<D: Driver>(
    driver: &mut D,
    engine: Engine,
    table: &TableRef,
    filter: &RowFilter,
    exact: bool,
    cached: Option<ColumnTypes>,
    read_only: bool,
) -> Result<(Option<ColumnTypes>, Option<u64>), DbError> {
    let (sql, params, types) = if exact {
        let types = if filter.is_empty() {
            None
        } else {
            Some(cached_types(driver, engine, &table.schema, &table.table, cached).await?)
        };
        let none = ColumnTypes::new();
        let built = browse::count_sql(engine, table, filter, types.as_ref().unwrap_or(&none))?;
        refuse_writes(engine, read_only, filter, &built.sql)?;
        (built.sql, built.params, types)
    } else {
        match browse::estimate_sql(engine, table) {
            Some((sql, params)) => (sql, params, None),
            None => return Ok((None, None)),
        }
    };
    let (rows, _) = bound_rows(driver, &sql, &params).await?;
    let count = count_value(rows.into_iter().next().and_then(|r| r.into_iter().next()));
    Ok((types, count))
}

const VALUE_KEYS_PER_QUERY: usize = 100;

async fn whole_values<D: Driver>(
    driver: &mut D,
    engine: Engine,
    target: &EditTarget,
    column: &str,
    keys: &[RowValues],
    types: &ColumnTypes,
) -> Result<Vec<Option<Value>>, DbError> {
    let width = target.primary_key.len();
    let mut found = vec![None; keys.len()];
    for (batch, chunk) in keys.chunks(VALUE_KEYS_PER_QUERY).enumerate() {
        let built = browse::values_sql(engine, target, column, chunk, types)?;
        let mut collected = Collected::default();
        let opts = ExecOptions {
            whole_values: true,
            ..EVERY_ROW
        };
        let mut out = Out::new(&mut collected, opts);
        driver.bound(&built.sql, &built.params, &mut out).await?;
        out.finish(Instant::now());
        for mut row in collected.into_first_rows() {
            if row.len() != width + 1 {
                continue;
            }
            let value = row.pop();
            let texts: Vec<Option<String>> = row.iter().map(opt_text).collect();
            for (i, key) in chunk.iter().enumerate() {
                let wanted = target
                    .primary_key
                    .iter()
                    .map(|pk| key.get(pk).cloned().flatten());
                if wanted.eq(texts.iter().cloned()) {
                    found[batch * VALUE_KEYS_PER_QUERY + i] = value.clone();
                }
            }
        }
    }
    Ok(found)
}

pub(crate) struct Out<'a> {
    sink: &'a mut dyn ResultSink,
    opts: ExecOptions,
    batch: Vec<Vec<Value>>,
    count: usize,
    truncated: bool,
    affected: Option<u64>,
}

impl<'a> Out<'a> {
    pub(crate) fn new(sink: &'a mut dyn ResultSink, opts: ExecOptions) -> Self {
        Self {
            sink,
            opts,
            batch: Vec::new(),
            count: 0,
            truncated: false,
            affected: None,
        }
    }

    pub(crate) fn options(&self) -> ExecOptions {
        self.opts
    }

    pub(crate) fn sink(&mut self) -> &mut dyn ResultSink {
        &mut *self.sink
    }

    pub(crate) fn begin(&mut self, columns: Vec<Column>) {
        self.flush();
        self.count = 0;
        self.sink.begin_result(columns);
    }

    pub(crate) fn push(&mut self, row: impl FnOnce() -> Vec<Value>) -> bool {
        if self.count >= self.opts.row_limit {
            self.truncated = true;
            return false;
        }
        self.count += 1;
        let mut row = row();
        if !self.opts.whole_values {
            let limit = self.opts.text_preview;
            row.iter_mut().for_each(|value| value.clip(limit));
        }
        self.batch.push(row);
        if self.batch.len() >= self.opts.batch_rows.max(1) {
            self.flush();
        }
        true
    }

    pub(crate) fn affected(&mut self, rows: u64) {
        *self.affected.get_or_insert(0) += rows;
    }

    pub(crate) fn absorb(&mut self, summary: ExecSummary) {
        self.truncated |= summary.truncated;
        if let Some(rows) = summary.rows_affected {
            self.affected(rows);
        }
    }

    pub(crate) fn finish(mut self, started: Instant) -> ExecSummary {
        self.flush();
        ExecSummary {
            rows_affected: self.affected,
            truncated: self.truncated,
            elapsed_ms: started.elapsed().as_millis() as u64,
        }
    }

    fn flush(&mut self) {
        if !self.batch.is_empty() {
            self.sink.rows(std::mem::take(&mut self.batch));
        }
    }
}

#[async_trait::async_trait]
pub(crate) trait Driver: Send + 'static {
    async fn run(&mut self, sql: &str, out: &mut Out<'_>) -> Result<(), DbError>;

    /// `run` for text the read-only check passed; a driver that can have the server confirm it does.
    async fn run_read_only(&mut self, sql: &str, out: &mut Out<'_>) -> Result<(), DbError> {
        self.run(sql, out).await
    }

    /// One statement whose `?`/`$n`/`@Pn` slots take these text values, NULL for `None`.
    async fn bound(
        &mut self,
        sql: &str,
        params: &[Option<String>],
        out: &mut Out<'_>,
    ) -> Result<(), DbError>;

    async fn batch(&mut self, sql: &str) -> Result<(), DbError> {
        self.scalar(sql).await.map(drop)
    }

    async fn scalar(&mut self, sql: &str) -> Result<Value, DbError> {
        let mut collected = Collected::default();
        let opts = ExecOptions::rows(1, 1);
        self.run(sql, &mut Out::new(&mut collected, opts)).await?;
        let row = collected.into_first_rows().into_iter().next();
        Ok(row
            .and_then(|r| r.into_iter().next())
            .unwrap_or(Value::Null))
    }

    async fn in_transaction(&mut self) -> Result<TxStatus, DbError>;

    async fn close(self);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TxStatus {
    Idle,
    Open,
    Failed,
}

impl From<bool> for TxStatus {
    fn from(open: bool) -> Self {
        if open {
            Self::Open
        } else {
            Self::Idle
        }
    }
}

pub(crate) struct Conn<D> {
    engine: Engine,
    read_only: bool,
    driver: Option<D>,
    gate: Gate,
    canceller: Canceller,
    types: std::collections::HashMap<TypesKey, ColumnTypes>,
    tx: TxState,
    backend_id: Option<i64>,
}

impl<D: Driver> Conn<D> {
    pub(crate) fn new(opts: &ConnectOptions, driver: D, gate: Gate, canceller: Canceller) -> Self {
        Self {
            engine: opts.engine,
            read_only: opts.read_only,
            driver: Some(driver),
            gate,
            canceller,
            types: std::collections::HashMap::new(),
            tx: TxState::default(),
            backend_id: None,
        }
    }

    // One failed statement aborts a whole PostgreSQL transaction unless a savepoint catches it.
    fn step(&self) -> Option<Guard> {
        let wrap = self.tx.open && self.engine == Engine::Postgres;
        wrap.then(|| Guard::Step(Step::savepoint(self.engine)))
    }

    pub(crate) fn with_backend_id(self, backend_id: Option<i64>) -> Self {
        Self { backend_id, ..self }
    }

    /// Generated reads run like a read-only host's queries: in a transaction that always rolls back.
    fn read_guard(&self) -> Option<Guard> {
        if self.read_only {
            Some(Guard::Tx(Tx::new(self.engine, true, false)))
        } else {
            self.step()
        }
    }

    fn driver(&mut self) -> Result<&mut D, DbError> {
        self.driver.as_mut().ok_or_else(session_closed)
    }

    fn writable(&self) -> Result<(), DbError> {
        if self.read_only {
            return Err(read_only_session());
        }
        Ok(())
    }

    fn read_only_tx(&self) -> Option<Guard> {
        Some(Guard::Tx(Tx::new(self.engine, true, !self.read_only)))
    }

    async fn explain(
        &mut self,
        sql: &str,
        opts: ExecOptions,
        sink: &mut dyn ResultSink,
    ) -> Result<ExecSummary, DbError> {
        let Some(plan) = explain_sql(self.engine, sql) else {
            let message = "Only one SELECT, INSERT, UPDATE, DELETE or MERGE statement has a plan";
            return Err(DbError::new(DbErrorKind::NotExplainable, message));
        };
        let read_only = self.read_only || opts.read_only;
        let mysql = matches!(self.engine, Engine::Mysql | Engine::Mariadb);
        if mysql && plan.writes && read_only {
            return Err(read_only_session());
        }
        // Inside the user's open transaction a plan runs like any generated read.
        let guard = match self.engine {
            Engine::Mssql => Some(Guard::Tx(SHOWPLAN)),
            _ if self.tx.open => self.step(),
            _ if mysql && plan.writes => Some(Guard::Tx(MYSQL_EXPLAIN_WRITE)),
            _ => self.read_only_tx(),
        };
        let result = self.run(&plan.sql, opts, sink, guard).await;
        self.checked(result).await
    }

    fn settle<T>(&mut self, result: Result<T, DbError>) -> Result<T, DbError> {
        let result = result.map_err(|e| self.lost(e));
        if self.gate.is_closed() {
            self.driver = None;
        }
        result
    }

    async fn run(
        &mut self,
        sql: &str,
        opts: ExecOptions,
        sink: &mut dyn ResultSink,
        guard: Option<Guard>,
    ) -> Result<ExecSummary, DbError> {
        let started = Instant::now();
        let mut out = Out::new(sink, opts);
        let sent = &mut out;
        let read_only = self.read_only || opts.read_only;
        driving!(self, guard, |driver, _engine| async {
            if read_only {
                driver.run_read_only(sql, sent).await
            } else {
                driver.run(sql, sent).await
            }
        })?;
        Ok(out.finish(started))
    }

    async fn user_run(
        &mut self,
        sql: &str,
        opts: ExecOptions,
        sink: &mut dyn ResultSink,
        manual: bool,
    ) -> Result<ExecSummary, DbError> {
        let controls = controls_transaction(self.engine, sql);
        let nested_begin_fails = controls && self.engine == Engine::Sqlite;
        let began = manual && !self.tx.open && !nested_begin_fails;
        let guard = if began {
            Some(Guard::Step(Step::opening(self.engine)))
        } else if controls {
            None
        } else {
            self.step()
        };
        let result = self.run(sql, opts, sink, guard).await;
        // Without transaction control an auto-commit PostgreSQL run ends outside a transaction.
        if self.engine == Engine::Postgres && !manual && !self.tx.open && !controls {
            return result;
        }
        self.tracked(began, 1, result).await
    }

    async fn tracked<T>(
        &mut self,
        began: bool,
        statements: u32,
        result: Result<T, DbError>,
    ) -> Result<T, DbError> {
        let assumed = self.tx.open || (began && result.is_ok());
        let counted = if result.is_ok() && assumed {
            statements
        } else {
            0
        };
        let _ = self.refresh(assumed, counted).await;
        result
    }

    async fn checked<T>(&mut self, result: Result<T, DbError>) -> Result<T, DbError> {
        if result.is_err() && self.tx.open {
            let _ = self.refresh(true, 0).await;
        }
        result
    }

    async fn probe(&mut self) -> Result<TxStatus, DbError> {
        driving!(self, UNGUARDED, |driver, _engine| driver.in_transaction())
    }

    // `assumed` stands in when the probe fails on a session that is still open.
    async fn refresh(&mut self, assumed: bool, counted: u32) -> Result<TxState, DbError> {
        let probed = self.probe().await;
        let kept = match (assumed && self.driver.is_some(), self.tx.failed) {
            (false, _) => TxStatus::Idle,
            (true, false) => TxStatus::Open,
            (true, true) => TxStatus::Failed,
        };
        let status = probed.as_ref().copied().unwrap_or(kept);
        let open = status != TxStatus::Idle;
        let statements = if open {
            self.tx.statements.saturating_add(counted)
        } else {
            0
        };
        self.tx = TxState {
            open,
            statements,
            failed: status == TxStatus::Failed,
        };
        probed.map(|_| self.tx)
    }

    async fn tree_with_objects(&mut self, tables_sql: &str) -> Result<SchemaTree, DbError> {
        let collected = self.listing(tables_sql).await?;
        let mut tree = build_tree(self.engine, collected);
        for (list, sql) in objects::list_sql(self.engine) {
            match self.listing(&sql).await {
                Ok(found) => objects::attach(&mut tree, list, found.into_first_rows()),
                Err(e) if objects::skippable(&e) => {}
                Err(e) => return Err(e),
            }
        }
        Ok(tree)
    }

    async fn edit(
        &mut self,
        target: &EditTarget,
        changes: &[RowChange],
        render: Render,
        guard: Option<Guard>,
    ) -> Result<Vec<String>, DbError> {
        driving!(self, guard, |driver, engine| {
            built_changes(driver, engine, target, changes, render)
        })
    }

    async fn listing(&mut self, sql: &str) -> Result<Collected, DbError> {
        let mut collected = Collected::default();
        let step = self.step();
        let listed = self.run(sql, EVERY_ROW, &mut collected, step).await;
        self.checked(listed).await.map(|_| collected)
    }

    // A transport failure leaves the driver unusable, so later runs report a closed session.
    fn lost(&self, e: DbError) -> DbError {
        if e.kind != DbErrorKind::Network {
            return e;
        }
        self.gate.close();
        DbError::new(DbErrorKind::Closed, e.message)
    }
}

#[async_trait::async_trait]
impl<D: Driver> Session for Conn<D> {
    fn engine(&self) -> Engine {
        self.engine
    }

    async fn execute(
        &mut self,
        sql: &str,
        opts: &ExecOptions,
        sink: &mut dyn ResultSink,
    ) -> Result<ExecSummary, DbError> {
        if opts.explain {
            return self.explain(sql, *opts, sink).await;
        }
        let read_only = self.read_only || opts.read_only;
        if read_only && !is_read_only_statement(self.engine, sql) {
            return Err(read_only_session());
        }
        let guard = match opts.origin {
            _ if read_only => self.read_only_tx(),
            Origin::Generated => self.step(),
            Origin::User { manual } => return self.user_run(sql, *opts, sink, manual).await,
        };
        let result = self.run(sql, *opts, sink, guard).await;
        self.checked(result).await
    }

    async fn schema(&mut self) -> Result<SchemaTree, DbError> {
        self.tree_with_objects(&schema_sql(self.engine)).await
    }

    async fn object_names(&mut self) -> Result<SchemaTree, DbError> {
        self.tree_with_objects(&names_sql(self.engine)).await
    }

    async fn databases(&mut self) -> Result<DatabaseList, DbError> {
        let Some(sql) = databases_sql(self.engine) else {
            return Ok(DatabaseList::default());
        };
        Ok(database_list(self.listing(&sql).await?))
    }

    async fn apply_changes(
        &mut self,
        target: &EditTarget,
        changes: &[RowChange],
        manual: bool,
    ) -> Result<usize, DbError> {
        self.writable()?;
        let began = manual && !self.tx.open;
        let guard = if began {
            Guard::Step(Step::opening(self.engine))
        } else if self.tx.open {
            Guard::Step(Step::savepoint(self.engine))
        } else {
            Guard::Tx(Tx::new(self.engine, false, true))
        };
        let applied = self.edit(target, changes, Render::Bind, Some(guard)).await;
        // The PostgreSQL apply's own transaction ends with it, committed or rolled back.
        if self.engine == Engine::Postgres && matches!(guard, Guard::Tx(_)) {
            return Ok(applied?.len());
        }
        let statements = u32::try_from(changes.len()).unwrap_or(u32::MAX);
        Ok(self.tracked(began, statements, applied).await?.len())
    }

    async fn preview_changes(
        &mut self,
        target: &EditTarget,
        changes: &[RowChange],
    ) -> Result<Vec<String>, DbError> {
        let step = self.step();
        let previewed = self.edit(target, changes, Render::Display, step).await;
        self.checked(previewed).await
    }

    async fn edit_source(&mut self, sql: &str) -> Result<Option<EditSource>, DbError> {
        let Some(mut source) = edit_source(self.engine, sql) else {
            return Ok(None);
        };
        if source.schema.is_none() {
            let table = &source.table;
            let schema = reading!(self, self.step(), |driver, engine| {
                lookup_schema(driver, engine, table)
            })?;
            source.schema = schema;
        }
        Ok(Some(source))
    }

    async fn describe_table(&mut self, table: &TableRef) -> Result<TableDetails, DbError> {
        reading!(self, self.step(), |driver, engine| {
            describe_table(driver, engine, table)
        })
    }

    async fn object_definition(&mut self, object: &ObjectRef) -> Result<String, DbError> {
        reading!(self, self.step(), |driver, engine| {
            objects::definition(driver, engine, object)
        })
    }

    async fn describe_schema(
        &mut self,
        schema: &str,
        tables: &[TableRef],
        cancel: &AtomicBool,
        progress: &mut (dyn FnMut(usize) + Send),
    ) -> Result<Vec<TableDetails>, DbError> {
        reading!(self, self.step(), |driver, engine| {
            describe_schema(driver, engine, schema, tables, cancel, progress)
        })
    }

    async fn table_rows(&mut self, req: &RowsRequest) -> Result<RowsChunk, DbError> {
        let first = req.offset == 0 && req.after.is_none();
        let read_only = self.read_only;
        Ok(typed_reading!(
            self,
            req.table,
            first,
            |driver, engine, cached| { browse_rows(driver, engine, req, cached, read_only) }
        ))
    }

    async fn table_count(
        &mut self,
        table: &TableRef,
        filter: &RowFilter,
        exact: bool,
    ) -> Result<Option<u64>, DbError> {
        if !exact && !filter.is_empty() {
            return Ok(None);
        }
        let read_only = self.read_only;
        Ok(typed_reading!(
            self,
            table,
            false,
            |driver, engine, cached| {
                count_rows(driver, engine, table, filter, exact, cached, read_only)
            }
        ))
    }

    async fn table_query_text(&mut self, req: &RowsRequest) -> Result<String, DbError> {
        typed_reading!(self, req.table, false, |driver, engine, cached| async {
            let (schema, table) = (&req.table.schema, &req.table.table);
            let types = cached_types(driver, engine, schema, table, cached).await?;
            let text = browse::query_text(engine, req, &types);
            Ok((types, text))
        })
    }

    async fn table_values(
        &mut self,
        target: &EditTarget,
        column: &str,
        keys: &[RowValues],
    ) -> Result<Vec<Option<Value>>, DbError> {
        Ok(typed_reading!(
            self,
            target,
            false,
            |driver, engine, cached| async {
                let (schema, table) = (&target.schema, &target.table);
                let types = cached_types(driver, engine, schema, table, cached).await?;
                let values = whole_values(driver, engine, target, column, keys, &types).await?;
                Ok((types, values))
            }
        ))
    }

    fn transaction(&self) -> TxState {
        self.tx
    }

    async fn end_transaction(&mut self, commit: bool) -> Result<TxState, DbError> {
        let state = self.refresh(self.tx.open, 0).await?;
        if !state.open {
            return Ok(state);
        }
        let doomed = commit && state.failed;
        let finish = transaction_end(self.engine, commit && !doomed);
        let ended = driving!(self, UNGUARDED, |driver, _engine| driver.batch(finish));
        let _ = self.refresh(ended.is_err(), 0).await;
        ended?;
        if doomed {
            return Err(failed_commit());
        }
        Ok(self.tx)
    }

    async fn import_rows(
        &mut self,
        req: &ImportRequest,
        rows: &mut CsvRows,
        cancel: &AtomicBool,
        progress: &mut (dyn FnMut(ImportProgress) + Send),
    ) -> Result<ImportSummary, DbError> {
        self.writable()?;
        gated!(self, |driver, engine| import_into(
            driver, engine, req, rows, cancel, progress
        ))
    }

    async fn copy_rows(
        &mut self,
        rows: &mut CopyRows,
        cancel: &AtomicBool,
        progress: &mut (dyn FnMut(CopyProgress) + Send),
    ) -> Result<CopySummary, DbError> {
        self.writable()?;
        gated!(self, |driver, engine| copy::write_rows(
            driver, engine, rows, cancel, progress
        ))
    }

    async fn restore_script(
        &mut self,
        script: &RestoreScript,
        opts: &RestoreOptions,
        cancel: &AtomicBool,
        progress: &mut (dyn FnMut(RestoreProgress) + Send),
    ) -> Result<RestoreSummary, DbError> {
        self.writable()?;
        gated!(self, |driver, engine| restore::run_script(
            driver, engine, script, opts, cancel, progress
        ))
    }

    async fn server_activity(&mut self) -> Result<ServerActivity, DbError> {
        monitor::check_supported(self.engine)?;
        reading!(self, |driver, engine| monitor::activity(driver, engine))
    }

    async fn end_session(
        &mut self,
        target: &EndTarget,
        mode: EndMode,
    ) -> Result<EndOutcome, DbError> {
        self.writable()?;
        monitor::refuse_end(self.engine, self.backend_id, target)?;
        gated!(self, |driver, engine| monitor::end(
            driver, engine, target, mode
        ))
    }

    async fn principals(&mut self) -> Result<UsersOverview, DbError> {
        principals::check_supported(self.engine)?;
        reading!(self, |driver, engine| principals::overview(driver, engine))
    }

    async fn principal_grants(
        &mut self,
        id: &PrincipalId,
        kind: PrincipalKind,
    ) -> Result<Vec<Grant>, DbError> {
        principals::check_supported(self.engine)?;
        reading!(self, |driver, engine| principals::grants(
            driver, engine, id, kind
        ))
    }

    async fn principal_statements(
        &mut self,
        change: &PrincipalChange,
    ) -> Result<Vec<String>, DbError> {
        principals::check_supported(self.engine)?;
        let prepared = reading!(self, |driver, engine| principals::prepare(
            driver, engine, change, true
        ));
        prepared.map_err(|e| principals::redacted(self.engine, change, e))
    }

    async fn change_principal(&mut self, change: &PrincipalChange) -> Result<(), DbError> {
        self.writable()?;
        principals::check_supported(self.engine)?;
        let changed = gated!(self, |driver, engine| principals::apply(
            driver, engine, change
        ));
        changed.map_err(|e| principals::redacted(self.engine, change, e))
    }

    fn backend_id(&self) -> Option<i64> {
        self.backend_id
    }

    async fn run_design(
        &mut self,
        run: &DesignRun,
        cancel: &AtomicBool,
    ) -> Result<DesignOutcome, DbError> {
        self.writable()?;
        gated!(self, |driver, engine| design::run(
            driver, engine, run, cancel
        ))
    }

    fn canceller(&self) -> Canceller {
        self.canceller.clone()
    }

    async fn close(self: Box<Self>) {
        let this = *self;
        if let Some(driver) = this.driver {
            driver.close().await;
        }
        this.gate.close();
    }
}

const SQLITE_TABLES: &str = "m.type IN ('table', 'view') AND m.name NOT LIKE 'sqlite_%'";

const MYSQL_HIDDEN: &str = "'mysql', 'information_schema', 'performance_schema', 'sys'";
const MSSQL_HIDDEN: &str = "'INFORMATION_SCHEMA', 'sys'";

pub(crate) fn mysql_scope(schema: &str) -> String {
    format!("{schema} NOT IN ({MYSQL_HIDDEN}) AND (DATABASE() IS NULL OR {schema} = DATABASE())")
}

pub(crate) fn mssql_scope(schema: &str) -> String {
    format!("{schema} NOT IN ({MSSQL_HIDDEN})")
}

// `alias` names the relation carrying TABLE_SCHEMA; `T` is always INFORMATION_SCHEMA.TABLES.
fn table_scope(engine: Engine, alias: &str) -> String {
    let schema = format!("{alias}.TABLE_SCHEMA");
    match engine {
        Engine::Mysql | Engine::Mariadb => {
            format!("{} AND T.TABLE_TYPE <> 'SEQUENCE'", mysql_scope(&schema))
        }
        Engine::Mssql => mssql_scope(&schema),
        Engine::Postgres | Engine::Sqlite => {
            format!("{schema} NOT IN ('pg_catalog', 'information_schema')")
        }
    }
}

fn names_sql(engine: Engine) -> String {
    if engine == Engine::Sqlite {
        return format!(
            "SELECT 'main', m.name, m.type FROM sqlite_master m WHERE {SQLITE_TABLES} \
             ORDER BY m.name"
        );
    }
    format!(
        "SELECT T.TABLE_SCHEMA, T.TABLE_NAME, T.TABLE_TYPE FROM INFORMATION_SCHEMA.TABLES T \
         WHERE {} ORDER BY T.TABLE_SCHEMA, T.TABLE_NAME",
        table_scope(engine, "T")
    )
}

fn schema_sql(engine: Engine) -> String {
    let generated = match engine {
        Engine::Sqlite => {
            return format!(
                "SELECT 'main', m.name, m.type, p.name, p.type, \
                 CASE WHEN p.\"notnull\" = 0 THEN 'YES' ELSE 'NO' END, p.pk > 0, \
                 p.hidden IN (2, 3) FROM sqlite_master m JOIN pragma_table_xinfo(m.name) p \
                 WHERE {SQLITE_TABLES} AND p.hidden <> 1 ORDER BY m.name, p.cid"
            )
        }
        Engine::Postgres => "C.IS_GENERATED = 'ALWAYS' OR C.IDENTITY_GENERATION = 'ALWAYS'",
        Engine::Mysql | Engine::Mariadb => "COALESCE(C.GENERATION_EXPRESSION, '') <> ''",
        Engine::Mssql => {
            "C.DATA_TYPE = 'timestamp' OR EXISTS (SELECT 1 FROM sys.columns S \
             WHERE S.object_id = OBJECT_ID(QUOTENAME(C.TABLE_SCHEMA) + '.' + QUOTENAME(C.TABLE_NAME)) \
             AND S.name = C.COLUMN_NAME AND (S.is_computed = 1 OR S.is_identity = 1))"
        }
    };
    let scope = table_scope(engine, "C");
    format!(
        "SELECT C.TABLE_SCHEMA, C.TABLE_NAME, T.TABLE_TYPE, C.COLUMN_NAME, C.DATA_TYPE, \
         C.IS_NULLABLE, CASE WHEN EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS TC \
         JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE K ON K.CONSTRAINT_NAME = TC.CONSTRAINT_NAME \
         AND K.TABLE_SCHEMA = TC.TABLE_SCHEMA AND K.TABLE_NAME = TC.TABLE_NAME \
         WHERE TC.CONSTRAINT_TYPE = 'PRIMARY KEY' AND TC.TABLE_SCHEMA = C.TABLE_SCHEMA \
         AND TC.TABLE_NAME = C.TABLE_NAME AND K.COLUMN_NAME = C.COLUMN_NAME) THEN 1 ELSE 0 END, \
         CASE WHEN {generated} THEN 1 ELSE 0 END \
         FROM INFORMATION_SCHEMA.COLUMNS C JOIN INFORMATION_SCHEMA.TABLES T \
         ON T.TABLE_SCHEMA = C.TABLE_SCHEMA AND T.TABLE_NAME = C.TABLE_NAME \
         WHERE {scope} \
         ORDER BY C.TABLE_SCHEMA, C.TABLE_NAME, C.ORDINAL_POSITION"
    )
}

fn databases_sql(engine: Engine) -> Option<String> {
    let sql = match engine {
        Engine::Sqlite => return None,
        Engine::Postgres => "SELECT datname, datname = current_database() FROM pg_database \
            WHERE datallowconn AND NOT datistemplate AND has_database_privilege(datname, 'CONNECT') \
            ORDER BY datname"
            .to_owned(),
        Engine::Mysql | Engine::Mariadb => format!(
            "SELECT SCHEMA_NAME, SCHEMA_NAME = DATABASE() FROM INFORMATION_SCHEMA.SCHEMATA \
             WHERE SCHEMA_NAME NOT IN ({MYSQL_HIDDEN}) ORDER BY SCHEMA_NAME"
        ),
        Engine::Mssql => "SELECT name, CASE WHEN name = DB_NAME() THEN 1 ELSE 0 END \
            FROM sys.databases WHERE HAS_DBACCESS(name) = 1 AND state = 0 \
            AND (database_id > 4 OR name = DB_NAME()) ORDER BY name"
            .to_owned(),
    };
    Some(sql)
}

fn database_list(collected: Collected) -> DatabaseList {
    let mut list = DatabaseList::default();
    for row in collected.into_first_rows() {
        let Ok([name, current]) = <[Value; 2]>::try_from(row) else {
            continue;
        };
        let name = name.text();
        if current.truthy() {
            list.current = Some(name.clone());
        }
        list.names.push(name);
    }
    if let Some(current) = &list.current {
        if !list.names.contains(current) {
            list.names.push(current.clone());
        }
    }
    list.names.sort();
    list
}

fn build_tree(engine: Engine, collected: Collected) -> SchemaTree {
    let mut tree = SchemaTree::default();
    for mut row in collected.into_first_rows() {
        let column = row.split_off(row.len().min(3));
        let Ok([schema, table, kind]) = <[Value; 3]>::try_from(row) else {
            continue;
        };
        let (schema, table) = (schema.text(), table.text());
        if tree.schemas.last().is_none_or(|s| s.name != schema) {
            tree.schemas.push(SchemaNode::named(schema));
        }
        let Some(node) = tree.schemas.last_mut() else {
            continue;
        };
        if node.tables.last().is_none_or(|t| t.name != table) {
            let kind = if kind.text().to_ascii_uppercase().contains("VIEW") {
                TableKind::View
            } else {
                TableKind::Table
            };
            node.tables.push(TableNode {
                name: table,
                kind,
                columns: Vec::new(),
                rows: None,
            });
        }
        let Ok([col, ty, null, pk, generated]) = <[Value; 5]>::try_from(column) else {
            continue;
        };
        if let Some(t) = node.tables.last_mut() {
            let type_name = ty.text();
            t.columns.push(ColumnNode {
                name: col.text(),
                comparable: edit::comparable(engine, &type_name),
                type_name,
                nullable: null.truthy(),
                primary_key: pk.truthy(),
                generated: generated.truthy(),
            });
        }
    }
    tree
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn row(cells: [&str; 8]) -> Vec<Value> {
        cells.iter().map(|c| Value::Text((*c).to_owned())).collect()
    }

    #[test]
    fn databases_sql_filters_by_access() {
        let pg = databases_sql(Engine::Postgres).unwrap();
        assert!(pg.contains("has_database_privilege(datname, 'CONNECT')"));
        assert!(pg.contains("NOT datistemplate"));
        let ms = databases_sql(Engine::Mssql).unwrap();
        assert!(ms.contains("HAS_DBACCESS(name) = 1") && ms.contains("database_id > 4"));
        assert!(databases_sql(Engine::Sqlite).is_none());
    }

    #[test]
    fn database_list_marks_current_and_sorts() {
        let row = |name: &str, current: bool| vec![Value::Text(name.into()), Value::Bool(current)];
        let collected = Collected {
            results: vec![(Vec::new(), vec![row("b", false), row("a", true)])],
        };
        let list = database_list(collected);
        assert_eq!(list.current.as_deref(), Some("a"));
        assert_eq!(list.names, ["a", "b"]);
    }

    #[test]
    fn tree_groups_consecutive_rows() {
        let rows = vec![
            row(["public", "users", "TABLE", "id", "int4", "NO", "1", "1"]),
            row(["public", "users", "TABLE", "name", "text", "YES", "0", "0"]),
            row(["public", "users", "TABLE", "score", "real", "YES", "0", "0"]),
            row(["public", "v", "VIEW", "id", "int4", "YES", "0", "0"]),
            row(["audit", "log", "TABLE", "at", "timestamptz", "NO", "0", "0"]),
        ];
        let collected = Collected {
            results: vec![(Vec::new(), rows)],
        };
        let tree = build_tree(Engine::Postgres, collected);
        assert_eq!(tree.schemas.len(), 2);
        let users = &tree.schemas[0].tables[0];
        assert_eq!(users.kind, TableKind::Table);
        assert!(users.columns[0].primary_key && !users.columns[0].nullable);
        assert!(users.columns[1].nullable && !users.columns[1].primary_key);
        assert!(users.columns[0].generated && !users.columns[1].generated);
        assert!(users.columns[1].comparable && !users.columns[2].comparable);
        assert_eq!(tree.schemas[0].tables[1].kind, TableKind::View);
        assert_eq!(tree.schemas[1].tables[0].columns[0].name, "at");
    }

    #[test]
    fn mariadb_sequences_stay_out_of_the_tables() {
        assert!(schema_sql(Engine::Mariadb).contains("TABLE_TYPE <> 'SEQUENCE'"));
        assert!(schema_sql(Engine::Mysql).contains("C.TABLE_SCHEMA = DATABASE()"));
        assert!(names_sql(Engine::Mariadb).contains("T.TABLE_TYPE <> 'SEQUENCE'"));
        assert!(names_sql(Engine::Mysql).contains("T.TABLE_SCHEMA = DATABASE()"));
        let mssql = names_sql(Engine::Mssql);
        assert!(mssql.contains("T.TABLE_SCHEMA NOT IN ('INFORMATION_SCHEMA', 'sys')"));
        assert!(names_sql(Engine::Sqlite).contains("NOT LIKE 'sqlite_%'"));
    }

    #[test]
    fn names_build_tables_without_columns() {
        let name = |cells: [&str; 3]| -> Vec<Value> {
            cells.iter().map(|c| Value::Text((*c).to_owned())).collect()
        };
        let rows = vec![
            name(["public", "orders", "BASE TABLE"]),
            name(["public", "recent", "VIEW"]),
        ];
        let collected = Collected {
            results: vec![(Vec::new(), rows)],
        };
        let tree = build_tree(Engine::Postgres, collected);
        let tables = &tree.schemas[0].tables;
        assert_eq!(tables.len(), 2);
        assert!(tables
            .iter()
            .all(|t| t.columns.is_empty() && t.rows.is_none()));
        assert_eq!(tables[0].kind, TableKind::Table);
        assert_eq!(tables[1].kind, TableKind::View);
    }

    #[test]
    fn out_truncates_and_batches() {
        let mut sink = Collected::default();
        let opts = ExecOptions::rows(3, 2);
        let mut out = Out::new(&mut sink, opts);
        out.begin(Vec::new());
        let accepted = (0..5).filter(|i| out.push(|| vec![Value::Int(*i)])).count();
        let summary = out.finish(Instant::now());
        assert_eq!(accepted, 3);
        assert!(summary.truncated);
        assert_eq!(sink.results[0].1.len(), 3);
    }

    #[tokio::test]
    async fn gate_reports_requested_cancel_even_on_success() {
        let gate = Gate::default();
        let work = async {
            gate.request();
            Ok(())
        };
        let result = gate.run(work).await;
        assert_eq!(result.unwrap_err().kind, DbErrorKind::Cancelled);
        assert!(gate.run(async { Ok(()) }).await.is_ok());
        gate.close();
        let closed = gate.run(async { Ok(()) }).await.unwrap_err();
        assert_eq!(closed.kind, DbErrorKind::Closed);
    }

    #[derive(Default)]
    pub(crate) struct Script {
        pub(crate) log: Vec<String>,
        pub(crate) fails: Option<DbErrorKind>,
        pub(crate) open: bool,
        pub(crate) failed: bool,
        /// Column-type lookups find no table.
        pub(crate) no_columns: bool,
        pub(crate) affected: u64,
        /// One row per answered query; a bound query's cells split at `|`, `NULL` read as null.
        pub(crate) answers: Vec<(&'static str, &'static str)>,
        /// Statements that fail once each time they are listed.
        pub(crate) failing: Vec<&'static str>,
    }

    #[async_trait::async_trait]
    impl Driver for Script {
        async fn run(&mut self, sql: &str, out: &mut Out<'_>) -> Result<(), DbError> {
            self.log.push(sql.to_owned());
            if matches!(sql, "COMMIT" | "ROLLBACK") {
                (self.open, self.failed) = (false, false);
            }
            if let Some(&(_, answer)) = self.answers.iter().find(|(q, _)| *q == sql) {
                out.begin(Vec::new());
                out.push(|| vec![Value::Text(answer.into())]);
            }
            if let Some(at) = self.failing.iter().position(|f| *f == sql) {
                self.failing.remove(at);
                return Err(DbError::cancelled());
            }
            match self.fails.filter(|_| sql.ends_with('q')) {
                Some(kind) => Err(DbError::new(kind, "boom")),
                None => Ok(()),
            }
        }

        async fn in_transaction(&mut self) -> Result<TxStatus, DbError> {
            self.log.push("probe".to_owned());
            Ok(if self.failed {
                TxStatus::Failed
            } else {
                self.open.into()
            })
        }

        async fn bound(
            &mut self,
            sql: &str,
            _: &[Option<String>],
            out: &mut Out<'_>,
        ) -> Result<(), DbError> {
            let cell = |c: &&str| match *c {
                "NULL" => Value::Null,
                text => Value::Text(text.into()),
            };
            let answer = |cells: &[&str]| cells.iter().map(cell).collect();
            let types = [
                "pragma_table_xinfo",
                "pg_attribute",
                "INFORMATION_SCHEMA.COLUMNS",
            ];
            if !self.no_columns && types.iter().any(|t| sql.contains(t)) {
                out.begin(Vec::new());
                out.push(|| answer(&["id", "INTEGER"]));
            } else if sql == "SELECT 'main'" {
                out.begin(Vec::new());
                out.push(|| answer(&["main"]));
            } else if let Some(&(_, given)) = self.answers.iter().find(|(q, _)| *q == sql) {
                out.begin(Vec::new());
                out.push(|| answer(&given.split('|').collect::<Vec<_>>()));
            } else {
                self.log.push(sql.to_owned());
                out.affected(self.affected);
            }
            Ok(())
        }

        async fn close(self) {}
    }

    const EXEC: ExecOptions = ExecOptions::rows(1, 1);

    async fn guarded(driver: &mut Script) -> Result<(), DbError> {
        let mut sink = Collected::default();
        let mut out = Out::new(&mut sink, EXEC);
        let guard = Tx {
            begin: "begin",
            commit: "rollback",
            rollback: "rollback",
            restore: None,
            refuse_open: true,
        };
        guarded!(driver, Some(Guard::Tx(guard)), driver.run("q", &mut out))
    }

    #[test]
    fn pages_after_the_last_key_unless_it_cant_travel_as_text() {
        let col = |name: &str| Column {
            name: name.into(),
            type_name: String::new(),
        };
        let columns = [col("note"), col("id"), col("line")];
        let key = ["id".to_owned(), "line".to_owned()];
        let row = [Value::Null, Value::Int(7), Value::Text("a".into())];
        let expected = vec![Some("7".to_owned()), Some("a".to_owned())];
        assert_eq!(last_key(&columns, &row, &key), Some(expected));
        let clipped = [Value::Null, Value::Int(7), Value::bytes(&[1; 100])];
        assert_eq!(last_key(&columns, &clipped, &key), None);
        let missing = ["gone".to_owned()];
        assert_eq!(last_key(&columns, &row, &missing), None);
    }

    #[test]
    fn counts_read_ints_text_and_floats() {
        assert_eq!(count_value(Some(Value::Int(12))), Some(12));
        assert_eq!(count_value(Some(Value::Int(-1))), None);
        assert_eq!(count_value(Some(Value::Text("99".into()))), Some(99));
        assert_eq!(count_value(Some(Value::Float(2.0e6))), Some(2_000_000));
        assert_eq!(count_value(Some(Value::Null)), None);
        assert_eq!(count_value(None), None);
    }

    #[test]
    fn only_a_broken_connection_fails_a_catalog_read() {
        for kind in [DbErrorKind::Other, DbErrorKind::Auth, DbErrorKind::Syntax] {
            let refused = settled::<()>(Err(DbError::new(kind, "no")));
            assert!(refused.unwrap().is_err(), "{kind:?}");
        }
        for kind in [
            DbErrorKind::Network,
            DbErrorKind::Closed,
            DbErrorKind::Timeout,
        ] {
            assert!(
                settled::<()>(Err(DbError::new(kind, "lost"))).is_err(),
                "{kind:?}"
            );
        }
    }

    #[tokio::test]
    async fn read_only_runs_roll_back_after_a_failure() {
        let mut driver = Script {
            fails: Some(DbErrorKind::Other),
            ..Script::default()
        };
        assert!(guarded(&mut driver).await.is_err());
        assert_eq!(driver.log, ["probe", "begin", "q", "rollback"]);
    }

    #[tokio::test]
    async fn read_only_runs_refuse_an_open_transaction() {
        let mut driver = Script {
            open: true,
            ..Script::default()
        };
        let refused = guarded(&mut driver).await.unwrap_err();
        assert!(refused.message.contains("open transaction"));
        assert_eq!(driver.log, ["probe"]);
    }

    fn delete_row(id: &str) -> (EditTarget, RowChange) {
        let target = EditTarget {
            schema: "main".into(),
            table: "t".into(),
            primary_key: vec!["id".into()],
        };
        let change = RowChange {
            kind: crate::ChangeKind::Delete,
            key: [("id".to_owned(), Some(id.to_owned()))].into(),
            values: Default::default(),
            original: Default::default(),
            kinds: Default::default(),
        };
        (target, change)
    }

    #[tokio::test]
    async fn a_change_that_hits_no_row_rolls_every_change_back() {
        let (target, change) = delete_row("1");
        let changes = [change];
        let mut conn = scripted(crate::sqlite::test_options(None, false), Script::default());
        let err = conn
            .apply_changes(&target, &changes, false)
            .await
            .unwrap_err();
        assert_eq!(err.kind, DbErrorKind::Conflict);
        assert_eq!(err.row.as_deref(), Some("id = 1"));
        let delete = "DELETE FROM \"main\".\"t\" WHERE \"id\" = ?";
        let log = &conn.driver.as_ref().unwrap().log;
        assert_eq!(log, &["probe", "BEGIN", delete, "ROLLBACK", "probe"]);

        let script = conn.driver.as_mut().unwrap();
        script.affected = 1;
        script.log.clear();
        assert_eq!(
            conn.apply_changes(&target, &changes, false).await.unwrap(),
            1
        );
        let log = &conn.driver.as_ref().unwrap().log;
        assert_eq!(log, &["probe", "BEGIN", delete, "COMMIT", "probe"]);
        assert_eq!(conn.transaction(), TxState::default());
    }

    fn scripted(opts: ConnectOptions, driver: Script) -> Conn<Script> {
        let gate = Gate::default();
        Conn::new(&opts, driver, gate.clone(), Canceller::closing(gate))
    }

    fn scripted_on(engine: Engine, driver: Script) -> Conn<Script> {
        let opts = ConnectOptions {
            engine,
            ..crate::sqlite::test_options(None, false)
        };
        scripted(opts, driver)
    }

    #[tokio::test]
    async fn an_unqualified_source_gets_the_schema_the_session_resolves() {
        let mut conn = scripted(crate::sqlite::test_options(None, false), Script::default());
        let source = conn.edit_source("SELECT * FROM t").await.unwrap().unwrap();
        assert_eq!(
            (source.schema.as_deref(), source.table.as_str()),
            (Some("main"), "t")
        );
        assert!(conn.edit_source("SELECT 1").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn a_read_only_session_refuses_changes_but_previews_them() {
        let (target, change) = delete_row("1");
        let mut conn = scripted(crate::sqlite::test_options(None, true), Script::default());
        let changes = [change];
        let refused = conn.apply_changes(&target, &changes, false).await;
        assert_eq!(refused.unwrap_err().kind, DbErrorKind::ReadOnly);
        let preview = conn.preview_changes(&target, &changes).await.unwrap();
        assert_eq!(preview, ["DELETE FROM \"main\".\"t\" WHERE \"id\" = '1'"]);
        assert!(conn.driver.as_ref().unwrap().log.is_empty());
    }

    #[tokio::test]
    async fn mysql_plans_a_read_read_only_and_a_write_only_where_it_may_roll_back() {
        let explain = ExecOptions {
            explain: true,
            ..EXEC
        };
        let open = |read_only| {
            let opts = ConnectOptions {
                engine: Engine::Mysql,
                ..crate::sqlite::test_options(None, read_only)
            };
            scripted(opts, Script::default())
        };
        let mut sink = Collected::default();
        let mut conn = open(false);
        for sql in ["SELECT 1", "DELETE FROM t"] {
            conn.execute(sql, &explain, &mut sink).await.unwrap();
        }
        let expected = [
            "probe",
            "START TRANSACTION READ ONLY",
            "EXPLAIN SELECT 1",
            "ROLLBACK",
            "probe",
            "START TRANSACTION",
            "EXPLAIN DELETE FROM t",
            "ROLLBACK",
        ];
        assert_eq!(conn.driver.as_ref().unwrap().log, expected);
        let forced = ExecOptions {
            read_only: true,
            ..explain
        };
        let mut guarded = open(true);
        for (target, opts) in [(&mut conn, forced), (&mut guarded, explain)] {
            let refused = target.execute("DELETE FROM t", &opts, &mut sink).await;
            assert_eq!(refused.unwrap_err().kind, DbErrorKind::ReadOnly);
        }
    }

    #[tokio::test]
    async fn a_plan_inside_an_open_transaction_runs_in_a_step() {
        let explain = ExecOptions {
            explain: true,
            ..EXEC
        };
        let driver = Script {
            open: true,
            ..Script::default()
        };
        let mut conn = scripted_on(Engine::Postgres, driver);
        conn.tx.open = true;
        let mut sink = Collected::default();
        conn.execute("DELETE FROM t", &explain, &mut sink)
            .await
            .unwrap();
        let expected = [
            "SAVEPOINT voltius_step",
            "EXPLAIN DELETE FROM t",
            "RELEASE SAVEPOINT voltius_step",
        ];
        assert_eq!(conn.driver.as_ref().unwrap().log, expected);
    }

    #[tokio::test]
    async fn read_only_refuses_a_filter_that_writes() {
        let mut conn = scripted(crate::sqlite::test_options(None, true), Script::default());
        let mut req = RowsRequest {
            table: TableRef {
                schema: "main".into(),
                table: "t".into(),
                qualify: true,
            },
            primary_key: vec!["id".into()],
            sort: None,
            after: None,
            offset: 0,
            limit: 10,
            filter: RowFilter {
                conditions: Vec::new(),
                where_text: "id IN (DELETE FROM t RETURNING id)".into(),
            },
        };
        let rows = conn.table_rows(&req).await.unwrap_err();
        assert_eq!(rows.kind, DbErrorKind::ReadOnly);
        let count = conn.table_count(&req.table, &req.filter, true).await;
        assert_eq!(count.unwrap_err().kind, DbErrorKind::ReadOnly);
        let estimate = conn.table_count(&req.table, &req.filter, false).await;
        assert_eq!(estimate.unwrap(), None);
        let log = &conn.driver.as_ref().unwrap().log;
        assert!(log.iter().all(|sql| !sql.contains("DELETE")), "{log:?}");

        req.filter.where_text = "id > 0".into();
        conn.table_rows(&req).await.unwrap();
        let log = &conn.driver.as_ref().unwrap().log;
        assert!(log.iter().any(|sql| sql.contains("(id > 0)")), "{log:?}");
    }

    const NAMESPACE: &str = "SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $1";
    const PATH: &str = "\"$user\", public";
    const PUT_BACK: &str =
        "SELECT pg_catalog.set_config('search_path', '\"$user\", public', false)";

    async fn described_with(failing: Vec<&'static str>) -> (Conn<Script>, Result<(), DbError>) {
        let driver = Script {
            answers: vec![(NAMESPACE, "1"), ("SHOW search_path", PATH)],
            failing,
            ..Script::default()
        };
        let mut conn = scripted_on(Engine::Postgres, driver);
        let cancel = AtomicBool::new(false);
        let mut ignore = |_: usize| {};
        let described = conn.describe_schema("public", &[], &cancel, &mut ignore);
        let result = described.await.map(drop);
        (conn, result)
    }

    #[tokio::test]
    async fn the_search_path_is_put_back_after_a_cancelled_attempt() {
        let (conn, result) = described_with(vec![PUT_BACK]).await;
        result.unwrap();
        let log = &conn.driver.as_ref().unwrap().log;
        let pinned = "SELECT pg_catalog.set_config('search_path', 'pg_catalog', false)";
        assert_eq!(
            log.iter().filter(|s| s.as_str() == pinned).count(),
            1,
            "{log:?}"
        );
        assert_eq!(
            log.iter().filter(|s| s.as_str() == PUT_BACK).count(),
            2,
            "{log:?}"
        );
    }

    #[tokio::test]
    async fn a_search_path_that_cannot_be_put_back_closes_the_session() {
        let (mut conn, result) = described_with(vec![PUT_BACK, PUT_BACK]).await;
        assert_eq!(result.unwrap_err().kind, DbErrorKind::Closed);
        assert!(conn.driver.is_none());
        let mut sink = Collected::default();
        let after = conn.execute("SELECT 1", &EXEC, &mut sink).await;
        assert_eq!(after.unwrap_err().kind, DbErrorKind::Closed);
    }

    fn conn_on(engine: Engine, read_only: bool) -> Conn<Script> {
        let mut conn = scripted_on(engine, Script::default());
        conn.read_only = read_only;
        conn
    }

    fn end_target(id: i64) -> EndTarget {
        EndTarget {
            id,
            started: None,
            user: None,
            host: None,
        }
    }

    #[tokio::test]
    async fn a_read_only_host_lists_activity_but_ends_nothing() {
        let mut conn = conn_on(Engine::Postgres, true).with_backend_id(Some(7));
        assert_eq!(conn.backend_id(), Some(7));
        for mode in [EndMode::Cancel, EndMode::Terminate] {
            let refused = conn.end_session(&end_target(42), mode).await.unwrap_err();
            assert_eq!(refused.kind, DbErrorKind::ReadOnly);
        }
        assert!(conn.driver.as_ref().unwrap().log.is_empty());
        conn.server_activity().await.unwrap();
        let log = &conn.driver.as_ref().unwrap().log;
        assert_eq!(
            log.first().map(String::as_str),
            Some("BEGIN TRANSACTION READ ONLY")
        );
        assert_eq!(log.last().map(String::as_str), Some("ROLLBACK"));
    }

    #[tokio::test]
    async fn a_session_never_ends_itself() {
        let mut conn = conn_on(Engine::Postgres, false).with_backend_id(Some(42));
        let refused = conn.end_session(&end_target(42), EndMode::Terminate).await;
        assert_eq!(refused.unwrap_err().kind, DbErrorKind::Other);
        assert!(conn.driver.as_ref().unwrap().log.is_empty());
    }

    #[tokio::test]
    async fn sqlite_has_no_server_activity() {
        let mut conn = conn_on(Engine::Sqlite, false);
        assert_eq!(conn.backend_id(), None);
        let activity = conn.server_activity().await.unwrap_err();
        assert_eq!(activity.kind, DbErrorKind::Unsupported);
        let ended = conn.end_session(&end_target(1), EndMode::Cancel).await;
        assert_eq!(ended.unwrap_err().kind, DbErrorKind::Unsupported);
        assert!(conn.driver.as_ref().unwrap().log.is_empty());
    }

    fn drop_principal(name: &str, host: Option<&str>) -> PrincipalChange {
        let id = PrincipalId {
            name: name.into(),
            host: host.map(Into::into),
        };
        PrincipalChange::Drop {
            id,
            principal: PrincipalKind::User,
        }
    }

    fn identified(engine: Engine, answer: (&'static str, &'static str)) -> Conn<Script> {
        let driver = Script {
            answers: vec![answer],
            ..Script::default()
        };
        scripted_on(engine, driver)
    }

    const PG_IDENTITY: (&str, &str) = ("SELECT current_user::text", "alice");
    const MYSQL_IDENTITY: (&str, &str) = ("SELECT CURRENT_USER()", "root@%");

    #[tokio::test]
    async fn a_read_only_host_previews_principal_changes_but_makes_none() {
        let mut conn = conn_on(Engine::Postgres, true);
        let change = drop_principal("bob", None);
        let refused = conn.change_principal(&change).await.unwrap_err();
        assert_eq!(refused.kind, DbErrorKind::ReadOnly);
        assert!(conn.driver.as_ref().unwrap().log.is_empty());
        let preview = conn.principal_statements(&change).await.unwrap();
        assert_eq!(preview, ["DROP ROLE \"bob\""]);
    }

    #[tokio::test]
    async fn sqlite_has_no_principals() {
        let mut conn = conn_on(Engine::Sqlite, false);
        let listed = conn.principals().await.unwrap_err();
        assert_eq!(listed.kind, DbErrorKind::Unsupported);
        let id = PrincipalId {
            name: "u".into(),
            host: None,
        };
        let grants = conn.principal_grants(&id, PrincipalKind::User).await;
        let grants = grants.unwrap_err();
        assert_eq!(grants.kind, DbErrorKind::Unsupported);
        let changed = conn.change_principal(&drop_principal("u", None)).await;
        assert_eq!(changed.unwrap_err().kind, DbErrorKind::Unsupported);
        assert!(conn.driver.as_ref().unwrap().log.is_empty());
    }

    #[tokio::test]
    async fn the_connected_account_is_refused_before_any_change_runs() {
        let mut conn = identified(Engine::Postgres, PG_IDENTITY);
        let refused = conn.change_principal(&drop_principal("alice", None)).await;
        assert_eq!(refused.unwrap_err().kind, DbErrorKind::Other);
        let mut mysql = identified(Engine::Mysql, MYSQL_IDENTITY);
        let lock = PrincipalChange::SetLogin {
            id: PrincipalId {
                name: "root".into(),
                host: Some("%".into()),
            },
            principal: PrincipalKind::User,
            enabled: false,
        };
        assert!(mysql.change_principal(&lock).await.is_err());
        for log in [
            &conn.driver.as_ref().unwrap().log,
            &mysql.driver.as_ref().unwrap().log,
        ] {
            assert!(log.is_empty(), "{log:?}");
        }
    }

    #[tokio::test]
    async fn a_postgres_change_runs_in_its_own_transaction() {
        let mut conn = identified(Engine::Postgres, PG_IDENTITY);
        conn.change_principal(&drop_principal("bob", None))
            .await
            .unwrap();
        let log = &conn.driver.as_ref().unwrap().log;
        assert_eq!(log, &["probe", "BEGIN", "DROP ROLE \"bob\"", "COMMIT"]);
    }

    #[tokio::test]
    async fn a_mysql_change_is_one_statement_and_never_commits_the_users_transaction() {
        let mut conn = identified(Engine::Mysql, MYSQL_IDENTITY);
        let change = drop_principal("u@h", Some("%"));
        conn.change_principal(&change).await.unwrap();
        let log = &conn.driver.as_ref().unwrap().log;
        assert_eq!(log, &["probe", "DROP USER 'u@h'@'%'"]);

        let open = Script {
            answers: vec![MYSQL_IDENTITY],
            open: true,
            ..Script::default()
        };
        let mut conn = scripted_on(Engine::Mysql, open);
        let refused = conn.change_principal(&change).await.unwrap_err();
        assert!(refused.message.contains("open transaction"), "{refused:?}");
        assert_eq!(conn.driver.as_ref().unwrap().log, ["probe"]);
    }

    #[tokio::test]
    async fn transport_failure_closes_the_session() {
        let driver = Script {
            fails: Some(DbErrorKind::Network),
            ..Script::default()
        };
        let mut conn = scripted(crate::sqlite::test_options(None, false), driver);
        let mut sink = Collected::default();
        for _ in 0..2 {
            let err = conn.execute("q", &EXEC, &mut sink).await.unwrap_err();
            assert_eq!(err.kind, DbErrorKind::Closed);
        }
    }

    const AUTO: ExecOptions = ExecOptions {
        origin: Origin::User { manual: false },
        ..EXEC
    };
    const MANUAL: ExecOptions = ExecOptions {
        origin: Origin::User { manual: true },
        ..EXEC
    };
    const INSERT: &str = "INSERT INTO t VALUES (1)";

    async fn run(session: &mut dyn Session, sql: &str, opts: ExecOptions) -> Result<(), DbError> {
        let mut sink = Collected::default();
        session.execute(sql, &opts, &mut sink).await.map(drop)
    }

    async fn with_table() -> Box<dyn Session> {
        let mut opts = crate::sqlite::test_options(None, false);
        opts.sqlite_path = Some(":memory:".into());
        let mut session = crate::connect(opts, crate::Transport::Tcp).await.unwrap();
        run(&mut *session, "CREATE TABLE t(id INTEGER)", AUTO)
            .await
            .unwrap();
        session
    }

    async fn count(session: &mut dyn Session) -> Value {
        let mut sink = Collected::default();
        let counted = session.execute("SELECT count(*) FROM t", &EXEC, &mut sink);
        counted.await.unwrap();
        sink.into_first_rows().remove(0).remove(0)
    }

    #[tokio::test]
    async fn manual_statement_opens_a_transaction_and_counts() {
        let mut session = with_table().await;
        assert_eq!(session.transaction(), TxState::default());
        for _ in 0..2 {
            run(&mut *session, INSERT, MANUAL).await.unwrap();
        }
        assert_eq!(session.transaction(), open(2));
    }

    async fn ended_manual_insert(commit: bool) -> Value {
        let mut session = with_table().await;
        run(&mut *session, INSERT, MANUAL).await.unwrap();
        let ended = session.end_transaction(commit).await.unwrap();
        assert_eq!(ended, TxState::default());
        assert_eq!(session.transaction(), TxState::default());
        count(&mut *session).await
    }

    #[tokio::test]
    async fn rollback_undoes_manual_work() {
        assert_eq!(ended_manual_insert(false).await, Value::Int(0));
    }

    #[tokio::test]
    async fn commit_keeps_manual_work() {
        assert_eq!(ended_manual_insert(true).await, Value::Int(1));
    }

    #[tokio::test]
    async fn a_failed_statement_that_opened_the_transaction_rolls_it_back() {
        let mut session = with_table().await;
        let failed = run(&mut *session, "INSERT INTO missing VALUES (1)", MANUAL).await;
        assert!(failed.is_err());
        assert!(!session.transaction().open);
        run(&mut *session, "BEGIN", AUTO).await.unwrap();
        assert!(
            session.transaction().open,
            "the failed run left its BEGIN open"
        );
    }

    #[tokio::test]
    async fn sql_begin_is_tracked_in_auto_mode() {
        let mut session = with_table().await;
        run(&mut *session, "BEGIN", AUTO).await.unwrap();
        assert_eq!(session.transaction(), open(0));
        run(&mut *session, INSERT, AUTO).await.unwrap();
        assert_eq!(session.transaction(), open(1));
        run(&mut *session, "COMMIT", AUTO).await.unwrap();
        assert_eq!(session.transaction(), TxState::default());
        assert_eq!(count(&mut *session).await, Value::Int(1));
    }

    #[tokio::test]
    async fn a_typed_begin_in_manual_mode_is_not_doubled() {
        let mut session = with_table().await;
        run(&mut *session, "BEGIN", MANUAL).await.unwrap();
        assert_eq!(session.transaction(), open(0));
        run(&mut *session, "COMMIT", MANUAL).await.unwrap();
        assert_eq!(session.transaction(), TxState::default());
    }

    #[tokio::test]
    async fn generated_reads_do_not_open_or_count() {
        let mut session = with_table().await;
        run(&mut *session, "SELECT 1", EXEC).await.unwrap();
        assert_eq!(session.transaction(), TxState::default());
        run(&mut *session, "BEGIN", AUTO).await.unwrap();
        run(&mut *session, INSERT, AUTO).await.unwrap();
        let before = session.transaction();
        run(&mut *session, "SELECT 1", EXEC).await.unwrap();
        assert_eq!(session.transaction(), before);
        assert_eq!(before.statements, 1);
    }

    fn open(statements: u32) -> TxState {
        TxState {
            open: true,
            statements,
            failed: false,
        }
    }

    #[tokio::test]
    async fn changes_join_an_open_user_transaction() {
        let mut session = with_table().await;
        run(&mut *session, INSERT, AUTO).await.unwrap();
        run(&mut *session, "BEGIN", AUTO).await.unwrap();
        let (target, change) = delete_row("1");
        let applied = session.apply_changes(&target, &[change], false).await;
        assert_eq!(applied.unwrap(), 1);
        assert_eq!(session.transaction(), open(1));
        assert_eq!(count(&mut *session).await, Value::Int(0));
        session.end_transaction(false).await.unwrap();
        assert_eq!(count(&mut *session).await, Value::Int(1));
    }

    #[tokio::test]
    async fn a_conflict_in_a_transaction_undoes_only_the_changes() {
        let mut session = with_table().await;
        run(&mut *session, "INSERT INTO t VALUES (2)", MANUAL)
            .await
            .unwrap();
        let (target, second) = delete_row("2");
        let (_, missing) = delete_row("1");
        let changes = [second, missing];
        let failed = session.apply_changes(&target, &changes, false);
        let conflict = failed.await.unwrap_err();
        assert_eq!(conflict.kind, DbErrorKind::Conflict);
        assert_eq!(conflict.row.as_deref(), Some("id = 1"));
        assert_eq!(session.transaction(), open(1));
        assert_eq!(count(&mut *session).await, Value::Int(1));
    }

    #[tokio::test]
    async fn manual_apply_opens_a_transaction() {
        let mut session = with_table().await;
        run(&mut *session, INSERT, AUTO).await.unwrap();
        assert_eq!(session.transaction(), TxState::default());
        let (target, change) = delete_row("1");
        let applied = session.apply_changes(&target, &[change], true).await;
        assert_eq!(applied.unwrap(), 1);
        assert_eq!(session.transaction(), open(1));
        session.end_transaction(false).await.unwrap();
        assert_eq!(count(&mut *session).await, Value::Int(1));
    }

    #[tokio::test]
    async fn changes_in_an_open_transaction_undo_to_a_savepoint_on_every_engine() {
        let (target, change) = delete_row("1");
        let released = [
            "SAVEPOINT voltius_step",
            "ROLLBACK TO SAVEPOINT voltius_step",
            "RELEASE SAVEPOINT voltius_step",
            "probe",
        ];
        let mssql = [
            "SAVE TRANSACTION voltius_step",
            "ROLLBACK TRANSACTION voltius_step",
            "probe",
        ];
        let cases: [(Engine, &[&str]); 4] = [
            (Engine::Mssql, &mssql),
            (Engine::Mysql, &released),
            (Engine::Postgres, &released),
            (Engine::Sqlite, &released),
        ];
        for (engine, expected) in cases {
            let driver = Script {
                open: true,
                ..Script::default()
            };
            let mut conn = scripted_on(engine, driver);
            conn.tx = open(1);
            let failed = conn
                .apply_changes(&target, std::slice::from_ref(&change), false)
                .await;
            assert_eq!(
                failed.unwrap_err().kind,
                DbErrorKind::Conflict,
                "{engine:?}"
            );
            let mut log = conn.driver.take().unwrap().log;
            assert!(log.remove(1).starts_with("DELETE FROM"), "{engine:?}");
            assert_eq!(log, expected, "{engine:?}");
            assert_eq!(conn.transaction(), open(1), "{engine:?}");
        }
    }

    #[tokio::test]
    async fn postgres_steps_run_under_a_savepoint_while_open() {
        let driver = Script {
            fails: Some(DbErrorKind::Other),
            open: true,
            ..Script::default()
        };
        let mut conn = scripted_on(Engine::Postgres, driver);
        conn.tx = open(1);
        let mut sink = Collected::default();
        assert!(conn.execute("q", &MANUAL, &mut sink).await.is_err());
        let log = &conn.driver.as_ref().unwrap().log;
        let failed = [
            "SAVEPOINT voltius_step",
            "q",
            "ROLLBACK TO SAVEPOINT voltius_step",
            "RELEASE SAVEPOINT voltius_step",
            "probe",
        ];
        assert_eq!(log, &failed);
        assert_eq!(conn.transaction(), open(1));

        let script = conn.driver.as_mut().unwrap();
        script.fails = None;
        script.log.clear();
        conn.execute("q", &MANUAL, &mut sink).await.unwrap();
        conn.databases().await.unwrap();
        let listed = databases_sql(Engine::Postgres).unwrap();
        let log = &conn.driver.as_ref().unwrap().log;
        let kept = [
            "SAVEPOINT voltius_step",
            "q",
            "RELEASE SAVEPOINT voltius_step",
            "probe",
            "SAVEPOINT voltius_step",
            listed.as_str(),
            "RELEASE SAVEPOINT voltius_step",
        ];
        assert_eq!(log, &kept);
        assert_eq!(conn.transaction().statements, 2);

        let (target, change) = delete_row("1");
        let changes = [change];
        conn.driver.as_mut().unwrap().log.clear();
        conn.preview_changes(&target, &changes).await.unwrap();
        let log = &conn.driver.as_ref().unwrap().log;
        let previewed = ["SAVEPOINT voltius_step", "RELEASE SAVEPOINT voltius_step"];
        assert_eq!(log, &previewed);
    }

    #[tokio::test]
    async fn manual_mode_begins_whatever_a_server_batch_contains() {
        let batches = [
            (
                Engine::Mssql,
                "BEGIN TRANSACTION",
                "BEGIN TRY SELECT 1 END TRY BEGIN CATCH ROLLBACK TRANSACTION END CATCH",
            ),
            (
                Engine::Mssql,
                "BEGIN TRANSACTION",
                "CREATE TRIGGER g ON t AFTER INSERT AS ROLLBACK TRANSACTION",
            ),
            (Engine::Postgres, "BEGIN", "COMMIT"),
            (Engine::Mysql, "START TRANSACTION", "START TRANSACTION"),
        ];
        for (engine, begin, batch) in batches {
            let mut conn = scripted_on(engine, Script::default());
            let mut sink = Collected::default();
            conn.execute(batch, &MANUAL, &mut sink).await.unwrap();
            let log = &conn.driver.as_ref().unwrap().log;
            assert_eq!(log, &[begin, batch, "probe"], "{engine:?}");
        }
    }

    #[tokio::test]
    async fn a_failed_postgres_transaction_rolls_back_instead_of_committing() {
        let driver = Script {
            fails: Some(DbErrorKind::Other),
            open: true,
            failed: true,
            ..Script::default()
        };
        let mut conn = scripted_on(Engine::Postgres, driver);
        conn.tx = open(1);
        let mut sink = Collected::default();
        assert!(conn.execute("q", &MANUAL, &mut sink).await.is_err());
        let doomed = TxState {
            failed: true,
            ..open(1)
        };
        assert_eq!(conn.transaction(), doomed);

        conn.driver.as_mut().unwrap().log.clear();
        let refused = conn.end_transaction(true).await.unwrap_err();
        assert!(
            refused.message.contains("nothing was committed"),
            "{refused:?}"
        );
        let log = &conn.driver.as_ref().unwrap().log;
        assert_eq!(log, &["probe", "ROLLBACK", "probe"]);
        assert_eq!(conn.transaction(), TxState::default());
    }

    #[tokio::test]
    async fn a_failed_generated_read_rereads_the_transaction() {
        let driver = Script {
            fails: Some(DbErrorKind::Other),
            ..Script::default()
        };
        let mut conn = scripted_on(Engine::Mssql, driver);
        conn.tx = open(2);
        let mut sink = Collected::default();
        assert!(conn.execute("q", &EXEC, &mut sink).await.is_err());
        let log = &conn.driver.as_ref().unwrap().log;
        assert_eq!(log, &["q", "probe"]);
        assert_eq!(conn.transaction(), TxState::default());
    }

    #[tokio::test]
    async fn auto_commit_postgres_runs_skip_the_probe_unless_they_control_the_transaction() {
        let driver = Script {
            affected: 1,
            ..Script::default()
        };
        let mut conn = scripted_on(Engine::Postgres, driver);
        let mut sink = Collected::default();
        conn.execute("q", &AUTO, &mut sink).await.unwrap();
        let (target, change) = delete_row("1");
        conn.apply_changes(&target, &[change], false).await.unwrap();
        let log = &conn.driver.as_ref().unwrap().log;
        assert!(log[3].starts_with("DELETE FROM"), "{log:?}");
        assert_eq!(
            [&log[..3], &log[4..]].concat(),
            ["q", "probe", "BEGIN", "COMMIT"]
        );

        conn.driver.as_mut().unwrap().log.clear();
        conn.execute("BEGIN", &AUTO, &mut sink).await.unwrap();
        let log = &conn.driver.as_ref().unwrap().log;
        assert_eq!(log, &["BEGIN", "probe"]);
    }

    #[test]
    fn a_canceller_says_whether_it_closes_the_connection() {
        let gate = Gate::default;
        assert!(Canceller::closing(gate()).closes());
        assert!(!Canceller::requesting(gate(), || async {}).closes());
        let wait = Duration::from_secs(1);
        assert!(Canceller::out_of_band(gate(), false, wait, || async {}).closes());
        assert!(!Canceller::out_of_band(gate(), true, wait, || async {}).closes());
    }
}
