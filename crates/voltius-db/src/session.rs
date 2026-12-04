use crate::describe::{describe_table, TableDetails};
use crate::edit::{self, Built, ColumnTypes, EditTarget, Render, RowChange};
use crate::sql::{edit_source, is_read_only_statement, EditSource};
use crate::{
    Collected, Column, ColumnNode, ConnectOptions, DatabaseList, DbError, DbErrorKind, Engine,
    ExecOptions, ExecSummary, ResultSink, SchemaNode, SchemaTree, TableKind, TableNode, TableRef,
    Value,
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
    /// Databases this login can open, system ones excluded; always includes the current one.
    async fn databases(&mut self) -> Result<DatabaseList, DbError>;
    /// Runs every change in one transaction; a change that hits no row rolls them all back.
    async fn apply_changes(
        &mut self,
        target: &EditTarget,
        changes: &[RowChange],
    ) -> Result<usize, DbError>;
    async fn preview_changes(
        &mut self,
        target: &EditTarget,
        changes: &[RowChange],
    ) -> Result<Vec<String>, DbError>;
    /// The one table a plain `SELECT` reads; an unqualified name gets the schema it resolves to here.
    async fn edit_source(&mut self, sql: &str) -> Result<Option<EditSource>, DbError>;
    async fn describe_table(&mut self, table: &TableRef) -> Result<TableDetails, DbError>;
    fn canceller(&self) -> Canceller;
    async fn close(self: Box<Self>);
}

type CancelFn = dyn Fn() -> BoxFuture<'static, ()> + Send + Sync;

#[derive(Clone)]
pub struct Canceller(Arc<CancelFn>);

impl Canceller {
    pub async fn cancel(&self) {
        (self.0)().await
    }

    fn new<F, Fut>(cancel: F) -> Self
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = ()> + Send + 'static,
    {
        Self(Arc::new(move || Box::pin(cancel())))
    }

    pub(crate) fn closing(gate: Gate) -> Self {
        Self::new(move || {
            gate.close();
            std::future::ready(())
        })
    }

