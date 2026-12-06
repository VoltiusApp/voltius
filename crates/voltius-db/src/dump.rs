use crate::describe::{
    ddl_name, drop_foreign_keys, drop_statement, script, ColumnDetail, ConstraintKind, ObjectKind,
    TableDetails,
};
use crate::edit::invalid;
use crate::export::{export_rows, is_money, string_literal, write_failed, ExportFormat, Selection};
use crate::sql::{mentions, quote_ident, without_definer};
use crate::{DbError, DbErrorKind, Engine, Session, TableRef};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DumpObject {
    pub table: TableRef,
    pub view: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DumpRequest {
    pub objects: Vec<DumpObject>,
    pub structure: bool,
    pub data: bool,
    pub drop_existing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DumpProgress {
    pub objects_done: u32,
    pub objects: u32,
    pub rows: u64,
    pub current: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DumpSummary {
    pub objects: u32,
    pub rows: u64,
    pub bytes: u64,
    pub elapsed_ms: u64,
}

struct Described<'a> {
    table: &'a TableRef,
    details: TableDetails,
    data: bool,
}

pub(crate) const TITLE: &str = "Voltius SQL dump";
const WHAT: &str = "Dump";
pub(crate) const ENGINE_LINE: &str = "Engine: ";
pub(crate) const DATABASE_LINE: &str = "Database: ";

const ENGINES: [Engine; 5] = [
    Engine::Postgres,
    Engine::Mysql,
    Engine::Mariadb,
    Engine::Mssql,
    Engine::Sqlite,
];

pub(crate) struct Counted<W> {
    pub(crate) inner: W,
    pub(crate) bytes: u64,
}

impl<W> Counted<W> {
    pub(crate) fn new(inner: W) -> Self {
        Self { inner, bytes: 0 }
    }
}

impl<R: Read> Read for Counted<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.bytes += n as u64;
        Ok(n)
    }
}

impl<W: Write> Write for Counted<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.bytes += n as u64;
        Ok(n)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

pub(crate) fn put(out: &mut impl Write, text: &str) -> Result<(), DbError> {
    out.write_all(text.as_bytes()).map_err(write_failed)
}

fn section(out: &mut impl Write, statements: String) -> Result<(), DbError> {
    if statements.is_empty() {
        return Ok(());
    }
    put(out, &format!("{statements}\n"))
}

pub(crate) fn check(cancel: &AtomicBool, what: &str) -> Result<(), DbError> {
    if cancel.load(Ordering::SeqCst) {
        let message = format!("{what} cancelled");
        Err(DbError::new(DbErrorKind::Cancelled, message))
    } else {
        Ok(())
    }
}

pub(crate) fn stopped(cancel: &AtomicBool, what: &str, e: DbError) -> DbError {
    check(cancel, what).err().unwrap_or(e)
}

fn same(engine: Engine, a: &TableRef, b: &TableRef) -> bool {
    let table = if engine == Engine::Sqlite {
        a.table.eq_ignore_ascii_case(&b.table)
    } else {
        a.table == b.table
    };
    a.schema == b.schema && table
}

pub(crate) fn label(table: &TableRef) -> String {
    if table.qualify && !table.schema.is_empty() {
        format!("{}.{}", table.schema, table.table)
    } else {
        table.table.clone()
    }
}

fn reaches(deps: &[Vec<usize>], from: usize, target: usize) -> bool {
    let mut seen = vec![false; deps.len()];
    let mut stack = deps[from].clone();
    while let Some(i) = stack.pop() {
        if i == target {
            return true;
        }
        if !std::mem::replace(&mut seen[i], true) {
            stack.extend(&deps[i]);
        }
    }
    false
}

