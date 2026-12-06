use super::types::{kind, Kind};
use super::values::copied_rows;
use super::{CopyMode, CopyPlan, CopyRefusal, CopyRequest};
use crate::data_diff::{read_row, read_sql, spool_failed, spool_rows, Spool};
use crate::describe::{ColumnDetail, TableDetails};
use crate::dump::{check, label, Counted, RowsScript};
use crate::edit::{delete_all, invalid, Built, ColumnTypes};
use crate::export::is_money;
use crate::import::batch_rows;
use crate::session::{
    counted_rows, insert_all, no_open_transaction, table_types, Batches, Driver, Tx,
};
use crate::sql::{is_mysql, quote_ident, split_batches};
use crate::{DbError, Engine, Session, TableRef, Value};
use serde::Serialize;
use std::fs::File;
use std::io::BufReader;
use std::ops::Range;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

const WHAT: &str = "Copy";
const REPORT_EVERY: u64 = 1000;
// Rows of wide values end a batch early, under the server's packet limit (MariaDB: 16 MB).
const BATCH_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CopyPhase {
    Read,
    Write,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyProgress {
    pub phase: CopyPhase,
    pub rows: u64,
    /// Read: bytes spooled so far; write: bytes of the spool written so far.
    pub bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopySummary {
    pub rows: u64,
    pub mode: CopyMode,
    /// Replace: the rows deleted first, when the engine counts them.
    pub replaced: Option<u64>,
    pub elapsed_ms: u64,
}

/// The source's rows, read once in key order, waiting for the target.
pub struct CopySpool {
    spool: Spool,
    width: usize,
    rows: u64,
    bytes: u64,
    started: Instant,
}

impl CopySpool {
    pub fn rows(&self) -> u64 {
        self.rows
    }

    pub fn bytes(&self) -> u64 {
        self.bytes
    }
}

/// A planned copy's spooled rows and the table they go to.
pub struct CopyRows {
    table: TableRef,
    create: Option<String>,
    mode: CopyMode,
    columns: Vec<ColumnDetail>,
    kinds: Vec<Kind>,
    spool: CopySpool,
}

fn runnable(plan: &CopyPlan) -> Result<(), DbError> {
    let Some(refused) = &plan.refused else {
        return Ok(());
    };
    let why = match refused {
        CopyRefusal::SameTable => "a table can't be copied onto itself".to_owned(),
        CopyRefusal::TableExists => "the target table already exists".to_owned(),
        CopyRefusal::TableMissing => "the target table doesn't exist".to_owned(),
        CopyRefusal::NotATable => "the target is not a table".to_owned(),
        CopyRefusal::MissingValues { columns } => {
            format!("nothing fills {}", columns.join(", "))
        }
        CopyRefusal::NoColumns => "no column is copied".to_owned(),
    };
    Err(DbError {
        copy_refused: Some(refused.clone()),
        ..invalid(format!("This copy can't run: {why}"))
    })
}

/// First phase, on the source: reads the planned columns once, in key order, into a spool.
pub async fn copy_source(
    session: &mut dyn Session,
    plan: &CopyPlan,
    req: &CopyRequest,
    cancel: &AtomicBool,
    mut progress: impl FnMut(CopyProgress) + Send,
) -> Result<CopySpool, DbError> {
    let started = Instant::now();
    runnable(plan)?;
    check(cancel, WHAT)?;
    let engine = session.engine();
    let names: Vec<String> = plan.columns.iter().map(|c| c.source.clone()).collect();
    let money = |name: &str| {
        let mut columns = plan.columns.iter();
        columns.any(|c| c.source == name && is_money(engine, &c.source_type))
    };
    let order: Vec<String> = plan.key.iter().map(|k| quote_ident(engine, k)).collect();
    let sql = read_sql(engine, &req.source, &names, money, &order);
    let mut rows: u64 = 0;
    let admit = |_: &[Value], bytes: u64| {
        rows += 1;
        if rows.is_multiple_of(REPORT_EVERY) {
            let phase = CopyPhase::Read;
            progress(CopyProgress { phase, rows, bytes });
        }
        Ok(())
    };
    let (spool, bytes) = spool_rows(session, &sql, WHAT, cancel, admit).await?;
    let phase = CopyPhase::Read;
    progress(CopyProgress { phase, rows, bytes });
    Ok(CopySpool {
        spool,
        width: names.len(),
        rows,
        bytes,
        started,
    })
}

/// Last phase, on the target: writes the spooled rows as `plan` says, in one transaction.
pub async fn copy_into(
    session: &mut dyn Session,
    spool: CopySpool,
    plan: &CopyPlan,
    req: &CopyRequest,
    cancel: &AtomicBool,
    mut progress: impl FnMut(CopyProgress) + Send,
) -> Result<CopySummary, DbError> {
    runnable(plan)?;
    if spool.width != plan.written.len() {
        let message = "The copy's plan changed after its rows were read".to_owned();
        return Err(invalid(message));
    }
    let engine = session.engine();
    let mut rows = CopyRows {
        table: TableRef {
            qualify: true,
            ..req.target.clone()
        },
        create: plan
            .create
            .clone()
            .filter(|_| plan.mode == CopyMode::Create),
        mode: plan.mode,
        columns: plan.written.clone(),
        kinds: plan
            .written
            .iter()
            .map(|c| kind(engine, &c.type_name))
            .collect(),
        spool,
    };
    session.copy_rows(&mut rows, cancel, &mut progress).await
}

/// The spooled rows as INSERT batches sized to the target's parameter limit.
struct SpoolBatches<'a, 'p> {
    engine: Engine,
    table: String,
    names: Vec<String>,
    kinds: &'a [Kind],
    types: &'a ColumnTypes,
    overriding: bool,
    input: Counted<BufReader<File>>,
    width: usize,
    size: usize,
    next: u64,
    progress: &'a mut (dyn FnMut(CopyProgress) + Send + 'p),
}

impl Batches for SpoolBatches<'_, '_> {
    const WHAT: &'static str = WHAT;

    fn next_batch(&mut self) -> Result<Option<(Built, u64, u64)>, DbError> {
        let (mut batch, start) = (Vec::new(), self.input.bytes);
        while batch.len() < self.size && self.input.bytes - start < BATCH_BYTES {
            match read_row(&mut self.input, self.width).map_err(spool_failed)? {
                Some(row) => batch.push(row),
                None => break,
            }
        }
        if batch.is_empty() {
            return Ok(None);
        }
        let first = self.next;
        self.next += batch.len() as u64;
        let (engine, table, names) = (self.engine, &self.table, &self.names);
        let (kinds, types) = (self.kinds, self.types);
        let built = copied_rows(engine, table, names, kinds, &batch, types, self.overriding)?;
        Ok(Some((built, first, self.next - 1)))
    }

    fn inserted(&mut self, rows: u64) {
        let (phase, bytes) = (CopyPhase::Write, self.input.bytes);
        (self.progress)(CopyProgress { phase, rows, bytes });
    }
}

// MySQL commits a CREATE at once, so `made` records that there is a table to drop again.
async fn create<D: Driver>(
    driver: &mut D,
    sql: &str,
    units: &[Range<usize>],
    made: &mut bool,
) -> Result<(), DbError> {
    for unit in units {
        driver.batch(&sql[unit.clone()]).await?;
        *made = true;
    }
    Ok(())
}

async fn fill<D: Driver>(
    driver: &mut D,
    engine: Engine,
    rows: &mut CopyRows,
    script: &RowsScript<'_>,
    cancel: &AtomicBool,
    progress: &mut (dyn FnMut(CopyProgress) + Send),
) -> Result<(u64, Option<u64>), DbError> {
    let table = &rows.table;
    let replaced = if rows.mode == CopyMode::Replace {
        counted_rows(driver, &delete_all(engine, table), &[]).await?
    } else {
        None
    };
    let types = table_types(driver, engine, &table.schema, &table.table).await?;
    if let Some(on) = script.identity_insert(true) {
        driver.batch(&on).await?;
    }
    let width = rows.columns.len();
    let mut batches = SpoolBatches {
        engine,
        table: table.quoted(engine),
        names: rows.columns.iter().map(|c| c.name.clone()).collect(),
        kinds: &rows.kinds,
        types: &types,
        overriding: script.selection.overriding,
        input: Counted::new(rows.spool.spool.reader()?),
        width,
        size: batch_rows(engine, width),
        next: 1,
        progress,
    };
    let inserted = insert_all(driver, &mut batches, cancel).await?;
    for reset in script.resets() {
        driver.batch(&reset).await?;
    }
    Ok((inserted, replaced))
}

async fn created_and_filled<D: Driver>(
    driver: &mut D,
    engine: Engine,
    rows: &mut CopyRows,
    script: &RowsScript<'_>,
    made: &mut bool,
    cancel: &AtomicBool,
    progress: &mut (dyn FnMut(CopyProgress) + Send),
) -> Result<(u64, Option<u64>), DbError> {
    let sql = rows.create.clone().unwrap_or_default();
    let units = split_batches(engine, &sql)?;
    let early = is_mysql(engine);
    if early && !units.is_empty() {
        no_open_transaction(driver).await?;
        create(driver, &sql, &units, made).await?;
    }
    let tx = Tx::new(engine, false, true);
    let restore = tx.begin(driver).await?;
    let created = if early {
        Ok(())
    } else {
        create(driver, &sql, &units, made).await
    };
    let filled = match created {
        Ok(()) => fill(driver, engine, rows, script, cancel, progress).await,
        Err(e) => Err(e),
    };
    tx.end(driver, restore, filled).await
}

fn kept(e: DbError, table: &TableRef) -> DbError {
    DbError {
        kept_table: Some(label(table)),
        ..e
    }
}

pub(crate) async fn write_rows<D: Driver>(
    driver: &mut D,
    engine: Engine,
    rows: &mut CopyRows,
    cancel: &AtomicBool,
    progress: &mut (dyn FnMut(CopyProgress) + Send),
) -> Result<CopySummary, DbError> {
    let details = TableDetails {
        columns: rows.columns.clone(),
        ..TableDetails::default()
    };
    let script = RowsScript::new(engine, &rows.table, &details, |_| true);
    let mut made = false;
    let result =
        created_and_filled(driver, engine, rows, &script, &mut made, cancel, progress).await;
    // SET IDENTITY_INSERT is session state that a rollback leaves on.
    if let Some(off) = script.identity_insert(false) {
        let _ = driver.batch(&off).await;
    }
    let result = match result {
        Err(e) if made && is_mysql(engine) => {
            let dropped = format!("DROP TABLE {}", rows.table.quoted(engine));
            let dropped = driver.batch(&dropped).await;
            Err(match dropped {
                Ok(()) => e,
                Err(_) => kept(e, &rows.table),
            })
        }
        result => result,
    };
    let (inserted, replaced) = result?;
    Ok(CopySummary {
        rows: inserted,
        mode: rows.mode,
        replaced,
        elapsed_ms: rows.spool.started.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::copy::{plan_copy, CopyTarget};
    use crate::data_diff::write_row;
    use crate::diff::tests::{column, extra};
    use crate::edit::column_types_sql;
    use crate::import::tests::{database, run, seeded};
    use crate::session::tests::Script;
    use crate::session::{MSSQL_BEGIN, MSSQL_ROLLBACK};
    use crate::DbErrorKind;
    use std::io::Write;
    use std::sync::atomic::Ordering;

    const SOURCE: [&str; 2] = [
        "CREATE TABLE src (id INTEGER PRIMARY KEY, name TEXT NOT NULL, score REAL, data BLOB, n)",
        "WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 750) \
         INSERT INTO src (id, name, score, data, n) SELECT i, 'it''s ' || i || char(10) || 'é', \
         i / 2.0, CASE i % 4 WHEN 0 THEN X'00ff' WHEN 1 THEN X'' END, \
         CASE i % 3 WHEN 0 THEN 'x' || i WHEN 1 THEN i ELSE i + 0.5 END FROM s",
    ];

    const SAME: &str = "SELECT count(*) FROM src s JOIN dst d USING (id) \
        WHERE s.name IS d.name AND s.score IS d.score AND s.data IS d.data AND s.n IS d.n \
        AND typeof(s.n) = typeof(d.n) AND typeof(s.data) = typeof(d.data)";

    const DST_TABLES: &str = "SELECT count(*) FROM sqlite_master WHERE name = 'dst'";

    fn at(table: &str) -> TableRef {
        TableRef {
            schema: "main".into(),
            table: table.into(),
            qualify: false,
        }
    }

    fn request(source: &str, target: &str, mode: Option<CopyMode>) -> CopyRequest {
        CopyRequest {
            source: at(source),
            target: at(target),
            mode,
        }
    }

    async fn planned(session: &mut dyn Session, req: &CopyRequest) -> CopyPlan {
        let source = session.describe_table(&req.source).await.unwrap();
        let target = session.describe_table(&req.target).await.ok();
        let target = target.filter(|t| !t.columns.is_empty());
        let sqlite = Engine::Sqlite;
        let target = target.map(CopyTarget::from);
        plan_copy(sqlite, &source, sqlite, target.as_ref(), req, true)
    }

    async fn copied(
        session: &mut dyn Session,
        plan: &CopyPlan,
        req: &CopyRequest,
        seen: &mut Vec<CopyProgress>,
    ) -> Result<CopySummary, DbError> {
        let cancel = AtomicBool::new(false);
        let spool = copy_source(session, plan, req, &cancel, |p| seen.push(p)).await?;
        copy_into(session, spool, plan, req, &cancel, |p| seen.push(p)).await
    }

    async fn count(session: &mut dyn Session, sql: &str) -> Value {
        run(session, sql).await.remove(0).remove(0)
    }

    fn phase(seen: &[CopyProgress], phase: CopyPhase) -> Vec<(u64, u64)> {
        let mine = seen.iter().filter(|p| p.phase == phase);
        mine.map(|p| (p.rows, p.bytes)).collect()
    }

    #[tokio::test]
    async fn a_copy_creates_its_table_and_keeps_every_value_and_storage_class() {
        let (_dir, mut session) = seeded(&SOURCE).await;
        let req = request("src", "dst", None);
        let plan = planned(session.as_mut(), &req).await;
        assert_eq!((plan.mode, &plan.refused), (CopyMode::Create, &None));
        let mut seen = Vec::new();
        let summary = copied(session.as_mut(), &plan, &req, &mut seen).await;
        let summary = summary.unwrap();
        assert_eq!(
            (summary.rows, summary.mode, summary.replaced),
            (750, CopyMode::Create, None)
        );
        assert_eq!(count(session.as_mut(), SAME).await, Value::Int(750));
        let read = phase(&seen, CopyPhase::Read);
        let written = phase(&seen, CopyPhase::Write);
        assert_eq!(read.len(), 1, "{seen:?}");
        let rows: Vec<u64> = written.iter().map(|w| w.0).collect();
        assert_eq!(rows, [500, 750]);
        assert!(
            written[0].1 < read[0].1 && written[1].1 == read[0].1,
            "{seen:?}"
        );
    }

    #[tokio::test]
    async fn append_adds_to_the_target_and_replace_empties_it_first() {
        let log = "CREATE TABLE log (name TEXT, note TEXT DEFAULT 'd')";
        let (_dir, mut session) = seeded(&[SOURCE[0], SOURCE[1], log]).await;
        let append = request("src", "log", None);
        let plan = planned(session.as_mut(), &append).await;
        assert_eq!((plan.mode, &plan.refused), (CopyMode::Append, &None));
        assert_eq!(plan.skipped, ["id", "score", "data", "n"]);
        for _ in 0..2 {
            let summary = copied(session.as_mut(), &plan, &append, &mut Vec::new()).await;
            let summary = summary.unwrap();
            assert_eq!((summary.rows, summary.mode), (750, CopyMode::Append));
        }
        let defaulted = "SELECT count(*) FROM log WHERE note = 'd'";
        assert_eq!(count(session.as_mut(), defaulted).await, Value::Int(1500));
        let replace = request("src", "log", Some(CopyMode::Replace));
        let plan = planned(session.as_mut(), &replace).await;
        let summary = copied(session.as_mut(), &plan, &replace, &mut Vec::new()).await;
        let summary = summary.unwrap();
        assert_eq!(
            (summary.rows, summary.mode, summary.replaced),
            (750, CopyMode::Replace, Some(1500))
        );
        let all = "SELECT count(*) FROM log";
        assert_eq!(count(session.as_mut(), all).await, Value::Int(750));
    }

    #[tokio::test]
    async fn a_failure_in_the_second_batch_names_its_rows_and_leaves_no_table() {
        let (_dir, mut session) = seeded(&SOURCE).await;
        let req = request("src", "dst", None);
        let mut plan = planned(session.as_mut(), &req).await;
        let create = plan.create.take().unwrap();
        let checked = create.replace("\"score\" REAL", "\"score\" REAL CHECK (\"score\" < 300)");
        assert_ne!(checked, create);
        plan.create = Some(checked);
        let err = copied(session.as_mut(), &plan, &req, &mut Vec::new()).await;
        let err = err.unwrap_err();
        let named = "Copy failed on rows 501–750: ";
        assert!(err.message.starts_with(named), "{}", err.message);
        assert_eq!(count(session.as_mut(), DST_TABLES).await, Value::Int(0));
        let all = "SELECT count(*) FROM src";
        assert_eq!(count(session.as_mut(), all).await, Value::Int(750));
    }

    #[tokio::test]
    async fn cancel_rolls_the_copy_back() {
        let (_dir, mut session) = seeded(&SOURCE).await;
        let req = request("src", "dst", None);
        let plan = planned(session.as_mut(), &req).await;
        let cancel = AtomicBool::new(false);
        let spool = copy_source(session.as_mut(), &plan, &req, &cancel, |_| {}).await;
        let spool = spool.unwrap();
        assert_eq!((spool.rows(), spool.bytes() > 0), (750, true));
        let stop = |_: CopyProgress| cancel.store(true, Ordering::SeqCst);
        let err = copy_into(session.as_mut(), spool, &plan, &req, &cancel, stop).await;
        let err = err.unwrap_err();
        assert_eq!(err.kind, DbErrorKind::Cancelled);
        assert_eq!(err.message, "Copy cancelled; nothing was written");
        assert_eq!(count(session.as_mut(), DST_TABLES).await, Value::Int(0));
        let early = copy_source(session.as_mut(), &plan, &req, &cancel, |_| {}).await;
        assert_eq!(
            early.err().map(|e| e.message),
            Some("Copy cancelled".into())
        );
    }

    #[tokio::test]
    async fn a_read_only_source_is_read_and_a_read_only_target_refuses() {
        let (dir, mut session) = seeded(&SOURCE).await;
        let req = request("src", "dst", None);
        let plan = planned(session.as_mut(), &req).await;
        session.close().await;
        let mut guarded = database(&dir, true).await;
        let cancel = AtomicBool::new(false);
        let spool = copy_source(guarded.as_mut(), &plan, &req, &cancel, |_| {}).await;
        let spool = spool.unwrap();
        assert_eq!(spool.rows(), 750);
        let err = copy_into(guarded.as_mut(), spool, &plan, &req, &cancel, |_| {}).await;
        assert_eq!(err.unwrap_err().kind, DbErrorKind::ReadOnly);
        let refused = CopyPlan {
            refused: Some(CopyRefusal::TableExists),
            ..plan.clone()
        };
        let err = copy_source(guarded.as_mut(), &refused, &req, &cancel, |_| {}).await;
        let err = err.err().unwrap();
        assert_eq!(
            err.message,
            "This copy can't run: the target table already exists"
        );
        assert_eq!(err.copy_refused, Some(CopyRefusal::TableExists));
    }

    #[tokio::test]
    async fn wide_rows_end_a_batch_early() {
        let seed = [
            "CREATE TABLE src (id INTEGER PRIMARY KEY, data BLOB)",
            "WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 3) \
             INSERT INTO src (id, data) SELECT i, zeroblob(5000000) FROM s",
        ];
        let (_dir, mut session) = seeded(&seed).await;
        let req = request("src", "dst", None);
        let plan = planned(session.as_mut(), &req).await;
        let mut seen = Vec::new();
        let summary = copied(session.as_mut(), &plan, &req, &mut seen).await;
        assert_eq!(summary.unwrap().rows, 3);
        let written = phase(&seen, CopyPhase::Write);
        let rows: Vec<u64> = written.iter().map(|w| w.0).collect();
        assert_eq!(rows, [1, 2, 3]);
        let same = "SELECT count(*) FROM src s JOIN dst d USING (id) WHERE s.data = d.data";
        assert_eq!(count(session.as_mut(), same).await, Value::Int(3));
    }

    fn spooled(rows: &[Vec<Value>]) -> CopySpool {
        let spool = Spool::new().unwrap();
        let mut out = spool.writer().unwrap();
        for row in rows {
            write_row(&mut out, row).unwrap();
        }
        out.flush().unwrap();
        drop(out);
        CopySpool {
            spool,
            width: rows[0].len(),
            rows: rows.len() as u64,
            bytes: 0,
            started: Instant::now(),
        }
    }

    const CREATE: &str = "CREATE TABLE t (id int)";

    async fn scripted_on(
        mut driver: Script,
        engine: Engine,
        schema: &str,
        id: ColumnDetail,
    ) -> (Script, Result<CopySummary, DbError>) {
        let mut rows = CopyRows {
            table: TableRef {
                schema: schema.into(),
                table: "t".into(),
                qualify: true,
            },
            create: Some(CREATE.into()),
            mode: CopyMode::Create,
            kinds: vec![kind(engine, &id.type_name)],
            columns: vec![id],
            spool: spooled(&[vec![Value::Int(1)]]),
        };
        let cancel = AtomicBool::new(false);
        let mut ignore = |_: CopyProgress| {};
        let result = write_rows(&mut driver, engine, &mut rows, &cancel, &mut ignore).await;
        (driver, result)
    }

    fn missing() -> Script {
        Script {
            no_columns: true,
            ..Script::default()
        }
    }

    async fn scripted(
        engine: Engine,
        schema: &str,
        id: ColumnDetail,
    ) -> (Script, Result<CopySummary, DbError>) {
        scripted_on(missing(), engine, schema, id).await
    }

    #[tokio::test]
    async fn mysql_creates_before_its_transaction_and_drops_the_table_when_the_copy_fails() {
        let id = column("id", "int", false, None);
        let (driver, result) = scripted(Engine::Mysql, "shop", id).await;
        let err = result.unwrap_err();
        assert_eq!(err.message, "Table shop.t not found");
        assert_eq!(err.kept_table, None);
        let expected = [
            "probe",
            CREATE,
            "probe",
            "START TRANSACTION",
            column_types_sql(Engine::Mysql),
            "ROLLBACK",
            "DROP TABLE `shop`.`t`",
        ];
        assert_eq!(driver.log, expected);
    }

    #[tokio::test]
    async fn a_table_the_cleanup_cannot_drop_is_named_in_the_error() {
        let failing = Script {
            failing: vec!["DROP TABLE `shop`.`t`"],
            ..missing()
        };
        let id = column("id", "int", false, None);
        let (_, result) = scripted_on(failing, Engine::Mysql, "shop", id).await;
        let err = result.unwrap_err();
        assert_eq!(err.kept_table.as_deref(), Some("shop.t"));
        assert_eq!(err.message, "Table shop.t not found");
    }

    #[tokio::test]
    async fn other_engines_create_inside_the_transaction_that_rolls_back() {
        let identity = extra(
            column("id", "integer", false, None),
            "GENERATED ALWAYS AS IDENTITY",
        );
        let (driver, result) = scripted(Engine::Postgres, "public", identity).await;
        assert!(result.is_err());
        let expected = [
            "probe",
            "BEGIN",
            CREATE,
            column_types_sql(Engine::Postgres),
            "ROLLBACK",
        ];
        assert_eq!(driver.log, expected);

        let identity = extra(column("id", "int", false, None), "IDENTITY(1,1)");
        let (driver, result) = scripted(Engine::Mssql, "dbo", identity).await;
        assert!(result.is_err());
        let expected = [
            "probe",
            MSSQL_BEGIN,
            CREATE,
            column_types_sql(Engine::Mssql),
            MSSQL_ROLLBACK,
            "SET IDENTITY_INSERT [dbo].[t] OFF",
        ];
        assert_eq!(driver.log, expected);
    }
}