    pub(crate) fn requesting<F, Fut>(gate: Gate, cancel: F) -> Self
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = ()> + Send + 'static,
    {
        Self::new(move || {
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

const EVERY_ROW: ExecOptions = ExecOptions::rows(usize::MAX, 4096);

const MSSQL_ROLLBACK: &str = "IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION";

fn open_transaction() -> DbError {
    let message = "The session has an open transaction; commit or roll it back first";
    DbError::new(DbErrorKind::Other, message)
}

#[derive(Clone, Copy)]
struct Tx {
    begin: &'static str,
    commit: &'static str,
    rollback: &'static str,
    // Runs after the transaction ends when `begin`'s first value is truthy.
    restore: Option<&'static str>,
    refuse_open: bool,
}

impl Tx {
    // A read-only run commits nothing: both of its endings roll back.
    fn new(engine: Engine, read_only: bool, refuse_open: bool) -> Self {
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
                "SELECT CASE WHEN @@OPTIONS & 16384 = 0 THEN 1 ELSE 0 END; \
                 SET XACT_ABORT ON; BEGIN TRANSACTION",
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

    async fn begin<D: Driver>(self, driver: &mut D) -> Result<Option<&'static str>, DbError> {
        if self.refuse_open && driver.in_transaction().await? {
            return Err(open_transaction());
        }
        match self.restore {
            Some(restore) => Ok(driver.scalar(self.begin).await?.truthy().then_some(restore)),
            None => driver.batch(self.begin).await.map(|()| None),
        }
    }

    async fn end<D: Driver, T>(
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
        if let (Some(restore), Ok(())) = (restore, &ended) {
            ended = driver.batch(restore).await;
        }
        result.and_then(|value| ended.map(|()| value))
    }
}

async fn rolled_back<D: Driver>(
    driver: &mut D,
    transaction: Option<Tx>,
    sql: &str,
    out: &mut Out<'_>,
) -> Result<(), DbError> {
    let Some(tx) = transaction else {
        return driver.run(sql, out).await;
    };
    let restore = tx.begin(driver).await?;
    let result = driver.run(sql, out).await;
    tx.end(driver, restore, result).await
}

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

async fn column_types<D: Driver>(
    driver: &mut D,
    engine: Engine,
    target: &EditTarget,
) -> Result<ColumnTypes, DbError> {
    let sql = edit::column_types_sql(engine);
    let params = [Some(target.schema.clone()), Some(target.table.clone())];
    let (rows, _) = bound_rows(driver, sql, &params).await?;
    let types: ColumnTypes = rows
        .into_iter()
        .filter_map(|row| <[Value; 2]>::try_from(row).ok())
        .map(|[name, ty]| (name.text(), ty.text()))
        .collect();
    if types.is_empty() {
        let message = format!("Table {}.{} not found", target.schema, target.table);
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
        let (rows, affected) = bound_rows(driver, &statement.sql, &statement.params).await?;
        let counted = match rows.first().and_then(|row| row.first()) {
            Some(Value::Int(n)) => u64::try_from(*n).ok(),
            _ => affected,
        };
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

async fn edit_changes<D: Driver>(
    driver: &mut D,
    engine: Engine,
    target: &EditTarget,
    changes: &[RowChange],
    render: Render,
) -> Result<Vec<String>, DbError> {
    if render == Render::Display {
        return built_changes(driver, engine, target, changes, render).await;
    }
    let tx = Tx::new(engine, false, true);
    let restore = tx.begin(driver).await?;
    let result = built_changes(driver, engine, target, changes, render).await;
    tx.end(driver, restore, result).await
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
    Ok(found.filter(|v| *v != Value::Null).map(|v| v.text()))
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

    async fn in_transaction(&mut self) -> Result<bool, DbError>;

    async fn close(self);
}

pub(crate) struct Conn<D> {
    engine: Engine,
    read_only: bool,
    driver: Option<D>,
    gate: Gate,
    canceller: Canceller,
}

impl<D: Driver> Conn<D> {
    pub(crate) fn new(opts: &ConnectOptions, driver: D, gate: Gate, canceller: Canceller) -> Self {
        Self {
            engine: opts.engine,
            read_only: opts.read_only,
            driver: Some(driver),
            gate,
            canceller,
        }
    }

    fn driver(&mut self) -> Result<&mut D, DbError> {
        self.driver.as_mut().ok_or_else(session_closed)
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
        transaction: Option<Tx>,
    ) -> Result<ExecSummary, DbError> {
        let started = Instant::now();
        let gate = self.gate.clone();
        let mut out = Out::new(sink, opts);
        let work = rolled_back(self.driver()?, transaction, sql, &mut out);
        let result = gate.run(work).await;
        self.settle(result).map(|()| out.finish(started))
    }

    async fn edit(
        &mut self,
        target: &EditTarget,
        changes: &[RowChange],
        render: Render,
    ) -> Result<Vec<String>, DbError> {
        if render == Render::Bind && self.read_only {
            return Err(DbError::new(DbErrorKind::ReadOnly, "read-only session"));
        }
        let (engine, gate) = (self.engine, self.gate.clone());
        let work = edit_changes(self.driver()?, engine, target, changes, render);
        let result = gate.run(work).await;
        self.settle(result)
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
        let read_only = self.read_only || opts.read_only;
        if read_only && !is_read_only_statement(self.engine, sql) {
            return Err(DbError::new(DbErrorKind::ReadOnly, "read-only session"));
        }
        let run = read_only.then(|| Tx::new(self.engine, true, !self.read_only));
        self.run(sql, *opts, sink, run).await
    }

    async fn schema(&mut self) -> Result<SchemaTree, DbError> {
        let mut collected = Collected::default();
        let sql = schema_sql(self.engine);
        self.run(&sql, EVERY_ROW, &mut collected, None).await?;
        Ok(build_tree(self.engine, collected))
    }

    async fn databases(&mut self) -> Result<DatabaseList, DbError> {
        let Some(sql) = databases_sql(self.engine) else {
            return Ok(DatabaseList::default());
        };
        let mut collected = Collected::default();
        self.run(&sql, EVERY_ROW, &mut collected, None).await?;
        Ok(database_list(collected))
    }

    async fn apply_changes(
        &mut self,
        target: &EditTarget,
        changes: &[RowChange],
    ) -> Result<usize, DbError> {
        let applied = self.edit(target, changes, Render::Bind).await?;
        Ok(applied.len())
    }

    async fn preview_changes(
        &mut self,
        target: &EditTarget,
        changes: &[RowChange],
    ) -> Result<Vec<String>, DbError> {
        self.edit(target, changes, Render::Display).await
    }

    async fn edit_source(&mut self, sql: &str) -> Result<Option<EditSource>, DbError> {
        let Some(mut source) = edit_source(self.engine, sql) else {
            return Ok(None);
        };
        if source.schema.is_none() {
            let (engine, gate) = (self.engine, self.gate.clone());
            let work = lookup_schema(self.driver()?, engine, &source.table);
            let result = gate.run(work).await;
            source.schema = self.settle(result)?;
        }
        Ok(Some(source))
    }

    async fn describe_table(&mut self, table: &TableRef) -> Result<TableDetails, DbError> {
        let (engine, gate) = (self.engine, self.gate.clone());
        let work = describe_table(self.driver()?, engine, table);
        let result = gate.run(work).await;
        self.settle(result)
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

const SQLITE_SCHEMA: &str = "SELECT 'main', m.name, m.type, p.name, p.type, \
    CASE WHEN p.\"notnull\" = 0 THEN 'YES' ELSE 'NO' END, p.pk > 0, p.hidden IN (2, 3) \
    FROM sqlite_master m JOIN pragma_table_xinfo(m.name) p \
    WHERE m.type IN ('table', 'view') AND m.name NOT LIKE 'sqlite_%' AND p.hidden <> 1 \
    ORDER BY m.name, p.cid";

const MYSQL_HIDDEN: &str = "'mysql', 'information_schema', 'performance_schema', 'sys'";

fn schema_sql(engine: Engine) -> String {
    let (hidden, generated, scope) = match engine {
        Engine::Sqlite => return SQLITE_SCHEMA.to_owned(),
        Engine::Postgres => (
            "'pg_catalog', 'information_schema'",
            "C.IS_GENERATED = 'ALWAYS' OR C.IDENTITY_GENERATION = 'ALWAYS'",
            "",
        ),
        Engine::Mysql | Engine::Mariadb => (
            MYSQL_HIDDEN,
            "COALESCE(C.GENERATION_EXPRESSION, '') <> ''",
            " AND (DATABASE() IS NULL OR C.TABLE_SCHEMA = DATABASE())",
        ),
        Engine::Mssql => (
            "'INFORMATION_SCHEMA', 'sys'",
            "C.DATA_TYPE = 'timestamp' OR EXISTS (SELECT 1 FROM sys.columns S \
             WHERE S.object_id = OBJECT_ID(QUOTENAME(C.TABLE_SCHEMA) + '.' + QUOTENAME(C.TABLE_NAME)) \
             AND S.name = C.COLUMN_NAME AND (S.is_computed = 1 OR S.is_identity = 1))",
            "",
        ),
    };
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
         WHERE C.TABLE_SCHEMA NOT IN ({hidden}){scope} \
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
    for row in collected.into_first_rows() {
        let Ok([schema, table, kind, col, ty, null, pk, generated]) = <[Value; 8]>::try_from(row)
        else {
            continue;
        };
        let (schema, table) = (schema.text(), table.text());
        if tree.schemas.last().is_none_or(|s| s.name != schema) {
            tree.schemas.push(SchemaNode {
                name: schema,
                tables: Vec::new(),
            });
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
            });
        }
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
mod tests {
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
    struct Script {
        log: Vec<String>,
        fails: Option<DbErrorKind>,
        open: bool,
        affected: u64,
    }

    #[async_trait::async_trait]
    impl Driver for Script {
        async fn run(&mut self, sql: &str, _: &mut Out<'_>) -> Result<(), DbError> {
            self.log.push(sql.to_owned());
            match self.fails.filter(|_| sql == "q") {
                Some(kind) => Err(DbError::new(kind, "boom")),
                None => Ok(()),
            }
        }

        async fn in_transaction(&mut self) -> Result<bool, DbError> {
            self.log.push("probe".to_owned());
            Ok(self.open)
        }

        async fn bound(
            &mut self,
            sql: &str,
            _: &[Option<String>],
            out: &mut Out<'_>,
        ) -> Result<(), DbError> {
            let answer = |cells: &[&str]| cells.iter().map(|c| Value::Text((*c).into())).collect();
            if sql.contains("pragma_table_xinfo") {
                out.begin(Vec::new());
                out.push(|| answer(&["id", "INTEGER"]));
            } else if sql == "SELECT 'main'" {
                out.begin(Vec::new());
                out.push(|| answer(&["main"]));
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
        rolled_back(driver, Some(guard), "q", &mut out).await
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

    fn sqlite_opts(read_only: bool) -> ConnectOptions {
        ConnectOptions {
            engine: Engine::Sqlite,
            host: String::new(),
            port: 0,
            database: None,
            username: String::new(),
            password: None,
            tls: Default::default(),
            read_only,
            sqlite_path: None,
            connect_timeout: Duration::from_secs(1),
        }
    }

    fn delete_one() -> (EditTarget, RowChange) {
        let target = EditTarget {
            schema: "main".into(),
            table: "t".into(),
            primary_key: vec!["id".into()],
        };
        let change = RowChange {
            kind: crate::ChangeKind::Delete,
            key: [("id".to_owned(), Some("1".to_owned()))].into(),
            values: Default::default(),
            original: Default::default(),
            kinds: Default::default(),
        };
        (target, change)
    }

    #[tokio::test]
    async fn a_change_that_hits_no_row_rolls_every_change_back() {
        let (target, change) = delete_one();
        let changes = [change];
        let mut driver = Script::default();
        let run = edit_changes(&mut driver, Engine::Sqlite, &target, &changes, Render::Bind);
        let err = run.await.unwrap_err();
        assert_eq!(err.kind, DbErrorKind::Conflict);
        assert_eq!(err.row.as_deref(), Some("id = 1"));
        let delete = "DELETE FROM \"main\".\"t\" WHERE \"id\" = ?";
        assert_eq!(driver.log, ["probe", "BEGIN", delete, "ROLLBACK"]);

        let mut driver = Script {
            affected: 1,
            ..Script::default()
        };
        let run = edit_changes(&mut driver, Engine::Sqlite, &target, &changes, Render::Bind);
        assert_eq!(run.await.unwrap(), [delete]);
        assert_eq!(driver.log, ["probe", "BEGIN", delete, "COMMIT"]);
    }

    #[tokio::test]
    async fn changes_refuse_an_open_user_transaction() {
        let (target, change) = delete_one();
        let mut driver = Script {
            open: true,
            affected: 1,
            ..Script::default()
        };
        let changes = [change];
        let run = edit_changes(&mut driver, Engine::Sqlite, &target, &changes, Render::Bind);
        assert!(run.await.unwrap_err().message.contains("open transaction"));
        assert_eq!(driver.log, ["probe"]);
    }

    #[tokio::test]
    async fn an_unqualified_source_gets_the_schema_the_session_resolves() {
        let gate = Gate::default();
        let opts = sqlite_opts(false);
        let mut conn = Conn::new(
            &opts,
            Script::default(),
            gate.clone(),
            Canceller::closing(gate),
        );
        let source = conn.edit_source("SELECT * FROM t").await.unwrap().unwrap();
        assert_eq!(
            (source.schema.as_deref(), source.table.as_str()),
            (Some("main"), "t")
        );
        assert!(conn.edit_source("SELECT 1").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn a_read_only_session_refuses_changes_but_previews_them() {
        let (target, change) = delete_one();
        let gate = Gate::default();
        let opts = sqlite_opts(true);
        let driver = Script::default();
        let mut conn = Conn::new(&opts, driver, gate.clone(), Canceller::closing(gate));
        let changes = [change];
        let refused = conn.apply_changes(&target, &changes).await;
        assert_eq!(refused.unwrap_err().kind, DbErrorKind::ReadOnly);
        let preview = conn.preview_changes(&target, &changes).await.unwrap();
        assert_eq!(preview, ["DELETE FROM \"main\".\"t\" WHERE \"id\" = '1'"]);
        assert!(conn.driver.as_ref().unwrap().log.is_empty());
    }

    #[tokio::test]
    async fn transport_failure_closes_the_session() {
        let opts = sqlite_opts(false);
        let gate = Gate::default();
        let driver = Script {
            fails: Some(DbErrorKind::Network),
            ..Script::default()
        };
        let mut conn = Conn::new(&opts, driver, gate.clone(), Canceller::closing(gate));
        let mut sink = Collected::default();
        for _ in 0..2 {
            let err = conn.execute("q", &EXEC, &mut sink).await.unwrap_err();
            assert_eq!(err.kind, DbErrorKind::Closed);
        }
    }
}