pub(crate) fn fk_order(
    engine: Engine,
    tables: &[(TableRef, Vec<TableRef>)],
) -> (Vec<TableRef>, Vec<TableRef>) {
    let deps: Vec<Vec<usize>> = tables
        .iter()
        .map(|(_, refs)| {
            let found = |r: &TableRef| tables.iter().position(|(t, _)| same(engine, t, r));
            refs.iter().filter_map(found).collect()
        })
        .collect();
    let cyclic: Vec<bool> = (0..tables.len()).map(|i| reaches(&deps, i, i)).collect();
    let mut placed = vec![false; tables.len()];
    let mut order = Vec::with_capacity(tables.len());
    while order.len() < tables.len() {
        let open: Vec<usize> = (0..tables.len()).filter(|&i| !placed[i]).collect();
        let waits = |i: usize, back: bool| {
            let blocking = |&j: &usize| j != i && !placed[j] && !(back && reaches(&deps, j, i));
            deps[i].iter().any(blocking)
        };
        let ready = open.iter().find(|&&i| !waits(i, false));
        let entry = || {
            open.iter()
                .find(|&&i| !waits(i, true))
                .or_else(|| open.first())
        };
        let Some(&next) = ready.or_else(entry) else {
            break;
        };
        placed[next] = true;
        order.push(next);
    }
    let sorted = order.iter().map(|&i| tables[i].0.clone()).collect();
    let cycles = (0..tables.len())
        .filter(|&i| cyclic[i])
        .map(|i| tables[i].0.clone())
        .collect();
    (sorted, cycles)
}

// Objects in dependency order; the ones in cycles are returned.
pub(crate) fn order_by<T>(
    engine: Engine,
    objects: &mut [T],
    table: impl Fn(&T) -> &TableRef,
    refs: impl Fn(usize, &T) -> Vec<TableRef>,
) -> Vec<TableRef> {
    let graph: Vec<(TableRef, Vec<TableRef>)> = (0..objects.len())
        .map(|i| (table(&objects[i]).clone(), refs(i, &objects[i])))
        .collect();
    let (sorted, cycles) = fk_order(engine, &graph);
    objects.sort_by_key(|o| sorted.iter().position(|s| same(engine, s, table(o))));
    cycles
}

/// The other views of `names` that view `i`'s DDL reads.
pub(crate) fn view_reads(engine: Engine, names: &[TableRef], i: usize, ddl: &str) -> Vec<TableRef> {
    let others = names.iter().enumerate().filter(|&(j, _)| j != i);
    let used = others.filter(|(_, n)| mentions(engine, ddl, &n.table));
    used.map(|(_, n)| n.clone()).collect()
}

pub(crate) fn references(details: &TableDetails) -> Vec<TableRef> {
    details
        .constraints
        .iter()
        .filter(|c| c.kind == ConstraintKind::ForeignKey)
        .filter_map(|c| c.references.as_ref())
        .map(|r| TableRef {
            schema: r.schema.clone(),
            table: r.table.clone(),
            qualify: false,
        })
        .collect()
}

pub(crate) fn computed(engine: Engine, column: &ColumnDetail) -> bool {
    let extra = column.extra.as_deref().unwrap_or_default();
    match engine {
        Engine::Postgres => extra.starts_with("GENERATED ALWAYS AS ("),
        Engine::Mysql | Engine::Mariadb => extra.contains(" GENERATED"),
        Engine::Mssql => {
            let ty = column.type_name.to_ascii_lowercase();
            extra.starts_with("AS ") || ty == "timestamp" || ty == "rowversion"
        }
        Engine::Sqlite => extra.starts_with("GENERATED ALWAYS ("),
    }
}

/// An identity column the database fills itself: it takes an explicit value only by override.
pub(crate) fn always_identity(engine: Engine, column: &ColumnDetail) -> bool {
    let extra = column.extra.as_deref().unwrap_or_default();
    match engine {
        Engine::Postgres => extra == "GENERATED ALWAYS AS IDENTITY",
        Engine::Mssql => extra.starts_with("IDENTITY("),
        Engine::Mysql | Engine::Mariadb | Engine::Sqlite => false,
    }
}

fn sequence(column: &ColumnDetail) -> Option<String> {
    let default = column.default.as_deref()?;
    let quoted = default
        .strip_prefix("nextval('")?
        .strip_suffix("'::regclass)")?;
    Some(quoted.replace("''", "'"))
}

pub(crate) fn sequences(engine: Engine, columns: &[ColumnDetail]) -> Vec<String> {
    if engine != Engine::Postgres {
        return Vec::new();
    }
    let created = columns.iter().filter_map(sequence);
    created
        .map(|s| format!("CREATE SEQUENCE IF NOT EXISTS {s}"))
        .collect()
}

