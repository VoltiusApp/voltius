use crate::describe::{
    comment_on, create_statements, ddl_name, foreign_key_sql, index_sql, own_indexes, quoted_list,
    rule, ColumnDetail, ConstraintDetail, ConstraintKind, ConstraintTarget, IndexDetail,
    TableDetails,
};
use crate::diff::{
    catalog_rows, column_definition, compared, kept_extra, mysql_raw_default, normalise_type,
    type_parts, Change, Note, SchemaSnapshot, SnapshotObject,
};
use crate::dump::check;
use crate::export::string_literal as engine_literal;
use crate::references::incoming_keys;
use crate::restore::statement_failed;
use crate::session::{
    bound_rows, guarded, no_open_transaction, run_all, switches_now, Driver, Guard, Switch, Tx,
};
use crate::sql::{
    bare_tokens, is_mysql, mentions, quote_ident, quote_qualified, quotes, requalify,
    split_statements,
};
use crate::{DbError, DbErrorKind, Engine, Session, TableRef, Value};
use serde::{Deserialize, Serialize};
use std::iter;
use std::sync::atomic::AtomicBool;

const WHAT: &str = "Design";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableDesign {
    pub table: TableRef,
    pub original: Option<String>,
    pub base_ddl: Option<String>,
    pub comment: Option<String>,
    pub columns: Vec<DesignColumn>,
    pub constraints: Vec<DesignConstraint>,
    pub indexes: Vec<DesignIndex>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignColumn {
    pub original: Option<u32>,
    pub name: String,
    pub type_name: String,
    pub nullable: bool,
    pub default: Option<String>,
    pub identity: bool,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignConstraint {
    pub original: Option<u32>,
    pub kind: ConstraintKind,
    pub name: Option<String>,
    pub columns: Vec<String>,
    pub references: Option<ConstraintTarget>,
    pub expression: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignIndex {
    pub original: Option<u32>,
    pub name: String,
    pub columns: Vec<String>,
    pub unique: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignPlan {
    pub statements: Vec<String>,
    pub script: Vec<String>,
    pub renames: Vec<Rename>,
    pub changes: Vec<Change>,
    pub notes: Vec<Note>,
    pub also_changes: Vec<TableRef>,
    pub transactional: bool,
    pub rebuild: bool,
    pub blocked: Option<Note>,
}

impl DesignPlan {
    fn new(engine: Engine, statements: Vec<String>) -> Self {
        let mysql = is_mysql(engine);
        let notes = if mysql {
            vec![Note::ImplicitCommit]
        } else {
            Vec::new()
        };
        Self {
            script: statements.clone(),
            statements,
            notes,
            transactional: !mysql,
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rename {
    pub what: RenameKind,
    pub from: String,
    pub to: String,
}

impl Rename {
    fn of_table_or_column(&self) -> bool {
        matches!(self.what, RenameKind::Table | RenameKind::Column)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RenameKind {
    Table,
    Column,
    Constraint,
    Index,
}

pub fn create_plan(engine: Engine, design: &TableDesign) -> DesignPlan {
    let details = designed(engine, design);
    let table = &design.table;
    let suffix = text(&design.comment)
        .filter(|_| is_mysql(engine))
        .map(|c| format!(" COMMENT={}", engine_literal(engine, c)))
        .unwrap_or_default();
    let mut statements = create_statements(engine, table, &details, "TABLE", &suffix);
    statements.extend(comment_statements(engine, table, None, &details));
    DesignPlan::new(engine, statements)
}

fn designed(engine: Engine, design: &TableDesign) -> TableDetails {
    let columns = design
        .columns
        .iter()
        .map(|c| designed_column(engine, design, c, None));
    let constraints = design.constraints.iter();
    TableDetails {
        columns: columns.collect(),
        constraints: constraints.map(|c| constraint_detail(engine, c)).collect(),
        indexes: design.indexes.iter().map(index_detail).collect(),
        comment: design.comment.clone(),
        ..TableDetails::default()
    }
}

pub async fn plan(
    session: &mut dyn Session,
    design: &TableDesign,
    cancel: &AtomicBool,
) -> Result<DesignPlan, DbError> {
    let engine = session.engine();
    let Some(original) = &design.original else {
        return Ok(create_plan(engine, design));
    };
    let table = sibling(&design.table, original.clone());
    let old = session.describe_table(&table).await?;
    let base = design.base_ddl.as_deref().map(|d| stable_ddl(engine, d));
    if base != Some(stable_ddl(engine, &old.ddl)) {
        return Err(stale());
    }
    let mut dependents: Vec<SnapshotObject> = Vec::new();
    let mut other_schemas: Vec<String> = Vec::new();
    for key in incoming_keys(session, &table, cancel).await? {
        if key.schema != table.schema {
            let name = format!("{}.{}", key.schema, key.table);
            if !other_schemas.contains(&name) {
                other_schemas.push(name);
            }
            continue;
        }
        let known = dependents.iter().any(|d| d.table.table == key.table);
        if known || key.table == table.table {
            continue;
        }
        check(cancel, WHAT)?;
        let source = TableRef {
            schema: key.schema,
            table: key.table,
            qualify: true,
        };
        let details = session.describe_table(&source).await?;
        dependents.push(SnapshotObject {
            table: source,
            view: false,
            details,
        });
    }
    let rows = match dependent_views_sql(engine, &table) {
        Some(sql) => catalog_rows(session, &sql, cancel).await?,
        None => Vec::new(),
    };
    let (mut views, mut readers) = (Vec::new(), Vec::new());
    for row in rows {
        let sql = row.get(1).map(Value::text);
        if sql
            .as_ref()
            .is_some_and(|s| !mentions(engine, s, &table.table))
        {
            continue;
        }
        if row.get(2).is_none_or(Value::truthy) {
            views.extend(row.first().map(Value::text));
        }
        readers.extend(sql);
    }
    let found = Dependents {
        tables: &dependents,
        views,
        readers,
        other_schemas,
    };
    alter_plan(engine, &old, design, found)
}

// MySQL's DDL carries the next AUTO_INCREMENT value, which every insert moves.
fn stable_ddl(engine: Engine, ddl: &str) -> String {
    const OPTION: &str = " AUTO_INCREMENT=";
    if !is_mysql(engine) {
        return ddl.to_owned();
    }
    let mut out = String::with_capacity(ddl.len());
    let mut rest = ddl;
    while let Some(at) = rest.find(OPTION) {
        let after = &rest[at + OPTION.len()..];
        let digits = after.len() - after.trim_start_matches(|c: char| c.is_ascii_digit()).len();
        out.push_str(&rest[..at]);
        if digits == 0 {
            out.push_str(OPTION);
        }
        rest = &after[digits..];
    }
    out.push_str(rest);
    out
}

fn stale() -> DbError {
    let message = "The table changed since the designer opened it. Reload it and try again.";
    DbError::new(DbErrorKind::Stale, message)
}

fn dependent_views_sql(engine: Engine, table: &TableRef) -> Option<String> {
    let name = quote_qualified(engine, &table.schema, &table.table);
    let name = engine_literal(engine, &name);
    match engine {
        Engine::Postgres => Some(format!(
            "SELECT DISTINCT v.relname FROM pg_catalog.pg_depend d \
             JOIN pg_catalog.pg_rewrite r ON r.oid = d.objid \
             JOIN pg_catalog.pg_class v ON v.oid = r.ev_class \
             WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass \
             AND d.refclassid = 'pg_catalog.pg_class'::regclass \
             AND d.refobjid = to_regclass({name}) ORDER BY 1"
        )),
        Engine::Mssql => Some(format!(
            "SELECT DISTINCT v.name FROM sys.sql_expression_dependencies d \
             JOIN sys.views v ON v.object_id = d.referencing_id \
             WHERE d.referenced_id = OBJECT_ID({name}) ORDER BY v.name"
        )),
        Engine::Sqlite => Some(format!(
            "SELECT name, sql, type = 'view' FROM sqlite_master \
             WHERE type IN ('view', 'trigger') AND tbl_name <> {} AND sql IS NOT NULL ORDER BY name",
            engine_literal(engine, &table.table)
        )),
        Engine::Mysql | Engine::Mariadb => None,
    }
}

#[derive(Default)]
pub struct Dependents<'a> {
    pub tables: &'a [SnapshotObject],
    pub views: Vec<String>,
    pub readers: Vec<String>,
    pub other_schemas: Vec<String>,
}

pub fn alter_plan(
    engine: Engine,
    old: &TableDetails,
    design: &TableDesign,
    found: Dependents,
) -> Result<DesignPlan, DbError> {
    let table = &design.table;
    let pairs = Pairs::new(old, design)?;
    let Renamed {
        renames,
        after,
        dependents,
    } = renamed_table(engine, old, design, &pairs, found.tables);
    let new = wanted(engine, design, &after, &pairs);
    let snapshot = |details: &TableDetails| {
        let object = SnapshotObject {
            table: table.clone(),
            view: false,
            details: details.clone(),
        };
        SchemaSnapshot {
            engine,
            schema: table.schema.clone(),
            objects: iter::once(object)
                .chain(dependents.iter().cloned())
                .collect(),
            types: Vec::new(),
        }
    };
    let diff = compared(&snapshot(&new), &snapshot(&after), true);
    let notes = || diff.entries.iter().flat_map(|e| &e.notes);
    let rebuild = notes().any(|n| *n == Note::SqliteRebuild);
    let all = || diff.entries.iter().flat_map(|e| &e.changes);
    let touched = |d: &SnapshotObject| {
        let name = &d.table.table;
        let rebuilt = |c: &Change| matches!(c, Change::Rebuilt { table, .. } if table == name);
        let entry = diff.entries.iter().any(|e| e.object.table == *name);
        !rebuild && (entry || all().any(rebuilt))
    };
    let also_changes: Vec<TableRef> = dependents
        .iter()
        .filter(|&d| touched(d))
        .map(|d| d.table.clone())
        .collect();
    let listed = |c: &&Change| match c {
        Change::Rebuilt { table, .. } => !also_changes.iter().any(|t| t.table == *table),
        _ => true,
    };
    let changes: Vec<Change> = all().filter(listed).cloned().collect();
    let texts = described_texts(old, &new, &dependents, &found.readers);
    let (statements, blocked) = if rebuild {
        let kept = design.columns.iter().zip(&pairs.columns);
        let kept =
            kept.filter_map(|(c, at)| at.map(|i| (old.columns[i].name.clone(), c.name.clone())));
        let kept: Vec<(String, String)> = kept.collect();
        let from = original(design);
        let statements = sqlite_rebuild(table, from, old, &new, &kept);
        let moved = moved_rows(table, from, &new, &kept);
        let incoming = dependents.iter().flat_map(|d| &d.details.constraints);
        let incoming = incoming.filter(|c| {
            let target = c.references.as_ref();
            target.is_some_and(|r| r.schema == table.schema && r.table == table.table)
        });
        let shape = statements.iter().filter(|s| !moved.contains(*s));
        let shape = shape.chain(incoming.map(|c| &c.definition));
        let shape: Vec<String> = shape.chain(&found.readers).cloned().collect();
        let lost = lost_features(old);
        let blocked = if lost.is_empty() {
            stale_rename(engine, &renames, &shape, &texts)
        } else {
            Some(Note::SqliteRebuildLoses { features: lost })
        };
        (statements, blocked)
    } else {
        let picked: Vec<usize> = (0..diff.entries.len()).collect();
        let mut later = diff.statements(&picked);
        let comments = comment_statements(engine, table, Some(&after), &new);
        let comments: Vec<String> = comments
            .into_iter()
            .filter(|c| !later.contains(c))
            .collect();
        later.extend(comments);
        let blocked = referencing_mismatch(engine, table, &after, &new, &dependents)
            .or_else(|| stale_rename(engine, &renames, &later, &texts));
        let mut statements: Vec<String> = renames
            .iter()
            .map(|r| rename_sql(engine, table, &after, r))
            .collect();
        statements.extend(later);
        (statements, blocked)
    };
    let script = if rebuild {
        rebuild_script(table, &statements)
    } else {
        statements.clone()
    };

    let mut plan = DesignPlan::new(engine, statements);
    for note in notes() {
        if *note != Note::SqliteRebuild && !plan.notes.contains(note) {
            plan.notes.push(note.clone());
        }
    }
    let reshaped =
        |c: &Change| matches!(c, Change::ColumnType { .. } | Change::ColumnRemoved { .. });
    let reshaped = changes.iter().any(reshaped) || renames.iter().any(Rename::of_table_or_column);
    if reshaped && !found.views.is_empty() {
        let views = Note::DependentViews { views: found.views };
        plan.notes.push(views);
    }
    if !found.other_schemas.is_empty() {
        let tables = Note::ReferencedFromOtherSchemas {
            tables: found.other_schemas,
        };
        plan.notes.push(tables);
    }
    Ok(DesignPlan {
        script,
        renames,
        changes,
        also_changes,
        rebuild,
        blocked,
        ..plan
    })
}

fn described_texts<'a>(
    old: &'a TableDetails,
    new: &'a TableDetails,
    dependents: &'a [SnapshotObject],
    readers: &'a [String],
) -> Vec<&'a str> {
    let columns = new.columns.iter().flat_map(|c| [&c.default, &c.extra]);
    let indexes = new.indexes.iter().map(|i| &i.definition);
    let theirs = dependents.iter().flat_map(|d| &d.details.constraints);
    let keys = new.constraints.iter().chain(theirs).map(|c| &c.definition);
    let all = columns.chain(indexes).flatten().chain(keys);
    let all = all.chain(&old.after_data).chain(readers);
    all.map(String::as_str)
        .filter(|t| !t.trim().is_empty())
        .collect()
}

// MySQL re-adds a lifted key only if both ends share a type (string lengths aside), and nothing
// rolls the drop back.
fn referencing_mismatch(
    engine: Engine,
    table: &TableRef,
    after: &TableDetails,
    new: &TableDetails,
    dependents: &[SnapshotObject],
) -> Option<Note> {
    if !is_mysql(engine) {
        return None;
    }
    let ty = |details: &TableDetails, name: &str| {
        let column = details.columns.iter().find(|c| c.name == name)?;
        let ty = normalise_type(engine, &column.type_name);
        let (base, _) = type_parts(&ty);
        let sized = matches!(base.as_str(), "char" | "varchar" | "binary" | "varbinary");
        Some(if sized { base } else { ty })
    };
    dependents.iter().find_map(|d| {
        let keys = d.details.constraints.iter();
        let keys = keys.filter_map(|c| Some((c, c.references.as_ref()?)));
        let keys = keys.filter(|(_, r)| r.schema == table.schema && r.table == table.table);
        let mut pairs = keys.flat_map(|(c, r)| c.columns.iter().zip(&r.columns));
        let mismatch = pairs.find(|&(child, parent)| {
            let now = ty(new, parent);
            now.is_some() && now != ty(after, parent) && now != ty(&d.details, child)
        })?;
        Some(Note::ReferencingTypeMismatch {
            table: d.table.table.clone(),
            column: mismatch.0.clone(),
        })
    })
}

fn sibling(table: &TableRef, name: String) -> TableRef {
    TableRef {
        table: name,
        ..table.clone()
    }
}

fn rebuilt_table(table: &TableRef) -> TableRef {
    sibling(table, format!("voltius_new_{}", table.table))
}

// Without an INTEGER PRIMARY KEY the rowid is no column, so the copy carries it by name.
fn moved_rows(
    table: &TableRef,
    from: &str,
    new: &TableDetails,
    kept: &[(String, String)],
) -> Vec<String> {
    let engine = Engine::Sqlite;
    let old = ddl_name(engine, &sibling(table, from.to_owned()));
    let rowid = (!rowid_alias(new)).then(|| ("rowid".to_owned(), "rowid".to_owned()));
    let named = kept
        .iter()
        .map(|(o, n)| (quote_ident(engine, o), quote_ident(engine, n)));
    let (sources, targets): (Vec<String>, Vec<String>) = rowid.into_iter().chain(named).unzip();
    let copy = (!targets.is_empty()).then(|| {
        format!(
            "INSERT INTO {} ({}) SELECT {} FROM {old}",
            ddl_name(engine, &rebuilt_table(table)),
            targets.join(", "),
            sources.join(", ")
        )
    });
    copy.into_iter()
        .chain(iter::once(format!("DROP TABLE {old}")))
        .collect()
}

fn rowid_alias(details: &TableDetails) -> bool {
    let primary = |c: &&ConstraintDetail| c.kind == ConstraintKind::PrimaryKey;
    let key = details.constraints.iter().find(primary);
    let [column] = key.map_or(&[][..], |k| k.columns.as_slice()) else {
        return false;
    };
    let integer = |c: &&ColumnDetail| c.type_name.eq_ignore_ascii_case("INTEGER");
    details
        .columns
        .iter()
        .filter(integer)
        .any(|c| c.name == *column)
}

fn lost_features(old: &TableDetails) -> Vec<String> {
    let engine = Engine::Sqlite;
    let create = split_statements(engine, &old.ddl).into_iter().next();
    let tokens = bare_tokens(engine, create.map_or("", |at| &old.ddl[at]));
    let mut found: Vec<String> = Vec::new();
    for (i, token) in tokens.iter().enumerate() {
        let next = tokens.get(i + 1).map(String::as_str);
        let feature = match (token.as_str(), next) {
            ("VIRTUAL", _) if i == 1 => "VIRTUAL TABLE",
            ("WITHOUT", Some("ROWID")) => "WITHOUT ROWID",
            ("ON", Some("CONFLICT")) => "ON CONFLICT",
            ("AS", Some("(")) => "GENERATED",
            (
                word @ ("CHECK" | "AUTOINCREMENT" | "COLLATE" | "STRICT" | "DEFERRABLE" | "MATCH"
                | "CONSTRAINT" | "GENERATED"),
                _,
            ) => word,
            _ => continue,
        };
        if !found.iter().any(|f| f == feature) {
            found.push(feature.to_owned());
        }
    }
    found
}

pub(crate) fn sqlite_rebuild(
    table: &TableRef,
    from: &str,
    old: &TableDetails,
    new: &TableDetails,
    kept: &[(String, String)],
) -> Vec<String> {
    let engine = Engine::Sqlite;
    let (automatic, indexes): (Vec<&IndexDetail>, Vec<&IndexDetail>) =
        own_indexes(new).partition(|i| i.name.starts_with("sqlite_autoindex_"));
    let unique = automatic.into_iter().map(|i| {
        let unique = DesignConstraint {
            original: None,
            kind: ConstraintKind::Unique,
            name: None,
            columns: i.columns.clone(),
            references: None,
            expression: None,
        };
        constraint_detail(engine, &unique)
    });
    let shape = TableDetails {
        constraints: new.constraints.iter().cloned().chain(unique).collect(),
        indexes: Vec::new(),
        ..new.clone()
    };
    let temporary = rebuilt_table(table);
    let mut statements = create_statements(engine, &temporary, &shape, "TABLE", "");
    statements.extend(moved_rows(table, from, new, kept));
    let name = ddl_name(engine, table);
    let renamed = quote_ident(engine, &table.table);
    let temporary = ddl_name(engine, &temporary);
    statements.push(format!("ALTER TABLE {temporary} RENAME TO {renamed}"));
    statements.extend(indexes.into_iter().map(|i| index_sql(engine, &name, i)));
    statements.extend(old.after_data.iter().cloned());
    statements
}

#[derive(Debug, Clone)]
pub struct DesignRun {
    pub table: TableRef,
    pub statements: Vec<String>,
    pub transactional: bool,
    pub rebuild: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignOutcome {
    pub done: u32,
    pub error: Option<String>,
    pub remaining: Vec<String>,
}

pub async fn apply(
    session: &mut dyn Session,
    design: &TableDesign,
    expected: &[String],
    cancel: &AtomicBool,
) -> Result<DesignOutcome, DbError> {
    let planned = plan(session, design, cancel).await?;
    if planned.blocked.is_some() {
        let message = "These changes are blocked. Review the notes in the preview.";
        return Err(DbError::new(DbErrorKind::Blocked, message));
    }
    if planned.statements != expected {
        let message = "The changes no longer match the preview. Review them again.";
        return Err(DbError::new(DbErrorKind::Changed, message));
    }
    let run = DesignRun {
        table: design.table.clone(),
        statements: planned.statements,
        transactional: planned.transactional,
        rebuild: planned.rebuild,
    };
    session.run_design(&run, cancel).await
}

fn broken_keys(table: &str) -> String {
    format!(
        "SELECT 1 FROM sqlite_master m, pragma_foreign_key_check(m.name) \
         WHERE m.type = 'table' AND (m.name = {table} COLLATE NOCASE OR EXISTS (\
         SELECT 1 FROM pragma_foreign_key_list(m.name) f WHERE f.\"table\" = {table} COLLATE NOCASE)) \
         LIMIT 1"
    )
}

// legacy_alter_table: the copy's rename must not re-parse views reading the old table.
fn rebuild_switches(during: bool) -> Vec<String> {
    let legacy = Switch::LEGACY_ALTER_TABLE.to(during);
    vec![Switch::SQLITE_FOREIGN_KEYS.to(!during), legacy]
}

fn rebuild_script(table: &TableRef, statements: &[String]) -> Vec<String> {
    let (begin, commit) = Tx::new(Engine::Sqlite, false, false).ends();
    let check = broken_keys(&engine_literal(Engine::Sqlite, &table.table));
    let mut script = rebuild_switches(true);
    script.push(begin.to_owned());
    script.extend(statements.iter().cloned());
    script.extend([check, commit.to_owned()]);
    script.extend(rebuild_switches(false));
    script
}

pub(crate) async fn run<D: Driver>(
    driver: &mut D,
    engine: Engine,
    run: &DesignRun,
    cancel: &AtomicBool,
) -> Result<DesignOutcome, DbError> {
    no_open_transaction(driver).await?;
    let legacy = Switch::LEGACY_ALTER_TABLE;
    let (saved, switched) = match Switch::foreign_keys(engine) {
        Some(keys) if run.rebuild => (vec![keys, legacy], rebuild_switches(true)),
        Some(keys) if !run.transactional => (vec![keys], Vec::new()),
        _ => (Vec::new(), Vec::new()),
    };
    let resets = switches_now(driver, &saved).await?;
    let result = match run_all(driver, &switched).await {
        Ok(()) => statements(driver, engine, run, cancel).await,
        Err(e) => Err(e),
    };
    let restored = run_all(driver, &resets).await;
    match (result, restored) {
        (Ok(mut outcome), Err(e)) if !run.transactional => {
            outcome.error = outcome.error.or(Some(e.message));
            Ok(outcome)
        }
        (result, restored) => result.and_then(|outcome| restored.map(|()| outcome)),
    }
}

async fn statements<D: Driver>(
    driver: &mut D,
    engine: Engine,
    run: &DesignRun,
    cancel: &AtomicBool,
) -> Result<DesignOutcome, DbError> {
    if run.transactional {
        let tx = Some(Guard::Tx(Tx::new(engine, false, false)));
        return guarded!(driver, tx, every_statement(driver, run, cancel));
    }
    let (done, result) = each(driver, &run.statements, cancel).await;
    Ok(DesignOutcome {
        done,
        error: result.err().map(|e| e.message),
        remaining: run.statements[done as usize..].to_vec(),
    })
}

async fn every_statement<D: Driver>(
    driver: &mut D,
    run: &DesignRun,
    cancel: &AtomicBool,
) -> Result<DesignOutcome, DbError> {
    let (done, result) = each(driver, &run.statements, cancel).await;
    result?;
    if run.rebuild {
        let table = Some(run.table.table.clone());
        let (broken, _) = bound_rows(driver, &broken_keys("?1"), &[table]).await?;
        if !broken.is_empty() {
            let message = format!(
                "Rebuilding {} would leave rows that break a foreign key, so nothing was changed",
                run.table.table
            );
            return Err(DbError::new(DbErrorKind::Other, message));
        }
    }
    Ok(DesignOutcome {
        done,
        ..DesignOutcome::default()
    })
}

async fn each<D: Driver>(
    driver: &mut D,
    statements: &[String],
    cancel: &AtomicBool,
) -> (u32, Result<(), DbError>) {
    for (done, sql) in (0u32..).zip(statements) {
        if let Err(e) = check(cancel, WHAT) {
            return (done, Err(e));
        }
        if let Err(e) = driver.batch(sql).await {
            return (done, Err(statement_failed(e, done + 1, sql)));
        }
    }
    (statements.len() as u32, Ok(()))
}

struct Pairs {
    columns: Vec<Option<usize>>,
    constraints: Vec<Option<usize>>,
    indexes: Vec<Option<usize>>,
}

impl Pairs {
    fn new(old: &TableDetails, design: &TableDesign) -> Result<Self, DbError> {
        let constraints = design.constraints.iter().map(|c| c.original);
        Ok(Self {
            columns: paired(&old.columns, design.columns.iter().map(|c| c.original))?,
            constraints: paired(&old.constraints, constraints)?,
            indexes: paired(&old.indexes, design.indexes.iter().map(|i| i.original))?,
        })
    }
}

fn paired<T>(
    list: &[T],
    at: impl Iterator<Item = Option<u32>>,
) -> Result<Vec<Option<usize>>, DbError> {
    let at = at.map(|at| match at.map(|i| i as usize) {
        Some(i) if i >= list.len() => Err(stale()),
        at => Ok(at),
    });
    at.collect()
}

fn original(design: &TableDesign) -> &str {
    design.original.as_deref().unwrap_or(&design.table.table)
}

fn own_target(design: &TableDesign, target: &ConstraintTarget) -> bool {
    target.schema == design.table.schema && target.table == original(design)
}

struct Renamed {
    renames: Vec<Rename>,
    after: TableDetails,
    dependents: Vec<SnapshotObject>,
}

fn renamed_table(
    engine: Engine,
    old: &TableDetails,
    design: &TableDesign,
    pairs: &Pairs,
    dependents: &[SnapshotObject],
) -> Renamed {
    let table = &design.table;
    let mut renames = Vec::new();
    renamed(
        &mut renames,
        RenameKind::Table,
        original(design),
        &table.table,
    );
    for (column, at) in design.columns.iter().zip(&pairs.columns) {
        if let Some(i) = *at {
            let from = &old.columns[i].name;
            renamed(&mut renames, RenameKind::Column, from, &column.name);
        }
    }
    let mut after = old.clone();
    let moved = |name: &String| {
        let mut columns = renames.iter().filter(|r| r.what == RenameKind::Column);
        let found = columns.find(|r| r.from == *name);
        found.map_or_else(|| name.clone(), |r| r.to.clone())
    };
    let all_moved = |names: &[String]| names.iter().map(moved).collect::<Vec<_>>();
    for column in &mut after.columns {
        column.name = moved(&column.name);
    }
    let follow = |target: &mut ConstraintTarget| {
        if own_target(design, target) {
            target.table = table.table.clone();
            target.columns = all_moved(&target.columns);
        }
    };
    for constraint in &mut after.constraints {
        constraint.columns = all_moved(&constraint.columns);
        constraint.references.iter_mut().for_each(&follow);
    }
    let mut dependents = dependents.to_vec();
    let theirs = dependents
        .iter_mut()
        .flat_map(|d| &mut d.details.constraints);
    theirs
        .filter_map(|c| c.references.as_mut())
        .for_each(&follow);
    for index in &mut after.indexes {
        index.columns = all_moved(&index.columns);
        index.included = all_moved(&index.included);
    }
    for (constraint, at) in design.constraints.iter().zip(&pairs.constraints) {
        let Some(i) = *at else { continue };
        let (Some(from), Some(to)) = (&old.constraints[i].name, &constraint.name) else {
            continue;
        };
        let kind = Some(old.constraints[i].kind);
        if renames_in_place(engine, kind) && renamed(&mut renames, RenameKind::Constraint, from, to)
        {
            after.constraints[i].name = Some(to.clone());
            let backing = after.indexes.iter_mut().filter(|x| x.name == *from);
            backing.for_each(|x| x.name = to.clone());
        }
    }
    for (index, at) in design.indexes.iter().zip(&pairs.indexes) {
        let Some(i) = *at else { continue };
        let from = &old.indexes[i].name;
        if renames_in_place(engine, None)
            && renamed(&mut renames, RenameKind::Index, from, &index.name)
        {
            after.indexes[i].name = index.name.clone();
        }
    }
    Renamed {
        renames,
        after,
        dependents,
    }
}

fn wanted(
    engine: Engine,
    design: &TableDesign,
    after: &TableDetails,
    pairs: &Pairs,
) -> TableDetails {
    let columns = design
        .columns
        .iter()
        .zip(&pairs.columns)
        .map(|(column, at)| {
            let described = at.map(|i| &after.columns[i]);
            match described {
                Some(d) if kept_column(engine, column, d) => d.clone(),
                _ => stored(engine, designed_column(engine, design, column, described)),
            }
        });
    let retargeted = |c: &DesignConstraint| {
        let references = c.references.clone().map(|r| {
            if own_target(design, &r) {
                ConstraintTarget {
                    table: design.table.table.clone(),
                    ..r
                }
            } else {
                r
            }
        });
        DesignConstraint {
            references,
            ..c.clone()
        }
    };
    let constraints = design.constraints.iter().zip(&pairs.constraints);
    let constraints: Vec<ConstraintDetail> = constraints
        .map(|(c, at)| {
            let built = constraint_detail(engine, &retargeted(c));
            match at.map(|i| &after.constraints[i]) {
                Some(d) if kept_constraint(engine, c, &built, d) => d.clone(),
                _ => built,
            }
        })
        .collect();
    let own: Vec<&IndexDetail> = own_indexes(after).collect();
    let names: Vec<&str> = constraints
        .iter()
        .filter_map(|c| c.name.as_deref())
        .collect();
    let carried = after.indexes.iter().enumerate().filter(|(i, index)| {
        let owned = own.iter().any(|o| std::ptr::eq(*o, *index));
        let backed = index.primary || names.contains(&index.name.as_str());
        !pairs.indexes.contains(&Some(*i)) && !owned && backed
    });
    let carried = carried.map(|(_, index)| index.clone());
    let indexes = design
        .indexes
        .iter()
        .zip(&pairs.indexes)
        .map(|(index, at)| match at.map(|i| &after.indexes[i]) {
            Some(d) if kept_index(index, d) => d.clone(),
            _ => built_index(engine, &design.table, index),
        });
    TableDetails {
        columns: columns.collect(),
        indexes: carried.chain(indexes).collect(),
        constraints,
        comment: design.comment.clone(),
        ..after.clone()
    }
}

// Generated SQL quotes every name, so only described text can name the old one bare.
fn stale_rename(
    engine: Engine,
    renames: &[Rename],
    statements: &[String],
    texts: &[&str],
) -> Option<Note> {
    let reads = |sql: &str, name: &str| {
        let described = |t: &&str| sql.contains(*t) && mentions(engine, t, name);
        quotes(engine, sql, name) || texts.iter().any(described)
    };
    let stale =
        |r: &&Rename| r.of_table_or_column() && statements.iter().any(|s| reads(s, &r.from));
    let found = renames.iter().find(stale)?;
    Some(Note::RenameThenChange {
        column: found.from.clone(),
    })
}

fn renamed(renames: &mut Vec<Rename>, what: RenameKind, from: &str, to: &str) -> bool {
    let differs = from != to;
    if differs {
        renames.push(Rename {
            what,
            from: from.to_owned(),
            to: to.to_owned(),
        });
    }
    differs
}

fn renames_in_place(engine: Engine, kind: Option<ConstraintKind>) -> bool {
    match engine {
        Engine::Sqlite => false,
        Engine::Mysql | Engine::Mariadb => kind.is_none_or(|k| k == ConstraintKind::Unique),
        Engine::Postgres | Engine::Mssql => true,
    }
}

fn kept_column(engine: Engine, design: &DesignColumn, described: &ColumnDetail) -> bool {
    let ty = |name: &str| normalise_type(engine, name);
    design.name == described.name
        && ty(&design.type_name) == ty(&described.type_name)
        && design.nullable == described.nullable
        && text(&design.default) == described.default_expression.as_deref()
        && design.identity == is_identity(described.extra.as_deref())
        && text(&design.comment) == text(&described.comment)
}

fn kept_index(design: &DesignIndex, described: &IndexDetail) -> bool {
    design.name == described.name
        && design.columns == described.columns
        && design.unique == described.unique
}

// MySQL names every primary key PRIMARY, whatever it is given.
fn kept_constraint(
    engine: Engine,
    design: &DesignConstraint,
    built: &ConstraintDetail,
    described: &ConstraintDetail,
) -> bool {
    let primary = built.kind == ConstraintKind::PrimaryKey;
    let named = built.name == described.name || (is_mysql(engine) && primary);
    let written = match described.kind {
        ConstraintKind::Check => Some(check_body(&described.definition)),
        ConstraintKind::Exclusion => Some(described.definition.trim()),
        _ => None,
    };
    let expression = design.expression.as_deref().map(str::trim);
    built.kind == described.kind
        && named
        && built.columns == described.columns
        && built.references == described.references
        && written.is_none_or(|w| expression == Some(w))
}

// The designer edits what is inside CHECK ( ); a definition with more around it stays whole.
pub(crate) fn check_body(definition: &str) -> &str {
    let inner = definition.strip_prefix("CHECK (");
    let inner = inner.and_then(|d| d.strip_suffix(')'));
    inner.unwrap_or(definition).trim()
}

fn rename_sql(engine: Engine, table: &TableRef, after: &TableDetails, rename: &Rename) -> String {
    let name = ddl_name(engine, table);
    let from = quote_ident(engine, &rename.from);
    let to = quote_ident(engine, &rename.to);
    match (engine, rename.what) {
        (Engine::Mssql, _) => sp_rename(table, rename),
        (_, RenameKind::Table) => {
            let old = ddl_name(engine, &sibling(table, rename.from.clone()));
            if is_mysql(engine) {
                format!("RENAME TABLE {old} TO {to}")
            } else {
                format!("ALTER TABLE {old} RENAME TO {to}")
            }
        }
        (Engine::Mysql | Engine::Mariadb, RenameKind::Column) => {
            let column = after.columns.iter().find(|c| c.name == rename.to);
            let definition = column.map(|c| mysql_definition(engine, table, c));
            let definition = definition.unwrap_or_default();
            format!("ALTER TABLE {name} CHANGE COLUMN {from} {definition}")
        }
        (Engine::Mysql | Engine::Mariadb, _) => {
            format!("ALTER TABLE {name} RENAME INDEX {from} TO {to}")
        }
        (_, RenameKind::Column) => format!("ALTER TABLE {name} RENAME COLUMN {from} TO {to}"),
        (_, RenameKind::Constraint) => {
            format!("ALTER TABLE {name} RENAME CONSTRAINT {from} TO {to}")
        }
        (_, RenameKind::Index) => {
            let index = quote_qualified(engine, &table.schema, &rename.from);
            format!("ALTER INDEX {index} RENAME TO {to}")
        }
    }
}

fn sp_rename(table: &TableRef, rename: &Rename) -> String {
    let engine = Engine::Mssql;
    let schema = quote_ident(engine, &table.schema);
    let (owner, kind) = match rename.what {
        RenameKind::Table => (schema, None),
        RenameKind::Column => (ddl_name(engine, table), Some("COLUMN")),
        RenameKind::Constraint => (schema, Some("OBJECT")),
        RenameKind::Index => (ddl_name(engine, table), Some("INDEX")),
    };
    let literal = |value: &str| engine_literal(engine, value);
    let path = format!("{owner}.{}", quote_ident(engine, &rename.from));
    let kind = kind
        .map(|k| format!(", {}", literal(k)))
        .unwrap_or_default();
    format!(
        "EXEC sp_rename {}, {}{kind}",
        literal(&path),
        literal(&rename.to)
    )
}

fn text(comment: &Option<String>) -> Option<&str> {
    comment.as_deref().filter(|c| !c.trim().is_empty())
}

pub(crate) fn identity_extra(engine: Engine) -> Option<&'static str> {
    match engine {
        Engine::Postgres => Some("GENERATED BY DEFAULT AS IDENTITY"),
        Engine::Mysql | Engine::Mariadb => Some("AUTO_INCREMENT"),
        Engine::Mssql => Some("IDENTITY(1,1)"),
        Engine::Sqlite => None,
    }
}

fn is_identity(extra: Option<&str>) -> bool {
    let extra = extra.unwrap_or_default().to_ascii_uppercase();
    let identity = extra.contains("AS IDENTITY") || extra.starts_with("IDENTITY(");
    identity || extra.contains("AUTO_INCREMENT")
}

pub(crate) fn column_detail(
    engine: Engine,
    design: &DesignColumn,
    described: Option<&ColumnDetail>,
) -> ColumnDetail {
    let kept = described.filter(|d| is_identity(d.extra.as_deref()) == design.identity);
    let extra = match kept {
        Some(d) => d.extra.clone(),
        None if design.identity => identity_extra(engine).map(str::to_owned),
        None => None,
    };
    // SQLite numbers a column itself only when it is an INTEGER primary key.
    let rowid = engine == Engine::Sqlite && design.identity;
    let default = text(&design.default).filter(|_| !design.identity);
    ColumnDetail {
        name: design.name.clone(),
        type_name: if rowid {
            "integer".to_owned()
        } else {
            design.type_name.clone()
        },
        nullable: design.nullable,
        default: default.map(str::to_owned),
        primary_key: described.is_some_and(|d| d.primary_key),
        extra,
        comment: text(&design.comment).map(str::to_owned),
        collation: described.and_then(|d| d.collation.clone()),
        default_expression: default.map(str::to_owned),
    }
}

fn designed_column(
    engine: Engine,
    design: &TableDesign,
    column: &DesignColumn,
    described: Option<&ColumnDetail>,
) -> ColumnDetail {
    let key = |c: &DesignConstraint| {
        c.kind == ConstraintKind::PrimaryKey && c.columns.contains(&column.name)
    };
    ColumnDetail {
        primary_key: design.constraints.iter().any(key),
        ..column_detail(engine, column, described)
    }
}

fn stored(engine: Engine, column: ColumnDetail) -> ColumnDetail {
    if engine != Engine::Mysql {
        return column;
    }
    let sql = column.default.as_deref();
    let sql = sql.filter(|d| !d.eq_ignore_ascii_case("NULL"));
    let (default, generated) = match sql.map(mysql_raw_default) {
        Some((raw, generated)) => (Some(raw), generated),
        None => (None, false),
    };
    let rest = kept_extra(engine, &column);
    let extra = match (generated, rest) {
        (true, Some(rest)) => Some(format!("DEFAULT_GENERATED {rest}")),
        (true, None) => Some("DEFAULT_GENERATED".to_owned()),
        (false, rest) => rest,
    };
    ColumnDetail {
        default,
        extra,
        ..column
    }
}

pub(crate) fn constraint_detail(engine: Engine, design: &DesignConstraint) -> ConstraintDetail {
    let references = design.references.as_ref().map(|r| ConstraintTarget {
        on_delete: rule(engine, r.on_delete.as_deref()),
        on_update: rule(engine, r.on_update.as_deref()),
        ..r.clone()
    });
    let columns = quoted_list(engine, &design.columns);
    let expression = design.expression.clone().unwrap_or_default();
    let definition = match design.kind {
        ConstraintKind::PrimaryKey => format!("PRIMARY KEY ({columns})"),
        ConstraintKind::Unique => format!("UNIQUE ({columns})"),
        ConstraintKind::Check => format!("CHECK ({expression})"),
        ConstraintKind::Exclusion => expression,
        ConstraintKind::ForeignKey => {
            let reference = references.clone().unwrap_or_default();
            foreign_key_sql(engine, &columns, &reference)
        }
    };
    ConstraintDetail {
        name: design.name.clone(),
        kind: design.kind,
        columns: design.columns.clone(),
        definition,
        references,
    }
}

// SQLite drops and creates an index in place only when it has its CREATE INDEX text.
fn built_index(engine: Engine, table: &TableRef, design: &DesignIndex) -> IndexDetail {
    let built = index_detail(design);
    if engine != Engine::Sqlite {
        return built;
    }
    let definition = index_sql(engine, &ddl_name(engine, table), &built);
    IndexDetail {
        definition: Some(definition),
        ..built
    }
}

pub(crate) fn index_detail(design: &DesignIndex) -> IndexDetail {
    IndexDetail {
        name: design.name.clone(),
        columns: design.columns.clone(),
        unique: design.unique,
        primary: false,
        method: None,
        definition: None,
        included: Vec::new(),
        filter: None,
    }
}

pub(crate) fn comment_statements(
    engine: Engine,
    table: &TableRef,
    before: Option<&TableDetails>,
    after: &TableDetails,
) -> Vec<String> {
    // MySQL's CREATE TABLE already carries every comment.
    if engine == Engine::Sqlite || (is_mysql(engine) && before.is_none()) {
        return Vec::new();
    }
    let was = |name: &str| {
        let columns = before.map(|b| b.columns.as_slice()).unwrap_or_default();
        text(&columns.iter().find(|c| c.name == name)?.comment)
    };
    let (old, new) = (before.and_then(|b| text(&b.comment)), text(&after.comment));
    let mut statements = Vec::new();
    if old != new {
        statements.push(comment_statement(engine, table, None, old, new));
    }
    for column in &after.columns {
        let (old, new) = (was(&column.name), text(&column.comment));
        if old != new {
            statements.push(comment_statement(engine, table, Some(column), old, new));
        }
    }
    statements
}

fn comment_statement(
    engine: Engine,
    table: &TableRef,
    column: Option<&ColumnDetail>,
    old: Option<&str>,
    new: Option<&str>,
) -> String {
    let name = ddl_name(engine, table);
    let column_name = column.map(|c| c.name.as_str());
    match (engine, column) {
        (Engine::Postgres, _) => comment_on("TABLE", &name, column_name, new),
        (Engine::Mssql, _) => extended_property(table, column_name, old, new),
        (_, None) => {
            let value = engine_literal(engine, new.unwrap_or_default());
            format!("ALTER TABLE {name} COMMENT = {value}")
        }
        (_, Some(column)) => {
            let definition = mysql_definition(engine, table, column);
            format!("ALTER TABLE {name} MODIFY COLUMN {definition}")
        }
    }
}

fn mysql_definition(engine: Engine, table: &TableRef, column: &ColumnDetail) -> String {
    let definition = column_definition(engine, engine, true, column);
    requalify(engine, &definition, &table.schema, None)
}

fn extended_property(
    table: &TableRef,
    column: Option<&str>,
    old: Option<&str>,
    new: Option<&str>,
) -> String {
    let literal = |value: &str| engine_literal(Engine::Mssql, value);
    let verb = match (old, new) {
        (_, None) => "drop",
        (None, Some(_)) => "add",
        (Some(_), Some(_)) => "update",
    };
    let value = new.map(|v| format!(", @value = {}", literal(v)));
    let value = value.unwrap_or_default();
    let mut levels = vec![
        ("SCHEMA", table.schema.as_str()),
        ("TABLE", table.table.as_str()),
    ];
    levels.extend(column.map(|c| ("COLUMN", c)));
    let levels: String = levels
        .into_iter()
        .enumerate()
        .map(|(i, (kind, name))| {
            format!(
                ", @level{i}type = N'{kind}', @level{i}name = {}",
                literal(name)
            )
        })
        .collect();
    format!("EXEC sp_{verb}extendedproperty @name = N'MS_Description'{value}{levels}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::describe::{column_sql, constraint_sql};
    use crate::diff::default_sql;
    use crate::diff::tests::{column as catalog_column, extra, index, keyed, table as plain};
    use crate::import::tests::{database, run as query, seeded};
    use crate::session::tests::Script;
    use ConstraintKind::*;
    use Engine::*;

    fn users() -> TableRef {
        TableRef {
            schema: "app".into(),
            table: "users".into(),
            qualify: false,
        }
    }

    fn column(name: &str, type_name: &str) -> DesignColumn {
        DesignColumn {
            original: None,
            name: name.into(),
            type_name: type_name.into(),
            nullable: false,
            default: None,
            identity: false,
            comment: None,
        }
    }

    fn id() -> DesignColumn {
        DesignColumn {
            identity: true,
            ..column("id", "bigint")
        }
    }

    fn email() -> DesignColumn {
        DesignColumn {
            default: Some("''".into()),
            comment: Some("login".into()),
            ..column("email", "text")
        }
    }

    fn key(kind: ConstraintKind, name: &str, columns: &[&str]) -> DesignConstraint {
        DesignConstraint {
            original: None,
            kind,
            name: Some(name.into()),
            columns: columns.iter().map(|c| c.to_string()).collect(),
            references: None,
            expression: None,
        }
    }

    fn design(columns: Vec<DesignColumn>, constraints: Vec<DesignConstraint>) -> TableDesign {
        TableDesign {
            table: users(),
            original: None,
            base_ddl: None,
            comment: None,
            columns,
            constraints,
            indexes: Vec::new(),
        }
    }

    #[test]
    fn create_postgres_table() {
        let keys = vec![
            key(PrimaryKey, "users_pkey", &["id"]),
            key(Unique, "users_email_key", &["email"]),
        ];
        let index = DesignIndex {
            original: None,
            name: "users_email_idx".into(),
            columns: vec!["email".into()],
            unique: false,
        };
        let users = TableDesign {
            indexes: vec![index],
            ..design(vec![id(), email()], keys)
        };
        let plan = create_plan(Postgres, &users);
        assert_eq!(
            plan.statements,
            [
                "CREATE TABLE \"app\".\"users\" (\n  \
                 \"id\" bigint GENERATED BY DEFAULT AS IDENTITY NOT NULL,\n  \
                 \"email\" text NOT NULL DEFAULT '',\n  \
                 CONSTRAINT \"users_pkey\" PRIMARY KEY (\"id\"),\n  \
                 CONSTRAINT \"users_email_key\" UNIQUE (\"email\")\n)",
                "CREATE INDEX \"users_email_idx\" ON \"app\".\"users\" (\"email\")",
                "COMMENT ON COLUMN \"app\".\"users\".\"email\" IS 'login'",
            ]
        );
        assert!(plan.transactional);
        assert!(plan.renames.is_empty());
        assert!(plan.notes.is_empty());
    }

    #[test]
    fn create_each_engine_identity() {
        let table = design(vec![id()], vec![key(PrimaryKey, "pk", &["id"])]);
        let create = |engine| create_plan(engine, &table).statements;
        assert_eq!(
            create(Mysql),
            [
                "CREATE TABLE `app`.`users` (\n  `id` bigint AUTO_INCREMENT NOT NULL,\n  \
              CONSTRAINT `pk` PRIMARY KEY (`id`)\n)"
            ]
        );
        assert_eq!(
            create(Mssql),
            [
                "CREATE TABLE [app].[users] (\n  [id] bigint IDENTITY(1,1) NOT NULL,\n  \
              CONSTRAINT [pk] PRIMARY KEY ([id])\n)"
            ]
        );
        assert_eq!(
            create(Sqlite),
            [
                "CREATE TABLE \"app\".\"users\" (\n  \"id\" integer NOT NULL,\n  \
              CONSTRAINT \"pk\" PRIMARY KEY (\"id\")\n)"
            ]
        );
    }

    #[test]
    fn create_mssql_comments_use_extended_properties() {
        let table = TableDesign {
            comment: Some("People".into()),
            ..design(vec![email()], Vec::new())
        };
        let plan = create_plan(Mssql, &table);
        let property = "EXEC sp_addextendedproperty @name = N'MS_Description'";
        let levels = "@level0type = N'SCHEMA', @level0name = N'app', \
                      @level1type = N'TABLE', @level1name = N'users'";
        assert_eq!(
            plan.statements[1..],
            [
                format!("{property}, @value = N'People', {levels}"),
                format!(
                    "{property}, @value = N'login', {levels}, \
                     @level2type = N'COLUMN', @level2name = N'email'"
                ),
            ]
        );

        let before = designed(Mssql, &table);
        let after = TableDetails {
            comment: Some("Members".into()),
            columns: vec![ColumnDetail {
                comment: None,
                ..before.columns[0].clone()
            }],
            ..before.clone()
        };
        assert_eq!(
            comment_statements(Mssql, &users(), Some(&before), &after),
            [
                format!(
                    "EXEC sp_updateextendedproperty @name = N'MS_Description', \
                     @value = N'Members', {levels}"
                ),
                format!(
                    "EXEC sp_dropextendedproperty @name = N'MS_Description', {levels}, \
                     @level2type = N'COLUMN', @level2name = N'email'"
                ),
            ]
        );
    }

    #[test]
    fn create_mysql_table_comment_is_a_table_option() {
        let email = DesignColumn {
            default: None,
            ..email()
        };
        let table = TableDesign {
            comment: Some("People's".into()),
            ..design(vec![email], Vec::new())
        };
        assert_eq!(
            create_plan(Mysql, &table).statements,
            [
                "CREATE TABLE `app`.`users` (\n  `email` text NOT NULL COMMENT 'login'\n) \
              COMMENT='People''s'"
            ]
        );

        let before = designed(Mysql, &table);
        let after = TableDetails {
            comment: None,
            columns: vec![ColumnDetail {
                comment: Some("address".into()),
                ..before.columns[0].clone()
            }],
            ..before.clone()
        };
        assert_eq!(
            comment_statements(Mysql, &users(), Some(&before), &after),
            [
                "ALTER TABLE `users` COMMENT = ''",
                "ALTER TABLE `users` MODIFY COLUMN `email` text NOT NULL COMMENT 'address'",
            ]
        );
    }

    #[test]
    fn foreign_key_definition_names_target_and_rules() {
        let team = DesignConstraint {
            name: None,
            references: Some(ConstraintTarget {
                schema: "app".into(),
                table: "teams".into(),
                columns: vec!["id".into()],
                on_delete: Some("cascade".into()),
                on_update: Some("NO ACTION".into()),
            }),
            ..key(ForeignKey, "unused", &["team_id"])
        };
        let postgres = constraint_detail(Postgres, &team);
        assert_eq!(
            postgres.definition,
            "FOREIGN KEY (\"team_id\") REFERENCES \"app\".\"teams\" (\"id\") ON DELETE CASCADE"
        );
        assert_eq!(constraint_sql(Postgres, &postgres), postgres.definition);
        assert_eq!(
            constraint_detail(Mysql, &team).definition,
            "FOREIGN KEY (`team_id`) REFERENCES `app`.`teams` (`id`) ON DELETE CASCADE"
        );
    }

    #[test]
    fn mysql_create_notes_implicit_commit() {
        let plan = create_plan(Mysql, &design(vec![id()], Vec::new()));
        assert_eq!(plan.notes, [Note::ImplicitCommit]);
        assert!(!plan.transactional);
    }

    #[test]
    fn column_detail_keeps_described_identity_and_collation() {
        let described = ColumnDetail {
            extra: Some("GENERATED ALWAYS AS IDENTITY".into()),
            collation: Some("C".into()),
            ..column_detail(Postgres, &id(), None)
        };
        let kept = column_detail(Postgres, &id(), Some(&described));
        assert_eq!(kept.extra.as_deref(), Some("GENERATED ALWAYS AS IDENTITY"));
        assert_eq!(kept.collation.as_deref(), Some("C"));
        let plain = column_detail(Postgres, &column("id", "bigint"), Some(&described));
        assert_eq!(plain.extra, None);
        let blank = DesignColumn {
            comment: Some(" ".into()),
            ..column("note", "text")
        };
        let blank = column_detail(Mysql, &blank, None);
        assert_eq!(blank.comment, None);
        assert_eq!(column_sql(Mysql, &blank), "`note` text NOT NULL");
    }

    fn on(schema: &str, name: &str) -> TableRef {
        TableRef {
            schema: schema.into(),
            table: name.into(),
            qualify: true,
        }
    }

    fn catalogued(engine: Engine, mut details: TableDetails) -> TableDetails {
        for column in &mut details.columns {
            column.default_expression = default_sql(engine, column);
        }
        details
    }

    fn draft(table: TableRef, details: &TableDetails) -> TableDesign {
        let at = |i: usize| Some(i as u32);
        let columns = details.columns.iter().enumerate();
        let columns = columns.map(|(i, c)| DesignColumn {
            original: at(i),
            name: c.name.clone(),
            type_name: c.type_name.clone(),
            nullable: c.nullable,
            default: c.default_expression.clone(),
            identity: is_identity(c.extra.as_deref()),
            comment: c.comment.clone(),
        });
        let expression = |c: &ConstraintDetail| match c.kind {
            Check => Some(check_body(&c.definition).to_owned()),
            Exclusion => Some(c.definition.clone()),
            _ => None,
        };
        let constraints = details.constraints.iter().enumerate();
        let constraints = constraints.map(|(i, c)| DesignConstraint {
            original: at(i),
            kind: c.kind,
            name: c.name.clone(),
            columns: c.columns.clone(),
            references: c.references.clone(),
            expression: expression(c),
        });
        let own: Vec<&IndexDetail> = own_indexes(details).collect();
        let indexes = details.indexes.iter().enumerate();
        let indexes = indexes.filter(|(_, x)| own.iter().any(|o| std::ptr::eq(*o, *x)));
        let indexes = indexes.map(|(i, x)| DesignIndex {
            original: at(i),
            name: x.name.clone(),
            columns: x.columns.clone(),
            unique: x.unique,
        });
        TableDesign {
            original: Some(table.table.clone()),
            base_ddl: Some(details.ddl.clone()),
            comment: details.comment.clone(),
            table,
            columns: columns.collect(),
            constraints: constraints.collect(),
            indexes: indexes.collect(),
        }
    }

    fn altered(engine: Engine, old: &TableDetails, design: &TableDesign) -> DesignPlan {
        alter_plan(engine, old, design, Dependents::default()).unwrap()
    }

    fn one(engine: Engine, name: &str, type_name: &str) -> TableDetails {
        catalogued(
            engine,
            plain(vec![catalog_column(name, type_name, false, None)]),
        )
    }

    fn target(schema: &str, table: &str) -> Option<ConstraintTarget> {
        Some(ConstraintTarget {
            schema: schema.into(),
            table: table.into(),
            columns: vec!["id".into()],
            ..ConstraintTarget::default()
        })
    }

    fn renamed_column(design: &mut TableDesign, name: &str) {
        design.columns[0].name = name.into();
        for constraint in &mut design.constraints {
            constraint.columns = vec![name.into()];
        }
    }

    #[test]
    fn kept_items_emit_nothing() {
        for engine in [Postgres, Mysql, Mariadb, Mssql, Sqlite] {
            let team = ConstraintDetail {
                references: Some(ConstraintTarget {
                    on_delete: Some("CASCADE".into()),
                    ..target("public", "teams").unwrap()
                }),
                ..keyed(
                    ForeignKey,
                    Some("t_team_fkey"),
                    &["team_id"],
                    "FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE",
                )
            };
            let primary = IndexDetail {
                unique: true,
                primary: true,
                ..index("t_pkey", &["id"], None)
            };
            let named = "CREATE INDEX t_name_idx ON public.t USING btree (name)";
            let name = ColumnDetail {
                comment: Some("who".into()),
                ..catalog_column("name", "text", false, Some("'x'::text"))
            };
            let id = catalog_column("id", "integer", false, None);
            let old = TableDetails {
                constraints: vec![
                    keyed(PrimaryKey, Some("t_pkey"), &["id"], "PRIMARY KEY (id)"),
                    team,
                    keyed(
                        Check,
                        Some("t_name_check"),
                        &["name"],
                        "CHECK ((name <> ''))",
                    ),
                ],
                indexes: vec![primary, index("t_name_idx", &["name"], Some(named))],
                comment: Some("People".into()),
                ..plain(vec![
                    extra(id, "GENERATED BY DEFAULT AS IDENTITY"),
                    name,
                    catalog_column("team_id", "integer", true, None),
                ])
            };
            let old = catalogued(engine, old);
            let plan = altered(engine, &old, &draft(on("public", "t"), &old));
            assert!(
                plan.statements.is_empty(),
                "{engine:?}: {:?}",
                plan.statements
            );
            assert!(plan.changes.is_empty(), "{engine:?}: {:?}", plan.changes);
            assert!(plan.renames.is_empty() && plan.blocked.is_none());
        }
    }

    #[test]
    fn rename_column_postgres() {
        let old = TableDetails {
            constraints: vec![keyed(Check, Some("t_a_check"), &["a"], "CHECK (a > 0)")],
            ..one(Postgres, "a", "integer")
        };
        let mut design = draft(on("public", "t"), &old);
        renamed_column(&mut design, "b");
        let plan = altered(Postgres, &old, &design);
        assert_eq!(
            plan.statements,
            ["ALTER TABLE \"public\".\"t\" RENAME COLUMN \"a\" TO \"b\""]
        );
        let rename = Rename {
            what: RenameKind::Column,
            from: "a".into(),
            to: "b".into(),
        };
        assert_eq!(plan.renames, [rename]);
        assert!(plan.changes.is_empty() && plan.blocked.is_none());
        assert!(plan.transactional);
        assert_eq!(plan.script, plan.statements);
    }

    #[test]
    fn rename_column_mysql_uses_change_column() {
        let old = one(Mysql, "a", "int");
        let mut design = draft(on("app", "t"), &old);
        renamed_column(&mut design, "b");
        let plan = altered(Mysql, &old, &design);
        assert_eq!(
            plan.statements,
            ["ALTER TABLE `t` CHANGE COLUMN `a` `b` int NOT NULL"]
        );
        assert_eq!(plan.notes, [Note::ImplicitCommit]);
        assert!(!plan.transactional);
    }

    #[test]
    fn rename_column_mssql_uses_sp_rename() {
        let old = one(Mssql, "a", "int");
        let mut design = draft(on("dbo", "t"), &old);
        renamed_column(&mut design, "b");
        assert_eq!(
            altered(Mssql, &old, &design).statements,
            ["EXEC sp_rename N'[dbo].[t].[a]', N'b', N'COLUMN'"]
        );
    }

    #[test]
    fn renamed_then_retyped_postgres() {
        let old = one(Postgres, "a", "integer");
        let mut design = draft(on("public", "t"), &old);
        renamed_column(&mut design, "b");
        design.columns[0].type_name = "bigint".into();
        let plan = altered(Postgres, &old, &design);
        assert_eq!(
            plan.statements,
            [
                "ALTER TABLE \"public\".\"t\" RENAME COLUMN \"a\" TO \"b\"",
                "ALTER TABLE \"public\".\"t\" ALTER COLUMN \"b\" TYPE bigint USING \"b\"::bigint",
            ]
        );
        assert_eq!(plan.blocked, None);
    }

    #[test]
    fn rename_and_rebuild_is_blocked() {
        let stale = Note::RenameThenChange { column: "a".into() };
        let old = TableDetails {
            constraints: vec![keyed(Check, Some("ck"), &["a"], "CHECK ([a]>(0))")],
            ..one(Mssql, "a", "int")
        };
        let mut design = draft(on("dbo", "t"), &old);
        renamed_column(&mut design, "b");
        design.columns[0].type_name = "bigint".into();
        let plan = altered(Mssql, &old, &design);
        let readd = "ALTER TABLE [dbo].[t] ADD CONSTRAINT [ck] CHECK ([a]>(0))";
        assert!(plan.statements.iter().any(|s| s == readd), "{plan:?}");
        assert_eq!(plan.blocked, Some(stale.clone()));

        let two = |engine| {
            let a = catalog_column("a", "int", false, None);
            catalogued(
                engine,
                plain(vec![a, catalog_column("c", "int", false, None)]),
            )
        };
        let old = TableDetails {
            constraints: vec![keyed(Check, Some("ck"), &[], "CHECK ([a]>[c])")],
            ..two(Mssql)
        };
        let mut design = draft(on("dbo", "t"), &old);
        design.columns[0].name = "b".into();
        design.columns[1].type_name = "bigint".into();
        assert_eq!(altered(Mssql, &old, &design).blocked, Some(stale.clone()));

        let key = ConstraintDetail {
            references: Some(ConstraintTarget {
                columns: vec!["x".into(), "y".into()],
                ..target("public", "o").unwrap()
            }),
            ..keyed(
                ForeignKey,
                Some("fk"),
                &["a", "c"],
                "FOREIGN KEY (a, c) REFERENCES o(x, y)",
            )
        };
        let old = TableDetails {
            constraints: vec![key],
            ..two(Postgres)
        };
        let mut design = draft(on("public", "t"), &old);
        design.columns[0].name = "b".into();
        design.columns[1].type_name = "bigint".into();
        design.constraints[0].columns = vec!["b".into(), "c".into()];
        let plan = altered(Postgres, &old, &design);
        let readd = "ALTER TABLE \"public\".\"t\" ADD CONSTRAINT \"fk\" \
                     FOREIGN KEY (a, c) REFERENCES o(x, y)";
        assert!(plan.statements.iter().any(|s| s == readd), "{plan:?}");
        assert_eq!(plan.blocked, Some(stale));
    }

    fn parent_and_child() -> (TableDetails, SnapshotObject) {
        let primary = IndexDetail {
            unique: true,
            primary: true,
            ..index("parent_pkey", &["id"], None)
        };
        let parent = TableDetails {
            constraints: vec![keyed(
                PrimaryKey,
                Some("parent_pkey"),
                &["id"],
                "PRIMARY KEY (id)",
            )],
            indexes: vec![primary],
            ..one(Postgres, "id", "integer")
        };
        let key = ConstraintDetail {
            references: target("public", "parent"),
            ..keyed(
                ForeignKey,
                Some("child_parent_id_fkey"),
                &["parent_id"],
                "FOREIGN KEY (parent_id) REFERENCES parent(id)",
            )
        };
        let child = SnapshotObject {
            table: on("public", "child"),
            view: false,
            details: TableDetails {
                constraints: vec![key],
                ..plain(vec![catalog_column("parent_id", "integer", true, None)])
            },
        };
        (parent, child)
    }

    const DROP_CHILD_KEY: &str =
        "ALTER TABLE \"public\".\"child\" DROP CONSTRAINT \"child_parent_id_fkey\"";
    const ADD_CHILD_KEY: &str = "ALTER TABLE \"public\".\"child\" ADD CONSTRAINT \
        \"child_parent_id_fkey\" FOREIGN KEY (parent_id) REFERENCES parent(id)";

    #[test]
    fn incoming_key_lifted_around_retype() {
        let (old, child) = parent_and_child();
        let mut design = draft(on("public", "parent"), &old);
        design.columns[0].type_name = "bigint".into();
        let found = Dependents {
            tables: &[child],
            ..Dependents::default()
        };
        let plan = alter_plan(Postgres, &old, &design, found);
        let plan = plan.unwrap();
        assert_eq!(
            plan.statements,
            [
                DROP_CHILD_KEY,
                "ALTER TABLE \"public\".\"parent\" ALTER COLUMN \"id\" TYPE bigint USING \"id\"::bigint",
                ADD_CHILD_KEY,
            ]
        );
        let also: Vec<&str> = plan.also_changes.iter().map(|t| t.table.as_str()).collect();
        assert_eq!(also, ["child"]);
        let retyped = Change::ColumnType {
            column: "id".into(),
            from: "integer".into(),
            to: "bigint".into(),
        };
        assert_eq!(plan.changes, [retyped]);
        assert_eq!(plan.blocked, None);
    }

    #[test]
    fn mysql_retype_of_a_referenced_column_is_blocked() {
        let (old, child) = parent_and_child();
        let mut design = draft(on("public", "parent"), &old);
        design.columns[0].type_name = "bigint".into();
        let planned = |child: &SnapshotObject| {
            let found = Dependents {
                tables: std::slice::from_ref(child),
                ..Dependents::default()
            };
            alter_plan(Mysql, &old, &design, found).unwrap()
        };
        let mismatch = Note::ReferencingTypeMismatch {
            table: "child".into(),
            column: "parent_id".into(),
        };
        assert_eq!(planned(&child).blocked, Some(mismatch));
        let mut wide = child.clone();
        wide.details.columns[0].type_name = "bigint".into();
        assert_eq!(planned(&wide).blocked, None);
    }

    #[test]
    fn renamed_table_lifts_incoming_keys_and_blocks_their_old_name() {
        let (old, child) = parent_and_child();
        let mut design = draft(on("public", "parent"), &old);
        design.table.table = "parents".into();
        design.columns[0].type_name = "bigint".into();
        let found = Dependents {
            tables: &[child],
            ..Dependents::default()
        };
        let plan = alter_plan(Postgres, &old, &design, found);
        let plan = plan.unwrap();
        assert_eq!(
            plan.statements,
            [
                "ALTER TABLE \"public\".\"parent\" RENAME TO \"parents\"",
                DROP_CHILD_KEY,
                "ALTER TABLE \"public\".\"parents\" ALTER COLUMN \"id\" TYPE bigint USING \"id\"::bigint",
                ADD_CHILD_KEY,
            ]
        );
        let also: Vec<&str> = plan.also_changes.iter().map(|t| t.table.as_str()).collect();
        assert_eq!(also, ["child"]);
        let stale = Note::RenameThenChange {
            column: "parent".into(),
        };
        assert_eq!(plan.blocked, Some(stale));
    }

    #[test]
    fn stale_check_ignores_auto_increment() {
        let ddl = |next: &str| {
            format!(
                "CREATE TABLE `t` (\n  `id` int NOT NULL AUTO_INCREMENT,\n  PRIMARY KEY (`id`)\n) \
                 ENGINE=InnoDB{next} DEFAULT CHARSET=utf8mb4;\n"
            )
        };
        let written = ddl(" AUTO_INCREMENT=42");
        assert_eq!(stable_ddl(Mysql, &written), ddl(""));
        let later = ddl(" AUTO_INCREMENT=7");
        assert_eq!(stable_ddl(Mariadb, &written), stable_ddl(Mariadb, &later));
        assert_eq!(stable_ddl(Postgres, &written), written);
    }

    #[test]
    fn changed_foreign_key_is_dropped_and_added() {
        let key = ConstraintDetail {
            references: target("public", "o"),
            ..keyed(
                ForeignKey,
                Some("t_x_fkey"),
                &["x"],
                "FOREIGN KEY (x) REFERENCES o(id)",
            )
        };
        let old = TableDetails {
            constraints: vec![key],
            ..one(Postgres, "x", "integer")
        };
        let mut design = draft(on("public", "t"), &old);
        let references = design.constraints[0].references.as_mut().unwrap();
        references.on_delete = Some("cascade".into());
        assert_eq!(
            altered(Postgres, &old, &design).statements,
            [
                "ALTER TABLE \"public\".\"t\" DROP CONSTRAINT \"t_x_fkey\"",
                "ALTER TABLE \"public\".\"t\" ADD CONSTRAINT \"t_x_fkey\" FOREIGN KEY (\"x\") \
                 REFERENCES \"public\".\"o\" (\"id\") ON DELETE CASCADE",
            ]
        );

        let key = ConstraintDetail {
            references: target("app", "o"),
            ..keyed(
                ForeignKey,
                Some("fk_a"),
                &["x"],
                "FOREIGN KEY (`x`) REFERENCES `app`.`o` (`id`)",
            )
        };
        let old = TableDetails {
            constraints: vec![key],
            ..one(Mysql, "x", "int")
        };
        let mut design = draft(on("app", "t"), &old);
        design.constraints[0].name = Some("fk_b".into());
        let plan = altered(Mysql, &old, &design);
        assert!(plan.renames.is_empty());
        assert_eq!(
            plan.statements,
            [
                "SET FOREIGN_KEY_CHECKS=0",
                "ALTER TABLE `t` DROP FOREIGN KEY `fk_a`",
                "ALTER TABLE `t` ADD CONSTRAINT `fk_b` FOREIGN KEY (`x`) REFERENCES `o` (`id`)",
                "SET FOREIGN_KEY_CHECKS=1",
            ]
        );
    }

    #[test]
    fn removed_index_is_dropped() {
        let definition = "CREATE INDEX t_a_idx ON public.t USING btree (a)";
        let old = TableDetails {
            indexes: vec![index("t_a_idx", &["a"], Some(definition))],
            ..one(Postgres, "a", "integer")
        };
        let mut design = draft(on("public", "t"), &old);
        design.indexes.clear();
        let plan = altered(Postgres, &old, &design);
        assert_eq!(
            plan.statements,
            ["DROP INDEX IF EXISTS \"public\".\"t_a_idx\""]
        );
        let removed = Change::IndexRemoved {
            name: "t_a_idx".into(),
        };
        assert_eq!(plan.changes, [removed]);
    }

    #[test]
    fn added_unique_constraint() {
        let old = one(Postgres, "a", "integer");
        let mut design = draft(on("public", "t"), &old);
        design.constraints.push(key(Unique, "t_a_key", &["a"]));
        assert_eq!(
            altered(Postgres, &old, &design).statements,
            ["ALTER TABLE \"public\".\"t\" ADD CONSTRAINT \"t_a_key\" UNIQUE (\"a\")"]
        );
    }

    #[test]
    fn comment_change_postgres() {
        let old = one(Postgres, "a", "integer");
        let mut design = draft(on("public", "t"), &old);
        design.comment = Some("People".into());
        design.columns[0].comment = Some("key".into());
        let plan = altered(Postgres, &old, &design);
        assert_eq!(
            plan.statements,
            [
                "COMMENT ON TABLE \"public\".\"t\" IS 'People'",
                "COMMENT ON COLUMN \"public\".\"t\".\"a\" IS 'key'",
            ]
        );
        assert!(plan.changes.is_empty());
    }

    #[test]
    fn table_rename_first() {
        let definition = "CREATE INDEX t_a_idx ON public.t USING btree (a)";
        let old = TableDetails {
            indexes: vec![index("t_a_idx", &["a"], Some(definition))],
            ..one(Postgres, "a", "integer")
        };
        let mut design = draft(on("public", "t"), &old);
        design.table.table = "u".into();
        renamed_column(&mut design, "b");
        design.indexes[0].name = "u_b_idx".into();
        design.indexes[0].columns = vec!["b".into()];
        let plan = altered(Postgres, &old, &design);
        assert_eq!(
            plan.statements,
            [
                "ALTER TABLE \"public\".\"t\" RENAME TO \"u\"",
                "ALTER TABLE \"public\".\"u\" RENAME COLUMN \"a\" TO \"b\"",
                "ALTER INDEX \"public\".\"t_a_idx\" RENAME TO \"u_b_idx\"",
            ]
        );
        let what: Vec<RenameKind> = plan.renames.iter().map(|r| r.what).collect();
        let order = [RenameKind::Table, RenameKind::Column, RenameKind::Index];
        assert_eq!(what, order);
    }

    #[test]
    fn mysql_defaults_go_back_to_sql_in_alters() {
        let old = one(Mysql, "id", "int");
        let mut design = draft(on("app", "t"), &old);
        let quoted = DesignColumn {
            default: Some("'it''s'".into()),
            ..column("c", "varchar(10)")
        };
        let now = DesignColumn {
            default: Some("CURRENT_TIMESTAMP".into()),
            ..column("at", "timestamp")
        };
        let called = DesignColumn {
            default: Some("NOW()".into()),
            ..column("seen", "datetime")
        };
        design.columns.extend([quoted, now, called]);
        assert_eq!(
            altered(Mysql, &old, &design).statements,
            [
                "SET FOREIGN_KEY_CHECKS=0",
                "ALTER TABLE `t` ADD COLUMN `c` varchar(10) NOT NULL DEFAULT 'it''s'",
                "ALTER TABLE `t` ADD COLUMN `at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP",
                "ALTER TABLE `t` ADD COLUMN `seen` datetime NOT NULL DEFAULT (NOW())",
                "SET FOREIGN_KEY_CHECKS=1",
            ]
        );
    }

    #[tokio::test]
    async fn stale_base_ddl_refuses() {
        let (_dir, mut session) = seeded(&["CREATE TABLE t (id INTEGER)"]).await;
        let (_, mut design) = designed_on(session.as_mut(), "t").await;
        design.columns[0].name = "key".into();
        let cancel = AtomicBool::new(false);
        let planned = plan(session.as_mut(), &design, &cancel).await.unwrap();
        assert_eq!(
            planned.statements,
            ["ALTER TABLE \"t\" RENAME COLUMN \"id\" TO \"key\""]
        );
        design.base_ddl = Some("CREATE TABLE t (id TEXT);\n".into());
        let refused = plan(session.as_mut(), &design, &cancel).await.unwrap_err();
        assert_eq!(refused.kind, DbErrorKind::Stale);
        assert_eq!(
            refused.message,
            "The table changed since the designer opened it. Reload it and try again."
        );
    }

    #[test]
    fn sqlite_rebuild_folds_renames_into_the_copy() {
        let unique = IndexDetail {
            unique: true,
            ..index("sqlite_autoindex_t_1", &["a"], None)
        };
        let trigger = "CREATE TRIGGER t_added AFTER INSERT ON t BEGIN SELECT 1; END";
        let mut old = TableDetails {
            indexes: vec![unique],
            after_data: vec![trigger.into()],
            ..one(Sqlite, "a", "integer")
        };
        let mut design = draft(on("main", "t"), &old);
        renamed_column(&mut design, "b");
        design.columns[0].type_name = "bigint".into();
        design.indexes[0].columns = vec!["b".into()];
        let plan = altered(Sqlite, &old, &design);
        assert_eq!(
            plan.statements,
            [
                "CREATE TABLE \"main\".\"voltius_new_t\" (\n  \"b\" bigint NOT NULL,\n  \
                 UNIQUE (\"b\")\n)",
                "INSERT INTO \"voltius_new_t\" (rowid, \"b\") SELECT rowid, \"a\" FROM \"t\"",
                "DROP TABLE \"t\"",
                "ALTER TABLE \"voltius_new_t\" RENAME TO \"t\"",
                trigger,
            ]
        );
        assert!(plan.rebuild && plan.notes.is_empty() && plan.blocked.is_none());
        assert_eq!(plan.renames.len(), 1);
        let opening = [
            "PRAGMA foreign_keys=0",
            "PRAGMA legacy_alter_table=1",
            "BEGIN",
        ];
        assert_eq!(plan.script[..3], opening);
        assert_eq!(plan.script[3..8], plan.statements[..]);
        let closing = [broken_keys("'t'"), "COMMIT".into()];
        assert_eq!(plan.script[8..10], closing);
        let after = ["PRAGMA foreign_keys=1", "PRAGMA legacy_alter_table=0"];
        assert_eq!(plan.script[10..], after);

        old.after_data =
            vec!["CREATE TRIGGER t_added AFTER INSERT ON t BEGIN SELECT new.a; END".into()];
        let stale = Note::RenameThenChange { column: "a".into() };
        assert_eq!(altered(Sqlite, &old, &design).blocked, Some(stale));
    }

    async fn designed_on(session: &mut dyn Session, name: &str) -> (TableDetails, TableDesign) {
        let table = on("main", name);
        let details = session.describe_table(&table).await.unwrap();
        let design = draft(table, &details);
        (details, design)
    }

    #[tokio::test]
    async fn sqlite_add_and_rename_column_without_rebuild() {
        let (_dir, mut session) = seeded(&[
            "CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT)",
            "INSERT INTO t VALUES (1, 'x'), (2, 'y')",
        ])
        .await;
        let (_, mut design) = designed_on(session.as_mut(), "t").await;
        design.columns[1].name = "b".into();
        let added = DesignColumn {
            nullable: true,
            ..column("c", "TEXT")
        };
        design.columns.push(added);
        let cancel = AtomicBool::new(false);
        let planned = plan(session.as_mut(), &design, &cancel).await.unwrap();
        assert!(!planned.rebuild);
        assert_eq!(
            planned.statements,
            [
                "ALTER TABLE \"t\" RENAME COLUMN \"a\" TO \"b\"",
                "ALTER TABLE \"t\" ADD COLUMN \"c\" TEXT",
            ]
        );
        let outcome = apply(session.as_mut(), &design, &planned.statements, &cancel);
        let outcome = outcome.await.unwrap();
        let all = DesignOutcome {
            done: 2,
            ..DesignOutcome::default()
        };
        assert_eq!(outcome, all);
        let rows = query(session.as_mut(), "SELECT id, b, c FROM t ORDER BY id").await;
        let row = |id: i64, b: &str| vec![Value::Int(id), Value::Text(b.into()), Value::Null];
        assert_eq!(rows, [row(1, "x"), row(2, "y")]);
    }

    #[tokio::test]
    async fn sqlite_rebuild_keeps_rows_children_and_triggers() {
        let trigger = "CREATE TRIGGER parent_added AFTER INSERT ON parent \
                       BEGIN INSERT INTO log VALUES (new.name); END";
        let (_dir, mut session) = seeded(&[
            "CREATE TABLE parent (id INTEGER PRIMARY KEY, name TEXT)",
            "CREATE TABLE child (id INTEGER PRIMARY KEY, \
             parent_id INTEGER REFERENCES parent (id) ON DELETE CASCADE)",
            "CREATE INDEX parent_name ON parent (name)",
            "CREATE TABLE log (note TEXT)",
            trigger,
            "CREATE VIEW parent_names AS SELECT name FROM parent",
            "INSERT INTO parent VALUES (1, 'a'), (2, 'b'), (3, 'c')",
            "INSERT INTO child VALUES (1, 1), (2, 2), (3, 3)",
        ])
        .await;
        let keys = query(session.as_mut(), "PRAGMA foreign_keys").await;
        let (_, mut design) = designed_on(session.as_mut(), "parent").await;
        design.columns[1].type_name = "VARCHAR(20)".into();
        let cancel = AtomicBool::new(false);
        let planned = plan(session.as_mut(), &design, &cancel).await.unwrap();
        assert!(planned.rebuild, "{planned:?}");
        assert!(planned.also_changes.is_empty() && planned.blocked.is_none());
        assert_eq!(
            planned.statements,
            [
                "CREATE TABLE \"main\".\"voltius_new_parent\" (\n  \"id\" INTEGER,\n  \
                 \"name\" VARCHAR(20),\n  PRIMARY KEY (\"id\")\n)",
                "INSERT INTO \"voltius_new_parent\" (\"id\", \"name\") \
                 SELECT \"id\", \"name\" FROM \"parent\"",
                "DROP TABLE \"parent\"",
                "ALTER TABLE \"voltius_new_parent\" RENAME TO \"parent\"",
                "CREATE INDEX parent_name ON parent (name)",
                trigger,
            ]
        );
        let outcome = apply(session.as_mut(), &design, &planned.statements, &cancel);
        assert_eq!(outcome.await.unwrap().done, 6);

        let counts = "SELECT (SELECT count(*) FROM parent), (SELECT count(*) FROM child), \
                      (SELECT count(*) FROM parent_names)";
        let three = vec![Value::Int(3); 3];
        assert_eq!(query(session.as_mut(), counts).await, [three]);
        let objects =
            "SELECT type, name FROM sqlite_master WHERE tbl_name = 'parent' ORDER BY name";
        let object =
            |kind: &str, name: &str| vec![Value::Text(kind.into()), Value::Text(name.into())];
        assert_eq!(
            query(session.as_mut(), objects).await,
            [
                object("table", "parent"),
                object("trigger", "parent_added"),
                object("index", "parent_name"),
            ]
        );
        assert_eq!(query(session.as_mut(), "PRAGMA foreign_keys").await, keys);
        let legacy = query(session.as_mut(), "PRAGMA legacy_alter_table").await;
        assert_eq!(legacy, [[Value::Int(0)]]);
        query(session.as_mut(), "DELETE FROM parent WHERE id = 1").await;
        let children = query(session.as_mut(), "SELECT count(*) FROM child").await;
        assert_eq!(children, [[Value::Int(2)]]);
        let (details, unchanged) = designed_on(session.as_mut(), "parent").await;
        assert_eq!(details.columns[1].type_name, "VARCHAR(20)");
        let again = plan(session.as_mut(), &unchanged, &cancel).await.unwrap();
        assert!(again.statements.is_empty(), "{again:?}");
    }

    #[tokio::test]
    async fn sqlite_rebuild_rolls_back_on_foreign_key_violation() {
        let (_dir, mut session) = seeded(&[
            "CREATE TABLE parent (id INTEGER PRIMARY KEY, name TEXT)",
            "CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent (id))",
            "INSERT INTO parent VALUES (1, 'a')",
            "INSERT INTO child VALUES (1, 1)",
        ])
        .await;
        let keys = query(session.as_mut(), "PRAGMA foreign_keys").await;
        let (before, mut design) = designed_on(session.as_mut(), "parent").await;
        design.constraints.clear();
        let cancel = AtomicBool::new(false);
        let planned = plan(session.as_mut(), &design, &cancel).await.unwrap();
        assert!(planned.rebuild, "{planned:?}");
        let refused = apply(session.as_mut(), &design, &planned.statements, &cancel);
        let refused = refused.await.unwrap_err();
        assert!(
            refused.message.contains("foreign key mismatch"),
            "{refused:?}"
        );
        let (after, _) = designed_on(session.as_mut(), "parent").await;
        assert_eq!(after.ddl, before.ddl);
        let counts = "SELECT (SELECT count(*) FROM parent), (SELECT count(*) FROM child)";
        let one = vec![Value::Int(1); 2];
        assert_eq!(query(session.as_mut(), counts).await, [one]);
        assert_eq!(query(session.as_mut(), "PRAGMA foreign_keys").await, keys);
    }

    #[tokio::test]
    async fn mysql_partial_failure_reports_remaining() {
        let read = "SELECT @@FOREIGN_KEY_CHECKS";
        let mut driver = Script {
            fails: Some(DbErrorKind::Other),
            answers: vec![(read, "1")],
            ..Script::default()
        };
        let statements = ["CREATE TABLE a", "ALTER TABLE q", "DROP TABLE c"];
        let statements: Vec<String> = statements.iter().map(|s| s.to_string()).collect();
        let design_run = DesignRun {
            table: users(),
            statements: statements.clone(),
            transactional: false,
            rebuild: false,
        };
        let cancel = AtomicBool::new(false);
        let outcome = run(&mut driver, Mysql, &design_run, &cancel).await.unwrap();
        assert_eq!(outcome.done, 1);
        let error = outcome.error.unwrap_or_default();
        assert!(error.contains("Statement 2"), "{error}");
        assert_eq!(outcome.remaining, statements[1..]);
        let log = [
            "probe",
            read,
            "CREATE TABLE a",
            "ALTER TABLE q",
            "SET FOREIGN_KEY_CHECKS=1",
        ];
        assert_eq!(driver.log, log);
    }

    #[tokio::test]
    async fn apply_refuses_changed_preview() {
        let (_dir, mut session) = seeded(&["CREATE TABLE t (id INTEGER)"]).await;
        let (_, mut design) = designed_on(session.as_mut(), "t").await;
        design.columns[0].name = "key".into();
        let shown = ["ALTER TABLE \"t\" RENAME COLUMN \"id\" TO \"other\"".to_owned()];
        let cancel = AtomicBool::new(false);
        let refused = apply(session.as_mut(), &design, &shown, &cancel);
        let refused = refused.await.unwrap_err();
        assert_eq!(refused.kind, DbErrorKind::Changed);
        assert_eq!(
            refused.message,
            "The changes no longer match the preview. Review them again."
        );
        let (details, _) = designed_on(session.as_mut(), "t").await;
        assert_eq!(details.columns[0].name, "id");
    }

    #[tokio::test]
    async fn apply_refuses_read_only() {
        let (dir, session) = seeded(&["CREATE TABLE t (id INTEGER)"]).await;
        session.close().await;
        let mut session = database(&dir, true).await;
        let (_, mut design) = designed_on(session.as_mut(), "t").await;
        design.columns[0].name = "key".into();
        let cancel = AtomicBool::new(false);
        let planned = plan(session.as_mut(), &design, &cancel).await.unwrap();
        let refused = apply(session.as_mut(), &design, &planned.statements, &cancel);
        assert_eq!(refused.await.unwrap_err().kind, DbErrorKind::ReadOnly);
    }

    #[test]
    fn sqlite_added_index_needs_no_rebuild() {
        let old = one(Sqlite, "a", "integer");
        let mut design = draft(on("main", "t"), &old);
        design.indexes.push(DesignIndex {
            original: None,
            name: "t_a_idx".into(),
            columns: vec!["a".into()],
            unique: false,
        });
        let plan = altered(Sqlite, &old, &design);
        assert!(!plan.rebuild);
        assert_eq!(
            plan.statements,
            ["CREATE INDEX \"t_a_idx\" ON \"t\" (\"a\")"]
        );
    }

    #[tokio::test]
    async fn sqlite_rebuild_refuses_features_it_would_lose() {
        let (_dir, mut session) =
            seeded(&["CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, \
             a TEXT DEFAULT 'CHECK' COLLATE NOCASE, \"strict\" TEXT)"])
            .await;
        let (_, mut design) = designed_on(session.as_mut(), "t").await;
        design.columns[1].type_name = "VARCHAR(5)".into();
        let cancel = AtomicBool::new(false);
        let planned = plan(session.as_mut(), &design, &cancel).await.unwrap();
        assert!(planned.rebuild);
        let features = vec!["AUTOINCREMENT".to_owned(), "COLLATE".to_owned()];
        let lost = Note::SqliteRebuildLoses { features };
        assert_eq!(planned.blocked, Some(lost));
        let refused = apply(session.as_mut(), &design, &planned.statements, &cancel);
        assert_eq!(refused.await.unwrap_err().kind, DbErrorKind::Blocked);
    }

    #[tokio::test]
    async fn sqlite_rebuild_keeps_rowids() {
        let (_dir, mut session) = seeded(&[
            "CREATE TABLE t (a TEXT)",
            "INSERT INTO t VALUES ('x'), ('y'), ('z')",
            "DELETE FROM t WHERE a = 'y'",
        ])
        .await;
        let (_, mut design) = designed_on(session.as_mut(), "t").await;
        design.columns[0].type_name = "VARCHAR(5)".into();
        let cancel = AtomicBool::new(false);
        let planned = plan(session.as_mut(), &design, &cancel).await.unwrap();
        assert!(planned.rebuild);
        let outcome = apply(session.as_mut(), &design, &planned.statements, &cancel);
        outcome.await.unwrap();
        let rows = query(session.as_mut(), "SELECT rowid, a FROM t ORDER BY rowid").await;
        let row = |id: i64, a: &str| vec![Value::Int(id), Value::Text(a.into())];
        assert_eq!(rows, [row(1, "x"), row(3, "z")]);
    }

    #[tokio::test]
    async fn sqlite_rebuild_blocks_renames_that_views_read() {
        let (_dir, mut session) = seeded(&[
            "CREATE TABLE parent (id INTEGER PRIMARY KEY, name TEXT)",
            "CREATE VIEW names AS SELECT name FROM parent",
        ])
        .await;
        let (_, mut design) = designed_on(session.as_mut(), "parent").await;
        design.columns[1].name = "label".into();
        let cancel = AtomicBool::new(false);
        let renamed = plan(session.as_mut(), &design, &cancel).await.unwrap();
        assert!(!renamed.rebuild && renamed.blocked.is_none());
        let views = Note::DependentViews {
            views: vec!["names".into()],
        };
        assert!(renamed.notes.contains(&views), "{renamed:?}");

        design.columns[1].type_name = "VARCHAR(5)".into();
        let rebuilt = plan(session.as_mut(), &design, &cancel).await.unwrap();
        assert!(rebuilt.rebuild);
        let stale = Note::RenameThenChange {
            column: "name".into(),
        };
        assert_eq!(rebuilt.blocked, Some(stale));
    }

    #[test]
    fn check_written_beyond_its_body_is_kept_as_is() {
        let written = "CHECK ((a > 0)) NOT VALID";
        let old = TableDetails {
            constraints: vec![keyed(Check, Some("t_a_check"), &["a"], written)],
            ..one(Postgres, "a", "integer")
        };
        let design = draft(on("public", "t"), &old);
        assert_eq!(design.constraints[0].expression.as_deref(), Some(written));
        let plan = altered(Postgres, &old, &design);
        assert!(plan.statements.is_empty(), "{plan:?}");
        assert_eq!(check_body("CHECK ((a > 0))"), "(a > 0)");
    }

    #[test]
    fn renamed_keyword_columns_are_not_read_in_generated_sql() {
        let two = |engine, name: &str, ty: &str| {
            let columns = vec![
                catalog_column(name, ty, false, None),
                catalog_column("x", ty, false, None),
            ];
            catalogued(engine, plain(columns))
        };
        let old = two(Postgres, "type", "integer");
        let mut design = draft(on("public", "t"), &old);
        design.columns[0].name = "kind".into();
        design.columns[1].type_name = "bigint".into();
        let plan = altered(Postgres, &old, &design);
        assert_eq!(
            plan.statements,
            [
                "ALTER TABLE \"public\".\"t\" RENAME COLUMN \"type\" TO \"kind\"",
                "ALTER TABLE \"public\".\"t\" ALTER COLUMN \"x\" TYPE bigint USING \"x\"::bigint",
            ]
        );
        assert_eq!(plan.blocked, None);

        let old = two(Mssql, "name", "int");
        let mut design = draft(on("dbo", "t"), &old);
        design.columns[0].name = "label".into();
        design.columns[1].comment = Some("note".into());
        let plan = altered(Mssql, &old, &design);
        assert_eq!(plan.statements.len(), 2, "{plan:?}");
        assert_eq!(plan.blocked, None);
    }

    #[test]
    fn dependent_views_are_noted_only_for_reshaping_changes() {
        let old = one(Postgres, "a", "integer");
        let views = || Dependents {
            views: vec!["v".into()],
            ..Dependents::default()
        };
        let note = Note::DependentViews {
            views: vec!["v".into()],
        };
        let mut design = draft(on("public", "t"), &old);
        design.comment = Some("People".into());
        let plan = alter_plan(Postgres, &old, &design, views()).unwrap();
        assert!(!plan.notes.contains(&note), "{plan:?}");
        design.columns[0].type_name = "bigint".into();
        let plan = alter_plan(Postgres, &old, &design, views()).unwrap();
        assert!(plan.notes.contains(&note), "{plan:?}");
    }

    #[test]
    fn identity_is_read_from_its_own_spellings_only() {
        for extra in [
            "GENERATED BY DEFAULT AS IDENTITY",
            "auto_increment",
            "IDENTITY(1,1)",
        ] {
            assert!(is_identity(Some(extra)), "{extra}");
        }
        for extra in [
            "GENERATED ALWAYS AS (identity_no * 2) STORED",
            "DEFAULT_GENERATED",
        ] {
            assert!(!is_identity(Some(extra)), "{extra}");
        }
    }

    #[tokio::test]
    async fn sqlite_drops_a_plain_column_in_place() {
        let (_dir, mut session) = seeded(&[
            "CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, \
             a TEXT CHECK (a <> ''), b TEXT, c TEXT UNIQUE)",
            "CREATE INDEX t_b ON t (b)",
            "INSERT INTO t (a, b, c) VALUES ('x', 'y', 'z')",
        ])
        .await;
        let (_, mut design) = designed_on(session.as_mut(), "t").await;
        design.columns.retain(|c| c.name != "b");
        design.indexes.retain(|i| i.name != "t_b");
        let cancel = AtomicBool::new(false);
        let planned = plan(session.as_mut(), &design, &cancel).await.unwrap();
        assert!(!planned.rebuild && planned.blocked.is_none(), "{planned:?}");
        assert_eq!(
            planned.statements,
            [
                "DROP INDEX IF EXISTS \"t_b\"",
                "ALTER TABLE \"t\" DROP COLUMN \"b\"",
            ]
        );
        let drops = Note::DropsColumnData { column: "b".into() };
        assert!(planned.notes.contains(&drops), "{planned:?}");
        let outcome = apply(session.as_mut(), &design, &planned.statements, &cancel);
        assert_eq!(outcome.await.unwrap().done, 2);
        let rows = query(session.as_mut(), "SELECT id, a, c FROM t").await;
        let text = |v: &str| Value::Text(v.into());
        assert_eq!(rows, [[Value::Int(1), text("x"), text("z")]]);

        let (_, mut design) = designed_on(session.as_mut(), "t").await;
        design.columns.retain(|c| c.name != "c");
        design
            .indexes
            .retain(|i| !i.columns.contains(&"c".to_owned()));
        let unique = plan(session.as_mut(), &design, &cancel).await.unwrap();
        assert!(unique.rebuild, "{unique:?}");
    }

    #[tokio::test]
    async fn sqlite_rebuilds_to_drop_a_column_another_table_references() {
        let (_dir, mut session) = seeded(&[
            "CREATE TABLE parent (id INTEGER PRIMARY KEY, code TEXT)",
            "CREATE UNIQUE INDEX parent_code ON parent (code)",
            "CREATE TABLE child (id INTEGER PRIMARY KEY, code TEXT REFERENCES parent (code))",
            "INSERT INTO parent VALUES (1, 'a')",
            "INSERT INTO child VALUES (1, 'a')",
        ])
        .await;
        let (before, mut design) = designed_on(session.as_mut(), "parent").await;
        design.columns.retain(|c| c.name != "code");
        design.indexes.clear();
        let cancel = AtomicBool::new(false);
        let planned = plan(session.as_mut(), &design, &cancel).await.unwrap();
        assert!(planned.rebuild && planned.blocked.is_none(), "{planned:?}");
        let refused = apply(session.as_mut(), &design, &planned.statements, &cancel);
        let refused = refused.await.unwrap_err();
        assert!(
            refused.message.contains("foreign key mismatch"),
            "{refused:?}"
        );
        let (after, _) = designed_on(session.as_mut(), "parent").await;
        assert_eq!(after.ddl, before.ddl);
        assert_eq!(after.indexes.len(), 1);
    }

    #[tokio::test]
    async fn sqlite_rebuild_script_runs_by_hand() {
        let (_dir, mut session) = seeded(&[
            "CREATE TABLE parent (id INTEGER PRIMARY KEY, name TEXT)",
            "CREATE TABLE child (id INTEGER PRIMARY KEY, \
             parent_id INTEGER REFERENCES parent (id) ON DELETE CASCADE)",
            "CREATE VIEW parent_names AS SELECT name FROM parent",
            "INSERT INTO parent VALUES (1, 'a'), (2, 'b')",
            "INSERT INTO child VALUES (1, 1), (2, 2)",
            "PRAGMA foreign_keys=1",
        ])
        .await;
        let (_, mut design) = designed_on(session.as_mut(), "parent").await;
        design.columns[1].type_name = "VARCHAR(20)".into();
        let cancel = AtomicBool::new(false);
        let planned = plan(session.as_mut(), &design, &cancel).await.unwrap();
        assert!(planned.rebuild, "{planned:?}");
        for sql in &planned.script {
            assert!(query(session.as_mut(), sql).await.is_empty(), "{sql}");
        }
        let counts = "SELECT (SELECT count(*) FROM child), (SELECT count(*) FROM parent_names)";
        assert_eq!(
            query(session.as_mut(), counts).await,
            [vec![Value::Int(2); 2]]
        );
        let keys = query(session.as_mut(), "PRAGMA foreign_keys").await;
        assert_eq!(keys, [[Value::Int(1)]]);
        let (details, _) = designed_on(session.as_mut(), "parent").await;
        assert_eq!(details.columns[1].type_name, "VARCHAR(20)");
    }
}