/// What fills a PostgreSQL column from a sequence: a serial's own, or an identity's.
pub(crate) enum PgSequence {
    Serial(String),
    Identity,
}

pub(crate) fn pg_identity(column: &ColumnDetail) -> Option<PgSequence> {
    let identity = column
        .extra
        .as_deref()
        .is_some_and(|e| e.ends_with("AS IDENTITY"));
    match sequence(column) {
        Some(name) => Some(PgSequence::Serial(name)),
        None => identity.then_some(PgSequence::Identity),
    }
}

// Rows written with explicit ids leave a PostgreSQL sequence behind them.
fn sequence_resets(engine: Engine, target: &str, columns: &[&ColumnDetail]) -> Vec<String> {
    if engine != Engine::Postgres {
        return Vec::new();
    }
    let literal = |s: &str| string_literal(engine, s);
    let reset = |c: &&ColumnDetail| {
        let name = match pg_identity(c)? {
            PgSequence::Serial(s) => literal(&s),
            PgSequence::Identity => format!(
                "pg_get_serial_sequence({}, {})",
                literal(target),
                literal(&c.name)
            ),
        };
        let column = quote_ident(engine, &c.name);
        Some(format!(
            "SELECT setval({name}, COALESCE(MAX({column}), 1), MAX({column}) IS NOT NULL) FROM {target}"
        ))
    };
    columns.iter().filter_map(reset).collect()
}

// SQLite ignores `foreign_keys` inside a transaction; deferring still holds checks until COMMIT.
pub(crate) fn foreign_key_checks(engine: Engine, on: bool) -> Vec<String> {
    let statements: &[&str] = match (engine, on) {
        (Engine::Mysql | Engine::Mariadb, false) => &["SET FOREIGN_KEY_CHECKS=0"],
        (Engine::Mysql | Engine::Mariadb, true) => &["SET FOREIGN_KEY_CHECKS=1"],
        (Engine::Sqlite, false) => &["PRAGMA foreign_keys=OFF", "PRAGMA defer_foreign_keys=ON"],
        (Engine::Sqlite, true) => &["PRAGMA foreign_keys=ON"],
        (Engine::Postgres | Engine::Mssql, _) => &[],
    };
    statements.iter().map(|s| (*s).to_owned()).collect()
}

pub(crate) fn engine_named(name: &str) -> Option<Engine> {
    ENGINES.into_iter().find(|&e| engine_name(e) == name)
}

fn not_included(engine: Engine) -> Option<&'static str> {
    Some(match engine {
        Engine::Postgres => {
            "triggers, routines, grants, schemas, types and enums, extensions and standalone \
             sequences; partitioned tables are rebuilt as plain tables"
        }
        Engine::Mssql => "triggers, routines, grants, schemas, user-defined types and sequences",
        Engine::Mysql => "triggers, routines, events and grants",
        Engine::Mariadb => "triggers, routines, events, grants and sequences",
        Engine::Sqlite => return None,
    })
}

fn engine_name(engine: Engine) -> &'static str {
    match engine {
        Engine::Postgres => "PostgreSQL",
        Engine::Mysql => "MySQL",
        Engine::Mariadb => "MariaDB",
        Engine::Mssql => "SQL Server",
        Engine::Sqlite => "SQLite",
    }
}

fn counted(n: usize, noun: &str) -> String {
    let plural = if n == 1 { "" } else { "s" };
    format!("{n} {noun}{plural}")
}

fn header(
    engine: Engine,
    database: Option<&str>,
    created: i64,
    req: &DumpRequest,
    tables: usize,
    views: usize,
    cycles: &[TableRef],
) -> String {
    let mut lines = vec![
        TITLE.to_owned(),
        format!("{ENGINE_LINE}{}", engine_name(engine)),
    ];
    if let Some(database) = database {
        lines.push(format!("{DATABASE_LINE}{database}"));
    }
    if let Some(at) = DateTime::<Utc>::from_timestamp(created, 0) {
        lines.push(format!("Created: {}", at.format("%Y-%m-%d %H:%M:%S UTC")));
    }
    let what = match (req.structure, req.data) {
        (true, true) => "Structure and data",
        (true, false) => "Structure",
        _ => "Data",
    };
    let mut objects = counted(tables, "table");
    if views > 0 {
        objects += &format!(" and {}", counted(views, "view"));
    }
    lines.push(format!("Contents: {what} of {objects}"));
    if req.structure && req.drop_existing {
        lines.push("Existing objects are dropped first".to_owned());
    }
    if let Some(omitted) = not_included(engine) {
        lines.push(format!("Not included: {omitted}"));
    }
    if !cycles.is_empty() {
        let names: Vec<String> = cycles.iter().map(label).collect();
        lines.push(format!(
            "Foreign keys form cycles through {}: restoring their rows may need those constraints disabled",
            names.join(", ")
        ));
    }
    let mut comments = String::new();
    for line in lines {
        comments += &format!("-- {}\n", line.replace(['\r', '\n'], " "));
    }
    comments + "\n"
}

/// How a script writes a table's rows: the columns it can insert and the statements around them.
pub(crate) struct RowsScript<'d> {
    pub(crate) selection: Selection,
    pub(crate) target: String,
    engine: Engine,
    columns: Vec<&'d ColumnDetail>,
    identity: bool,
}

impl<'d> RowsScript<'d> {
    pub(crate) fn new(
        engine: Engine,
        table: &TableRef,
        details: &'d TableDetails,
        keep: impl Fn(&ColumnDetail) -> bool,
    ) -> Self {
        let target = ddl_name(engine, table);
        let columns: Vec<&ColumnDetail> = details
            .columns
            .iter()
            .filter(|&c| !computed(engine, c) && keep(c))
            .collect();
        let identity = columns.iter().any(|c| always_identity(engine, c));
        let money = columns.iter().filter(|c| is_money(engine, &c.type_name));
        let selection = Selection {
            columns: columns.iter().map(|c| c.name.clone()).collect(),
            overriding: engine == Engine::Postgres && identity,
            target: Some(target.clone()),
            grouped: true,
            money: money.map(|c| c.name.clone()).collect(),
        };
        let identity = engine == Engine::Mssql && identity;
        Self {
            selection,
            target,
            engine,
            columns,
            identity,
        }
    }

    /// SQL Server's switch that lets the rows carry their identity values.
    pub(crate) fn identity_insert(&self, on: bool) -> Option<String> {
        let state = if on { "ON" } else { "OFF" };
        let target = &self.target;
        self.identity
            .then(|| format!("SET IDENTITY_INSERT {target} {state}"))
    }

    /// Moves PostgreSQL sequences past the ids the rows wrote.
    pub(crate) fn resets(&self) -> Vec<String> {
        sequence_resets(self.engine, &self.target, &self.columns)
    }

    // Its own batch, so a failed row batch leaves it on for the table's later batches.
    pub(crate) fn head(&self) -> String {
        let on = self.identity_insert(true);
        on.map(|sql| format!("{sql};\nGO\n")).unwrap_or_default()
    }

    pub(crate) fn tail(&self) -> String {
        let off = self.identity_insert(false);
        let mut tail = off.map(|sql| format!("{sql};\n")).unwrap_or_default();
        tail += &script(self.engine, self.resets());
        if self.engine == Engine::Mssql && !tail.is_empty() {
            tail += "GO\n";
        }
        tail
    }
}

async fn table_data<W: Write + Send>(
    session: &mut dyn Session,
    table: &Described<'_>,
    out: &mut Counted<W>,
    progress: impl FnMut(u64) + Send,
) -> Result<u64, DbError> {
    let engine = session.engine();
    let rows_script = RowsScript::new(engine, table.table, &table.details, |_| true);
    put(out, &rows_script.head())?;
    let format = ExportFormat::Sql;
    let selection = &rows_script.selection;
    let exported = export_rows(session, table.table, selection, format, &mut *out, progress);
    let rows = exported.await?.rows;
    put(out, &format!("{}\n", rows_script.tail()))?;
    Ok(rows)
}

pub async fn dump(
    session: &mut dyn Session,
    req: &DumpRequest,
    out: impl Write + Send,
    cancel: &AtomicBool,
    mut progress: impl FnMut(DumpProgress) + Send,
) -> Result<DumpSummary, DbError> {
    if !req.structure && !req.data {
        return Err(invalid("Choose structure, data or both to dump".to_owned()));
    }
    let started = Instant::now();
    let engine = session.engine();
    let unchecked = matches!(engine, Engine::Mysql | Engine::Mariadb | Engine::Sqlite);
    let picked: Vec<&DumpObject> = req
        .objects
        .iter()
        .filter(|o| req.structure || !o.view)
        .collect();
    let total = picked.len() as u32;
    let mut report = |done: u32, rows: u64, current: Option<&TableRef>| {
        progress(DumpProgress {
            objects_done: done,
            objects: total,
            rows,
            current: current.map(label),
        })
    };
    let (mut done, mut rows) = (0, 0);
    let database = session.databases().await.ok().and_then(|d| d.current);
    let (mut tables, mut views) = (Vec::new(), Vec::new());
    for object in picked {
        check(cancel, WHAT)?;
        report(done, rows, Some(&object.table));
        let described = session.describe_table(&object.table).await;
        let details = described.map_err(|e| stopped(cancel, WHAT, e))?;
        let data = req.data && !object.view && details.kind == ObjectKind::Table;
        if !data {
            done += 1;
        }
        let described = Described {
            table: &object.table,
            details,
            data,
        };
        if object.view {
            views.push(described);
        } else {
            tables.push(described);
        }
    }
    let cycles = order_by(
        engine,
        &mut tables,
        |t| t.table,
        |_, t| references(&t.details),
    );
    let names: Vec<TableRef> = views.iter().map(|v| v.table.clone()).collect();
    order_by(
        engine,
        &mut views,
        |v| v.table,
        |i, v| view_reads(engine, &names, i, &v.details.ddl),
    );

    let mut out = Counted::new(out);
    let created = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64);
    let noted = if req.structure || unchecked {
        &[][..]
    } else {
        &cycles[..]
    };
    let (count, view_count) = (tables.len(), views.len());
    let head = header(
        engine,
        database.as_deref(),
        created,
        req,
        count,
        view_count,
        noted,
    );
    put(&mut out, &head)?;
    section(&mut out, script(engine, foreign_key_checks(engine, false)))?;
    if req.structure {
        if req.drop_existing {
            let built = tables
                .iter()
                .filter(|t| t.details.ddl_before_data.is_some());
            let mut drops: Vec<String> = built
                .flat_map(|t| drop_foreign_keys(engine, t.table, &t.details))
                .collect();
            let objects = views.iter().rev().chain(tables.iter().rev());
            drops.extend(objects.map(|d| drop_statement(engine, d.table, d.details.kind)));
            section(&mut out, script(engine, drops))?;
        }
        for object in tables.iter().chain(&views) {
            let owned = script(engine, sequences(engine, &object.details.columns));
            let details = &object.details;
            let ddl = details.ddl_before_data.as_ref().unwrap_or(&details.ddl);
            let ddl = match details.kind {
                ObjectKind::View if matches!(engine, Engine::Mysql | Engine::Mariadb) => {
                    without_definer(engine, ddl)
                }
                _ => ddl.clone(),
            };
            put(&mut out, &format!("{owned}{ddl}\n"))?;
        }
    }
    for table in tables.iter().filter(|t| t.data) {
        check(cancel, WHAT)?;
        report(done, rows, Some(table.table));
        let before = rows;
        let table_progress = |n: u64| report(done, before + n, Some(table.table));
        let written = table_data(session, table, &mut out, table_progress).await;
        rows += written.map_err(|e| stopped(cancel, WHAT, e))?;
        done += 1;
    }
    if req.structure {
        let objects = tables.iter().chain(&views);
        let added = objects.flat_map(|o| o.details.after_data.iter().cloned());
        section(&mut out, script(engine, added.collect()))?;
    }
    section(&mut out, script(engine, foreign_key_checks(engine, true)))?;
    report(done, rows, None);
    out.flush().map_err(write_failed)?;
    Ok(DumpSummary {
        objects: total,
        rows,
        bytes: out.bytes,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::tests::{database, run};

    fn table(name: &str) -> TableRef {
        TableRef {
            schema: "main".into(),
            table: name.into(),
            qualify: false,
        }
    }

    fn node(name: &str, refs: &[&str]) -> (TableRef, Vec<TableRef>) {
        (table(name), refs.iter().copied().map(table).collect())
    }

    fn names(tables: &[TableRef]) -> Vec<&str> {
        tables.iter().map(|t| t.table.as_str()).collect()
    }

    #[test]
    fn referenced_tables_come_first() {
        let chain = [node("c", &["b"]), node("b", &["a"]), node("a", &[])];
        let (order, cycles) = fk_order(Engine::Postgres, &chain);
        assert_eq!(names(&order), ["a", "b", "c"]);
        assert!(cycles.is_empty());
    }

    #[test]
    fn a_cycle_keeps_catalog_order_and_is_reported() {
        let graph = [
            node("c", &["b", "c"]),
            node("a", &["b"]),
            node("b", &["a"]),
            node("d", &["elsewhere"]),
        ];
        let (order, cycles) = fk_order(Engine::Postgres, &graph);
        assert_eq!(names(&order), ["d", "a", "b", "c"]);
        assert_eq!(names(&cycles), ["c", "a", "b"]);
    }

    #[test]
    fn sqlite_matches_referenced_tables_case_insensitively() {
        let graph = [node("child", &["Parent"]), node("parent", &[])];
        let (order, _) = fk_order(Engine::Sqlite, &graph);
        assert_eq!(names(&order), ["parent", "child"]);
        let (order, _) = fk_order(Engine::Postgres, &graph);
        assert_eq!(names(&order), ["child", "parent"]);
    }

    #[test]
    fn header_names_contents_omissions_and_cycles() {
        let req = DumpRequest {
            objects: Vec::new(),
            structure: true,
            data: false,
            drop_existing: true,
        };
        let cycles = [table("a"), table("b\nDROP")];
        let text = header(Engine::Mssql, Some("app"), 0, &req, 1, 2, &cycles);
        assert_eq!(
            text,
            "-- Voltius SQL dump\n-- Engine: SQL Server\n-- Database: app\n\
             -- Created: 1970-01-01 00:00:00 UTC\n-- Contents: Structure of 1 table and 2 views\n\
             -- Existing objects are dropped first\n\
             -- Not included: triggers, routines, grants, schemas, user-defined types and sequences\n\
             -- Foreign keys form cycles through a, b DROP: restoring their rows may need those \
             constraints disabled\n\n"
        );
    }

    fn column(name: &str, default: Option<&str>, extra: Option<&str>) -> ColumnDetail {
        ColumnDetail {
            name: name.into(),
            type_name: "integer".into(),
            nullable: false,
            default: default.map(Into::into),
            primary_key: false,
            extra: extra.map(Into::into),
            comment: None,
            collation: None,
            default_expression: None,
        }
    }

    #[test]
    fn postgres_column_sequences_are_created_and_reset() {
        let columns = [
            column("id", Some("nextval('\"Odd\"\"s''eq\"'::regclass)"), None),
            column("n", None, Some("GENERATED ALWAYS AS IDENTITY")),
            column("plain", Some("0"), None),
        ];
        assert_eq!(
            sequences(Engine::Postgres, &columns),
            ["CREATE SEQUENCE IF NOT EXISTS \"Odd\"\"s'eq\""]
        );
        let kept: Vec<&ColumnDetail> = columns.iter().collect();
        assert_eq!(
            sequence_resets(Engine::Postgres, "\"t\"", &kept),
            [
                "SELECT setval('\"Odd\"\"s''eq\"', COALESCE(MAX(\"id\"), 1), MAX(\"id\") IS NOT NULL) \
                 FROM \"t\"",
                "SELECT setval(pg_get_serial_sequence('\"t\"', 'n'), COALESCE(MAX(\"n\"), 1), \
                 MAX(\"n\") IS NOT NULL) FROM \"t\"",
            ]
        );
        assert!(sequences(Engine::Mysql, &columns).is_empty());
    }

    const SEED: [&str; 5] = [
        "CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES Parent (id), \
         up INTEGER REFERENCES child (id), note TEXT)",
        "CREATE TABLE parent (id INTEGER PRIMARY KEY, name TEXT, twice INTEGER GENERATED ALWAYS AS (id * 2))",
        "CREATE VIEW named AS SELECT id, name FROM parent",
        "INSERT INTO parent (id, name) VALUES (1, 'it''s' || char(10) || 'here'), (2, NULL)",
        "INSERT INTO child (id, parent_id, up, note) VALUES (10, 1, NULL, 'x')",
    ];

    async fn seeded_with(dir: &tempfile::TempDir, seed: &[&str]) -> Box<dyn Session> {
        let mut session = database(dir, false).await;
        for sql in seed {
            run(session.as_mut(), sql).await;
        }
        session.close().await;
        database(dir, true).await
    }

    async fn seeded(dir: &tempfile::TempDir) -> Box<dyn Session> {
        seeded_with(dir, &SEED).await
    }

    fn request(structure: bool, data: bool, drop_existing: bool) -> DumpRequest {
        let object = |name: &str, view: bool| DumpObject {
            table: TableRef {
                qualify: true,
                ..table(name)
            },
            view,
        };
        DumpRequest {
            objects: vec![
                object("child", false),
                object("parent", false),
                object("named", true),
            ],
            structure,
            data,
            drop_existing,
        }
    }

    async fn dumped(
        req: &DumpRequest,
        cancel: &AtomicBool,
        progress: impl FnMut(DumpProgress) + Send,
    ) -> (Result<DumpSummary, DbError>, String) {
        let dir = tempfile::tempdir().unwrap();
        let mut session = seeded(&dir).await;
        let mut out = Vec::new();
        let result = dump(session.as_mut(), req, &mut out, cancel, progress).await;
        (result, String::from_utf8(out).unwrap())
    }

    fn position(sql: &str, needle: &str) -> usize {
        sql.find(needle)
            .unwrap_or_else(|| panic!("{needle} is missing from:\n{sql}"))
    }

    #[tokio::test]
    async fn structure_and_data_in_foreign_key_order() {
        let mut seen = Vec::new();
        let req = request(true, true, true);
        let (result, sql) = dumped(&req, &AtomicBool::new(false), |p| seen.push(p)).await;
        let summary = result.unwrap();
        assert!(
            sql.starts_with("-- Voltius SQL dump\n-- Engine: SQLite\n-- Created: "),
            "{sql}"
        );
        assert!(sql.contains("-- Contents: Structure and data of 2 tables and 1 view\n"));
        let order = [
            "PRAGMA foreign_keys=OFF;\n\nPRAGMA defer_foreign_keys=ON;\n",
            "DROP VIEW IF EXISTS \"named\";",
            "DROP TABLE IF EXISTS \"child\";",
            "DROP TABLE IF EXISTS \"parent\";",
            "CREATE TABLE parent",
            "CREATE TABLE child",
            "CREATE VIEW named",
            "INSERT INTO \"parent\"",
            "INSERT INTO \"child\"",
        ];
        let found: Vec<usize> = order.iter().map(|n| position(&sql, n)).collect();
        assert!(found.is_sorted(), "{sql}");
        assert!(sql.ends_with("INSERT INTO \"child\" (\"id\", \"parent_id\", \"up\", \"note\") VALUES\n(10, 1, NULL, 'x');\n\nPRAGMA foreign_keys=ON;\n\n"), "{sql}");
        assert!(sql.contains(
            "INSERT INTO \"parent\" (\"id\", \"name\") VALUES\n(1, 'it''s\nhere'),\n(2, NULL);\n"
        ));
        assert!(!sql.contains("INSERT INTO \"named\""));
        assert!(
            !sql.contains("\"main\".") && !sql.contains("Foreign keys"),
            "{sql}"
        );
        let bytes = sql.len() as u64;
        assert_eq!(
            (summary.objects, summary.rows, summary.bytes),
            (3, 3, bytes)
        );
        let last = seen.last().unwrap();
        assert_eq!((last.objects_done, last.objects, last.rows), (3, 3, 3));
        assert_eq!(last.current, None);
    }

    #[tokio::test]
    async fn sqlite_triggers_follow_the_data_and_views_follow_the_views_they_read() {
        let seed = [
            "CREATE TABLE item (id INTEGER PRIMARY KEY, up INTEGER REFERENCES item (id))",
            "CREATE TABLE audit (id INTEGER)",
            "CREATE TRIGGER item_audit AFTER INSERT ON item BEGIN INSERT INTO audit VALUES (new.id); END",
            "CREATE VIEW z_base AS SELECT id FROM item",
            "CREATE VIEW a_top AS SELECT id FROM \"z_base\"",
            "INSERT INTO item (id) VALUES (1)",
        ];
        let dir = tempfile::tempdir().unwrap();
        let mut session = seeded_with(&dir, &seed).await;
        let object = |name: &str, view: bool| DumpObject {
            table: table(name),
            view,
        };
        let req = DumpRequest {
            objects: vec![
                object("audit", false),
                object("item", false),
                object("a_top", true),
                object("z_base", true),
            ],
            structure: true,
            data: true,
            drop_existing: true,
        };
        let mut out = Vec::new();
        let cancel = AtomicBool::new(false);
        dump(session.as_mut(), &req, &mut out, &cancel, |_| {})
            .await
            .unwrap();
        let sql = String::from_utf8(out).unwrap();
        assert!(!sql.contains("Not included"), "{sql}");
        assert!(!sql.contains("ALTER TABLE"), "{sql}");
        let order = [
            "DROP VIEW IF EXISTS \"a_top\"",
            "DROP VIEW IF EXISTS \"z_base\"",
            "CREATE TABLE item",
            "CREATE VIEW z_base",
            "CREATE VIEW a_top",
            "INSERT INTO \"item\"",
            "CREATE TRIGGER item_audit",
            "PRAGMA foreign_keys=ON",
        ];
        let found: Vec<usize> = order.iter().map(|n| position(&sql, n)).collect();
        assert!(found.is_sorted(), "{sql}");
        assert_eq!(sql.matches("CREATE TRIGGER").count(), 1, "{sql}");

        let target = tempfile::tempdir().unwrap();
        let mut restored = database(&target, false).await;
        let script = crate::RestoreScript::new(Engine::Sqlite, sql.clone()).unwrap();
        let opts = crate::RestoreOptions {
            transaction: true,
            stop_on_error: true,
        };
        let mut ignore = |_: crate::RestoreProgress| {};
        restored
            .restore_script(&script, &opts, &cancel, &mut ignore)
            .await
            .unwrap();
        let audit = run(restored.as_mut(), "SELECT count(*) FROM audit").await;
        assert_eq!(audit, [[crate::Value::Int(1)]], "{sql}");
        let top = run(restored.as_mut(), "SELECT id FROM a_top").await;
        assert_eq!(top, [[crate::Value::Int(1)]]);
    }

    #[tokio::test]
    async fn data_only_writes_no_ddl() {
        let req = request(false, true, true);
        let (result, sql) = dumped(&req, &AtomicBool::new(false), |_| {}).await;
        assert_eq!(result.unwrap().objects, 2);
        assert!(sql.contains("-- Contents: Data of 2 tables\n"), "{sql}");
        assert!(!sql.contains("Foreign keys"), "{sql}");
        assert!(!sql.contains("CREATE") && !sql.contains("DROP"), "{sql}");
        assert!(position(&sql, "INSERT INTO \"parent\"") < position(&sql, "INSERT INTO \"child\""));
    }

    #[tokio::test]
    async fn nothing_to_dump_is_refused() {
        let req = request(false, false, false);
        let (result, sql) = dumped(&req, &AtomicBool::new(false), |_| {}).await;
        let err = result.unwrap_err();
        assert_eq!(err.message, "Choose structure, data or both to dump");
        assert!(sql.is_empty());
    }

    #[tokio::test]
    async fn cancel_stops_between_tables() {
        let cancel = AtomicBool::new(false);
        let stop = |p: DumpProgress| {
            if p.rows > 0 {
                cancel.store(true, Ordering::SeqCst);
            }
        };
        let (result, sql) = dumped(&request(true, true, false), &cancel, stop).await;
        let err = result.unwrap_err();
        assert_eq!(
            (err.kind, err.message.as_str()),
            (DbErrorKind::Cancelled, "Dump cancelled")
        );
        assert!(sql.contains("INSERT INTO \"parent\""));
        assert!(!sql.contains("INSERT INTO \"child\""));
    }
}
