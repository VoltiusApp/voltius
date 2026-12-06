use crate::describe::{
    column_sql, constraint_sql, ddl_name, drop_foreign_keys, drop_statement, index_sql,
    own_indexes, rebuilt_method, script, ColumnDetail, ConstraintDetail, ConstraintKind,
    ConstraintTarget, IndexDetail, TableDetails,
};
use crate::dump::{
    check, computed, foreign_key_checks, order_by, references, sequences, stopped, view_reads,
};
use crate::export::string_literal;
use crate::sql::{is_mysql, mentions, quote_ident, requalify, split_batches, without_definer};
use crate::{
    Collected, DbError, DbErrorKind, Engine, ExecOptions, Session, TableKind, TableRef, Value,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::slice;
use std::sync::atomic::AtomicBool;

pub(crate) const WHAT: &str = "Comparison";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaSnapshot {
    pub engine: Engine,
    pub schema: String,
    pub objects: Vec<SnapshotObject>,
    /// The schema's own enums, domains and alias types.
    pub types: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotObject {
    pub table: TableRef,
    pub view: bool,
    pub details: TableDetails,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotProgress {
    pub objects_done: u32,
    pub objects: u32,
    pub current: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffKind {
    Create,
    Drop,
    Alter,
}

/// When a statement runs; `SchemaDiff::script` runs every picked entry's statements phase by phase.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    DropViews,
    DropForeignKeys,
    DropTables,
    DropKeys,
    CreateTables,
    Columns,
    Adds,
    ForeignKeys,
    CreateViews,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Statement {
    pub phase: Phase,
    /// Picked statements run in ascending rank.
    pub rank: usize,
    pub sql: String,
    /// Several entries may carry it (a key lifted around their changes); a script runs it once.
    pub(crate) shared: bool,
}

impl Statement {
    fn new(phase: Phase, sql: String, shared: bool) -> Self {
        Statement {
            phase,
            rank: 0,
            sql,
            shared,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConstraintChange {
    pub constraint: ConstraintKind,
    pub columns: Vec<String>,
    pub references: Option<String>,
    /// Checks and exclusions only.
    pub definition: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Change {
    ColumnAdded {
        column: String,
        type_name: String,
    },
    ColumnRemoved {
        column: String,
    },
    ColumnType {
        column: String,
        from: String,
        to: String,
    },
    ColumnNullable {
        column: String,
        nullable: bool,
    },
    ColumnDefault {
        column: String,
        from: Option<String>,
        to: Option<String>,
    },
    ColumnGenerated {
        column: String,
        from: Option<String>,
        to: Option<String>,
    },
    ColumnCollation {
        column: String,
        from: Option<String>,
        to: Option<String>,
    },
    ConstraintAdded(ConstraintChange),
    ConstraintRemoved(ConstraintChange),
    IndexAdded {
        name: String,
    },
    IndexRemoved {
        name: String,
    },
    IndexChanged {
        name: String,
    },
    /// A key or index of `table` dropped and added again around another change.
    Rebuilt {
        table: String,
        name: String,
    },
    ViewDefinition,
    /// Dropped and created again because it reads `reads`, which changes shape.
    ViewRebuilt {
        reads: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Note {
    SqliteRebuild,
    SqliteRebuildLoses {
        features: Vec<String>,
    },
    GeneratedColumn,
    UnnamedConstraint,
    IndexNotRebuilt {
        name: String,
        method: String,
    },
    NotNullOnExistingRows {
        column: String,
    },
    AddNotNullWithoutDefault {
        column: String,
    },
    DropsColumnData {
        column: String,
    },
    /// A user-defined type of the source's schema that the target's lacks.
    TypeMissing {
        name: String,
    },
    ImplicitCommit,
    DependentViews {
        views: Vec<String>,
    },
    RenameThenChange {
        column: String,
    },
    ReferencingTypeMismatch {
        table: String,
        column: String,
    },
    ReferencedFromOtherSchemas {
        tables: Vec<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum NoSqlReason {
    DifferentEngines { source: Engine, target: Engine },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffEntry {
    pub kind: DiffKind,
    /// The object as the target names it.
    pub object: TableRef,
    pub view: bool,
    pub changes: Vec<Change>,
    /// Changes the statements leave out, and warnings about the ones they make.
    pub notes: Vec<Note>,
    pub statements: Vec<Statement>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaDiff {
    pub source_engine: Engine,
    /// The statements are written for this engine.
    pub target_engine: Engine,
    pub entries: Vec<DiffEntry>,
    pub sql_available: bool,
    pub reason: Option<NoSqlReason>,
}

impl SchemaDiff {
    pub fn script(&self, picked: &[usize]) -> String {
        script(self.target_engine, self.statements(picked))
    }

    pub fn statements(&self, picked: &[usize]) -> Vec<String> {
        let chosen = self.entries.iter().enumerate();
        let chosen = chosen.filter(|(i, _)| picked.contains(i));
        let mut statements: Vec<&Statement> = chosen.flat_map(|(_, e)| &e.statements).collect();
        statements.sort_by_key(|s| s.rank);
        let mut shared = HashSet::new();
        statements.retain(|s| !s.shared || shared.insert(s.sql.as_str()));
        let engine = self.target_engine;
        let wrapped = is_mysql(engine) && !statements.is_empty();
        let checks = |on: bool| {
            let shown = if wrapped {
                foreign_key_checks(engine, on)
            } else {
                Vec::new()
            };
            shown.into_iter()
        };
        let sql = statements.into_iter().map(|s| s.sql.clone());
        let all = checks(false).chain(sql).chain(checks(true));
        all.collect()
    }
}

pub fn default_schema(engine: Engine) -> Option<&'static str> {
    match engine {
        Engine::Postgres => Some("public"),
        Engine::Mssql => Some("dbo"),
        Engine::Sqlite => Some("main"),
        Engine::Mysql | Engine::Mariadb => None,
    }
}

/// The tables and views of one schema (the current database on MySQL and MariaDB).
pub async fn snapshot(
    session: &mut dyn Session,
    schema: Option<&str>,
    cancel: &AtomicBool,
    mut progress: impl FnMut(SnapshotProgress) + Send,
) -> Result<SchemaSnapshot, DbError> {
    let engine = session.engine();
    let stop = |e: DbError| stopped(cancel, WHAT, e);
    let tree = session.schema().await.map_err(stop)?;
    let name = match schema.or(default_schema(engine)) {
        Some(name) => name.to_owned(),
        None => {
            let list = session.databases().await.map_err(stop)?;
            list.current.unwrap_or_default()
        }
    };
    let nodes: Vec<(TableRef, bool)> = tree
        .schemas
        .into_iter()
        .filter(|s| s.name == name)
        .flat_map(|s| s.tables)
        .map(|t| {
            let table = TableRef {
                schema: name.clone(),
                table: t.name,
                qualify: true,
            };
            (table, t.kind == TableKind::View)
        })
        .collect();
    let tables: Vec<TableRef> = nodes.iter().map(|(t, _)| t.clone()).collect();
    let total = tables.len() as u32;
    let mut report = |done: usize| {
        progress(SnapshotProgress {
            objects_done: done as u32,
            objects: total,
            current: tables.get(done).map(|t| t.table.clone()),
        })
    };
    check(cancel, WHAT)?;
    let described = session.describe_schema(&name, &tables, cancel, &mut report);
    let described = described.await.map_err(stop)?;
    let objects = nodes.into_iter().zip(described);
    let objects = objects.map(|((table, view), details)| SnapshotObject {
        table,
        view,
        details,
    });
    let types = match types_sql(engine, &name) {
        Some(sql) => catalog_rows(session, &sql, cancel).await?,
        None => Vec::new(),
    };
    check(cancel, WHAT)?;
    let types = types.iter().filter_map(|row| row.first().map(Value::text));
    Ok(SchemaSnapshot {
        engine,
        schema: name,
        objects: objects.collect(),
        types: types.collect(),
    })
}

fn types_sql(engine: Engine, schema: &str) -> Option<String> {
    let schema = string_literal(engine, schema);
    Some(match engine {
        Engine::Postgres => format!(
            "SELECT t.typname FROM pg_catalog.pg_type t \
             JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace \
             LEFT JOIN pg_catalog.pg_class c ON c.oid = t.typrelid \
             WHERE n.nspname = {schema} \
             AND (t.typtype IN ('e', 'd', 'r') OR (t.typtype = 'c' AND c.relkind = 'c'))"
        ),
        Engine::Mssql => format!(
            "SELECT t.name FROM sys.types t \
             WHERE t.is_user_defined = 1 AND t.schema_id = SCHEMA_ID({schema})"
        ),
        Engine::Mysql | Engine::Mariadb | Engine::Sqlite => return None,
    })
}

// A catalog read that only refines the result: on failure only a cancel stops the run.
pub(crate) fn tolerated<T: Default>(
    ran: Result<T, DbError>,
    cancel: &AtomicBool,
) -> Result<T, DbError> {
    match ran {
        Err(e) if e.kind != DbErrorKind::Cancelled => check(cancel, WHAT).map(|()| T::default()),
        ran => ran,
    }
}

pub(crate) async fn catalog_query(
    session: &mut dyn Session,
    sql: &str,
) -> Result<Vec<Vec<Value>>, DbError> {
    let mut found = Collected::default();
    let opts = ExecOptions::rows(10_000, 10_000);
    session.execute(sql, &opts, &mut found).await?;
    Ok(found.into_first_rows())
}

/// A catalog query whose rows only refine the result: none when it can't be read.
pub(crate) async fn catalog_rows(
    session: &mut dyn Session,
    sql: &str,
    cancel: &AtomicBool,
) -> Result<Vec<Vec<Value>>, DbError> {
    tolerated(catalog_query(session, sql).await, cancel)
}

fn with_args(base: &str, args: Option<String>) -> String {
    match args {
        Some(args) => format!("{base}({args})"),
        None => base.to_owned(),
    }
}

fn sized(base: &str, args: Option<String>, default: &str) -> String {
    with_args(base, Some(args.unwrap_or_else(|| default.to_owned())))
}

fn decimal_args(args: Option<String>, precision: u32) -> String {
    match args {
        None => format!("{precision},0"),
        Some(a) if a.contains(',') => a,
        Some(a) => format!("{a},0"),
    }
}

fn float_type(args: Option<String>, single: &str, double: &str) -> String {
    let precision = args.and_then(|a| a.parse::<u32>().ok());
    let name = if precision.is_some_and(|p| p <= 24) {
        single
    } else {
        double
    };
    name.to_owned()
}

fn zoned(base: &str, args: Option<String>, zone: &str) -> String {
    format!("{} {zone} time zone", with_args(base, args))
}

fn postgres_type(name: &str, args: Option<String>) -> String {
    let base = match name {
        "int" | "int4" | "integer" | "serial" | "serial4" => "integer",
        "int2" | "smallint" | "smallserial" | "serial2" => "smallint",
        "int8" | "bigint" | "bigserial" | "serial8" => "bigint",
        "float4" | "real" => "real",
        "float8" | "double precision" => "double precision",
        "float" => return float_type(args, "real", "double precision"),
        "bool" | "boolean" => "boolean",
        "varchar" | "character varying" => "character varying",
        "char" | "character" | "bpchar" => "character",
        "decimal" | "numeric" => "numeric",
        "varbit" | "bit varying" => "bit varying",
        "timestamp" | "timestamp without time zone" => return zoned("timestamp", args, "without"),
        "timestamptz" | "timestamp with time zone" => return zoned("timestamp", args, "with"),
        "time" | "time without time zone" => return zoned("time", args, "without"),
        "timetz" | "time with time zone" => return zoned("time", args, "with"),
        other => other,
    };
    with_args(base, args)
}

const MYSQL_MODIFIERS: [&str; 3] = ["unsigned", "signed", "zerofill"];

fn mysql_type(name: &str, args: Option<String>) -> String {
    let mut words: Vec<&str> = name.split(' ').collect();
    let mut modifiers = Vec::new();
    while let Some(last) = words.last().copied() {
        if !MYSQL_MODIFIERS.contains(&last) {
            break;
        }
        words.pop();
        if last != "signed" {
            modifiers.insert(0, last);
        }
    }
    let joined = words.join(" ");
    let (base, args) = match joined.as_str() {
        "int" | "integer" => ("int", None),
        "tinyint" | "smallint" | "mediumint" | "bigint" => (joined.as_str(), None),
        "bool" | "boolean" => ("tinyint", None),
        "dec" | "numeric" | "fixed" | "decimal" => ("decimal", Some(decimal_args(args, 10))),
        "double precision" | "real" | "double" => ("double", args),
        "character varying" => ("varchar", args),
        "character" => ("char", args),
        other => (other, args),
    };
    let mut out = with_args(base, args);
    for modifier in modifiers {
        out.push(' ');
        out.push_str(modifier);
    }
    out
}

fn mssql_type(name: &str, args: Option<String>) -> String {
    match name {
        "integer" => "int".to_owned(),
        "dec" | "numeric" | "decimal" => with_args("decimal", Some(decimal_args(args, 18))),
        "character varying" | "char varying" | "varchar" => sized("varchar", args, "1"),
        "character" | "char" => sized("char", args, "1"),
        "national character varying" | "national char varying" | "nvarchar" => {
            sized("nvarchar", args, "1")
        }
        "national character" | "national char" | "nchar" => sized("nchar", args, "1"),
        "binary" | "varbinary" => sized(name, args, "1"),
        "double precision" => "float".to_owned(),
        "float" => float_type(args, "real", "float"),
        "rowversion" => "timestamp".to_owned(),
        "datetime2" | "time" | "datetimeoffset" => sized(name, args, "7"),
        other => with_args(other, args),
    }
}

/// One spelling per type, so that the engine's aliases (`int4`, `integer`) compare equal.
pub fn normalise_type(engine: Engine, type_name: &str) -> String {
    let mut rest = squash_spaces(type_name);
    let mut array = String::new();
    while let Some(stripped) = rest.strip_suffix("[]") {
        let next = stripped.trim_end().to_owned();
        rest = next;
        array.push_str("[]");
    }
    let (name, args) = type_parts(&rest);
    let typed = match engine {
        Engine::Postgres => postgres_type(&name, args),
        Engine::Mysql | Engine::Mariadb => mysql_type(&name, args),
        Engine::Mssql => mssql_type(&name, args),
        Engine::Sqlite => with_args(&name, args),
    };
    typed + &array
}

/// A type's lowercased name with its arguments taken out (`timestamp with time zone`), and those.
pub(crate) fn type_parts(type_name: &str) -> (String, Option<String>) {
    let rest = squash_spaces(type_name);
    let (name, args) = match (rest.find('('), rest.rfind(')')) {
        (Some(open), Some(close)) if open < close => {
            let inside = &rest[open + 1..close];
            let args = if inside.contains('\'') {
                inside.trim().to_owned()
            } else {
                let compact: String = inside.split_whitespace().collect();
                compact.to_ascii_lowercase()
            };
            let outside = format!("{} {}", &rest[..open], &rest[close + 1..]);
            (squash_spaces(&outside), Some(args))
        }
        _ => (rest, None),
    };
    (name.to_ascii_lowercase(), args)
}

fn squash_spaces(text: &str) -> String {
    let words: Vec<&str> = text.split_whitespace().collect();
    words.join(" ")
}

fn squash(text: &str) -> String {
    let joined = squash_spaces(text);
    joined.trim_end_matches(';').trim_end().to_owned()
}

// MySQL's catalog keeps literal defaults unquoted and expressions without their parentheses.
fn mysql_default(value: &str, extra: &str) -> String {
    let lower = value.to_ascii_lowercase();
    if extra.contains("DEFAULT_GENERATED") {
        if lower.starts_with("current_timestamp") {
            value.to_owned()
        } else {
            format!("({value})")
        }
    } else if lower.starts_with("b'") || lower.starts_with("0x") {
        value.to_owned()
    } else {
        string_literal(Engine::Mysql, value)
    }
}

pub(crate) fn mysql_raw_default(sql: &str) -> (String, bool) {
    let sql = sql.trim();
    let lower = sql.to_ascii_lowercase();
    if lower.starts_with("current_timestamp") {
        return (sql.to_owned(), true);
    }
    if let Some(inner) = sql.strip_prefix('(').and_then(|s| s.strip_suffix(')')) {
        return (inner.to_owned(), true);
    }
    let number = sql.parse::<f64>().is_ok() && sql.chars().all(|c| "0123456789+-.eE".contains(c));
    let literal = number || sql.eq_ignore_ascii_case("NULL");
    let literal = literal
        || ["b'", "x'", "0x", "0b"]
            .iter()
            .any(|p| lower.starts_with(p));
    match sql.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')) {
        Some(inner) => (inner.replace("''", "'").replace("\\\\", "\\"), false),
        None => (sql.to_owned(), !literal),
    }
}

pub(crate) fn default_sql(engine: Engine, column: &ColumnDetail) -> Option<String> {
    let value = column.default.as_deref()?;
    match engine {
        Engine::Mariadb if value.eq_ignore_ascii_case("NULL") => None,
        Engine::Mysql => {
            let extra = column.extra.as_deref().unwrap_or_default();
            Some(mysql_default(value, extra))
        }
        _ => Some(value.to_owned()),
    }
}

fn mysql_extra(extra: Option<&str>) -> Option<String> {
    let kept = extra?.replace("DEFAULT_GENERATED", "");
    let kept = kept.trim();
    (!kept.is_empty()).then(|| kept.to_owned())
}

fn split(engine: Engine, script: &str) -> Vec<String> {
    match split_batches(engine, script) {
        Ok(ranges) => ranges.into_iter().map(|r| script[r].to_owned()).collect(),
        Err(_) => vec![script.trim().to_owned()],
    }
}

pub(crate) fn kept_extra(engine: Engine, column: &ColumnDetail) -> Option<String> {
    if is_mysql(engine) {
        mysql_extra(column.extra.as_deref())
    } else {
        column.extra.clone()
    }
}

pub(crate) fn column_definition(
    source: Engine,
    engine: Engine,
    collations: bool,
    column: &ColumnDetail,
) -> String {
    let column = ColumnDetail {
        default: default_sql(source, column),
        extra: kept_extra(engine, column),
        collation: column.collation.clone().filter(|_| collations),
        ..column.clone()
    };
    column_sql(engine, &column)
}

// MySQL's `on update CURRENT_TIMESTAMP` fills a column on UPDATE only, never on INSERT.
fn fills_on_insert(extra: &str) -> bool {
    let lower = extra.to_ascii_lowercase();
    let before = lower.split("on update").next().unwrap_or_default();
    !before.replace("default_generated", "").trim().is_empty()
}

pub(crate) fn unfilled(column: &ColumnDetail) -> bool {
    let filled = column.extra.as_deref().is_some_and(fills_on_insert);
    !column.nullable && column.default.is_none() && !filled
}

fn constraint_change(constraint: &ConstraintDetail) -> ConstraintChange {
    let described = matches!(
        constraint.kind,
        ConstraintKind::Check | ConstraintKind::Exclusion
    );
    ConstraintChange {
        constraint: constraint.kind,
        columns: constraint.columns.clone(),
        references: constraint.references.as_ref().map(|r| r.table.clone()),
        definition: described.then(|| constraint.definition.clone()),
    }
}

/// The phases a key of this kind is dropped and added in.
fn key_phases(kind: ConstraintKind) -> (Phase, Phase) {
    if kind == ConstraintKind::ForeignKey {
        (Phase::DropForeignKeys, Phase::ForeignKeys)
    } else {
        (Phase::DropKeys, Phase::Adds)
    }
}

fn altered(table: &str, clause: &str) -> String {
    format!("ALTER TABLE {table} {clause}")
}

// MySQL makes and renames the index behind a foreign key itself, so those indexes aren't compared.
fn compared_indexes(engine: Engine, details: &TableDetails) -> Vec<&IndexDetail> {
    let keys = || {
        let found = details.constraints.iter();
        found.filter(|c| c.kind == ConstraintKind::ForeignKey)
    };
    let plain = |i: &IndexDetail| {
        i.method
            .as_deref()
            .is_none_or(|m| matches!(m, "BTREE" | "HASH"))
    };
    let backs = |i: &IndexDetail| !i.unique && plain(i) && keys().any(|c| c.columns == i.columns);
    let own = own_indexes(details);
    own.filter(|i| !(is_mysql(engine) && backs(i))).collect()
}

// SHOW CREATE TABLE writes one definition per line, so the foreign keys come out line by line.
fn without_foreign_keys(ddl: &str) -> String {
    let key = |line: &&str| {
        let line = line.trim_start();
        line.starts_with("CONSTRAINT ") && line.contains(" FOREIGN KEY ")
    };
    let kept: Vec<&str> = ddl.lines().filter(|l| !key(l)).collect();
    let closing = |i: usize| {
        kept.get(i + 1)
            .is_some_and(|n| n.trim_start().starts_with(')'))
    };
    let lines = kept.iter().enumerate().map(|(i, line)| {
        if closing(i) {
            line.trim_end_matches(',')
        } else {
            *line
        }
    });
    lines.collect::<Vec<_>>().join("\n")
}

/// An index without its own definition, as `index_sql` can create it again.
pub(crate) fn rebuilt_index(engine: Engine, index: &IndexDetail) -> Result<IndexDetail, Note> {
    if engine == Engine::Sqlite {
        return Err(Note::SqliteRebuild);
    }
    let plain = |m: &&String| !(is_mysql(engine) && matches!(m.as_str(), "BTREE" | "HASH"));
    let method = index.method.as_ref().filter(plain).cloned();
    if let Some(method) = method.as_deref().filter(|m| !rebuilt_method(m)) {
        return Err(Note::IndexNotRebuilt {
            name: index.name.clone(),
            method: method.to_owned(),
        });
    }
    Ok(IndexDetail {
        method,
        ..index.clone()
    })
}

fn drop_index_if_present(engine: Engine, table: &str, name: &str, index: &str) -> Vec<String> {
    let quoted = quote_ident(engine, index);
    if engine == Engine::Mariadb {
        return vec![altered(table, &format!("DROP INDEX IF EXISTS {quoted}"))];
    }
    let drop = string_literal(engine, &altered(table, &format!("DROP INDEX {quoted}")));
    let (name, index) = (string_literal(engine, name), string_literal(engine, index));
    vec![
        format!(
            "SET @voltius_drop = (SELECT IF(COUNT(*) > 0, {drop}, 'DO 0') \
             FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() \
             AND TABLE_NAME = {name} AND INDEX_NAME = {index})"
        ),
        "PREPARE voltius_drop FROM @voltius_drop".to_owned(),
        "EXECUTE voltius_drop".to_owned(),
        "DEALLOCATE PREPARE voltius_drop".to_owned(),
    ]
}

impl SchemaSnapshot {
    fn local(&self, text: &str) -> String {
        squash(&requalify(self.engine, text, &self.schema, None))
    }

    fn view_text(&self, details: &TableDetails) -> String {
        if is_mysql(self.engine) {
            self.local(&without_definer(self.engine, &details.ddl))
        } else {
            self.local(&details.ddl)
        }
    }

    fn type_of(&self, column: &ColumnDetail) -> String {
        normalise_type(self.engine, &self.local(&column.type_name))
    }

    fn default_of(&self, column: &ColumnDetail) -> Option<String> {
        default_sql(self.engine, column).map(|d| self.local(&d))
    }

    fn extra_of(&self, column: &ColumnDetail) -> Option<String> {
        let extra = kept_extra(self.engine, column);
        extra.map(|e| self.local(&e).to_lowercase())
    }
}

pub(crate) fn family(engine: Engine) -> Engine {
    match engine {
        Engine::Mariadb => Engine::Mysql,
        other => other,
    }
}

fn case_sensitive(engine: Engine) -> bool {
    matches!(engine, Engine::Postgres | Engine::Mysql | Engine::Mariadb)
}

/// Why no alignment SQL is written between these engines, if none is.
pub fn no_sql_reason(source: Engine, target: Engine) -> Option<NoSqlReason> {
    let different = family(source) != family(target);
    different.then_some(NoSqlReason::DifferentEngines { source, target })
}

/// Whether names match case-insensitively between the two sides.
pub(crate) fn folds(source: Engine, target: Engine) -> bool {
    family(source) != family(target) || !(case_sensitive(source) && case_sensitive(target))
}

/// What a name is matched by when `fold` says names match case-insensitively.
pub(crate) fn name_key(fold: bool, name: &str) -> String {
    if fold {
        name.to_lowercase()
    } else {
        name.to_owned()
    }
}

#[derive(Default)]
struct Plan {
    changes: Vec<Change>,
    notes: Vec<Note>,
    statements: Vec<Statement>,
}

impl Plan {
    fn note(&mut self, note: Note) {
        if !self.notes.contains(&note) {
            self.notes.push(note);
        }
    }

    fn record(&mut self, changes: Vec<Change>, phase: Phase, sql: Result<Vec<String>, Note>) {
        self.changes.extend(changes);
        match sql {
            Ok(list) => self.add(phase, list, false),
            Err(note) => self.note(note),
        }
    }

    fn add(&mut self, phase: Phase, list: Vec<String>, shared: bool) {
        let made = list
            .into_iter()
            .map(|sql| Statement::new(phase, sql, shared));
        self.statements.extend(made);
    }
}

#[derive(Default)]
struct ColumnChange {
    ty: bool,
    null: bool,
    default: bool,
    extra: bool,
    changes: Vec<Change>,
}

/// A key or index dropped and added again because a change it rests on needs it gone.
struct Forced {
    key: (String, String),
    change: Change,
    drop: (Phase, Result<Vec<String>, Note>),
    add: (Phase, Result<Vec<String>, Note>),
}

struct Ctx<'a> {
    source: &'a SchemaSnapshot,
    target: &'a SchemaSnapshot,
    engine: Engine,
    fold: bool,
    sql: bool,
    // Designer only: constraints match by name too, and SQLite drops a column in place if it can.
    designer: bool,
}

impl Ctx<'_> {
    fn key(&self, name: &str) -> String {
        name_key(self.fold, name)
    }

    // Collation names differ between MySQL and MariaDB, so only one engine compares and writes them.
    fn collations(&self) -> bool {
        is_mysql(self.engine) && self.source.engine == self.target.engine
    }

    fn same(&self, a: &str, b: &str) -> bool {
        self.key(a) == self.key(b)
    }

    // MySQL scripts run in the target database, so its own names stay unqualified there.
    fn moved(&self, text: &str) -> String {
        let (from, to) = (&self.source.schema, &self.target.schema);
        if is_mysql(self.engine) {
            requalify(self.engine, text, from, None)
        } else if from == to {
            text.to_owned()
        } else {
            requalify(self.engine, text, from, Some(to))
        }
    }

    fn find<'s>(
        &self,
        list: &'s SchemaSnapshot,
        object: &SnapshotObject,
    ) -> Option<&'s SnapshotObject> {
        let mut objects = list.objects.iter();
        objects.find(|o| o.view == object.view && self.same(&o.table.table, &object.table.table))
    }

    fn constraint_key(&self, snapshot: &SchemaSnapshot, c: &ConstraintDetail) -> String {
        let shape = self.constraint_shape(snapshot, c);
        match c.name.as_deref().filter(|_| self.designer) {
            Some(name) => format!("{shape} {name:?}"),
            None => shape,
        }
    }

    fn constraint_shape(&self, snapshot: &SchemaSnapshot, c: &ConstraintDetail) -> String {
        let structural = matches!(
            c.kind,
            ConstraintKind::PrimaryKey | ConstraintKind::Unique | ConstraintKind::ForeignKey
        );
        if self.sql || !structural {
            return format!("{:?} {}", c.kind, snapshot.local(&c.definition));
        }
        let columns: Vec<String> = c.columns.iter().map(|n| self.key(n)).collect();
        let to = c.references.as_ref().map(|r| self.key(&r.table));
        format!("{:?} {columns:?} {to:?}", c.kind)
    }

    fn index_key(&self, snapshot: &SchemaSnapshot, index: &IndexDetail) -> String {
        if let Some(definition) = index.definition.as_ref().filter(|_| self.sql) {
            return snapshot.local(definition);
        }
        let columns: Vec<String> = index.columns.iter().map(|c| self.key(c)).collect();
        let method = index.method.as_ref().filter(|_| self.sql);
        let (unique, included, filter) = (index.unique, &index.included, &index.filter);
        format!("{unique} {method:?} {columns:?} {included:?} {filter:?}")
    }

    fn drop_constraint(
        &self,
        table: &str,
        constraint: &ConstraintDetail,
    ) -> Result<Vec<String>, Note> {
        let engine = self.engine;
        let kind = constraint.kind;
        match (engine, kind, constraint.name.as_deref()) {
            (Engine::Sqlite, ..) => Err(Note::SqliteRebuild),
            (Engine::Mysql | Engine::Mariadb, ConstraintKind::PrimaryKey, _) => {
                Ok(vec![altered(table, "DROP PRIMARY KEY")])
            }
            (_, _, None) => Err(Note::UnnamedConstraint),
            (Engine::Mysql | Engine::Mariadb, _, Some(name)) => {
                let quoted = quote_ident(engine, name);
                let clause = match kind {
                    ConstraintKind::ForeignKey => "FOREIGN KEY",
                    ConstraintKind::Unique => "INDEX",
                    _ if engine == Engine::Mysql => "CHECK",
                    _ => "CONSTRAINT",
                };
                Ok(vec![altered(table, &format!("DROP {clause} {quoted}"))])
            }
            (_, _, Some(name)) => {
                let quoted = quote_ident(engine, name);
                Ok(vec![altered(table, &format!("DROP CONSTRAINT {quoted}"))])
            }
        }
    }

    fn add_constraint(
        &self,
        table: &str,
        constraint: &ConstraintDetail,
    ) -> Result<Vec<String>, Note> {
        let engine = self.engine;
        let clause = match (engine, constraint.kind) {
            (Engine::Sqlite, _) => return Err(Note::SqliteRebuild),
            (Engine::Mysql | Engine::Mariadb, ConstraintKind::PrimaryKey) => {
                constraint.definition.clone()
            }
            _ => constraint_sql(engine, constraint),
        };
        let clause = format!("ADD {}", self.moved(&clause));
        Ok(vec![altered(table, &clause)])
    }

    fn drop_index(&self, table: &str, index: &IndexDetail) -> Result<Vec<String>, Note> {
        let engine = self.engine;
        let quoted = quote_ident(engine, &index.name);
        let sql = match engine {
            Engine::Postgres => {
                let schema = quote_ident(engine, &self.target.schema);
                format!("DROP INDEX IF EXISTS {schema}.{quoted}")
            }
            Engine::Mssql => format!("DROP INDEX IF EXISTS {quoted} ON {table}"),
            Engine::Mysql | Engine::Mariadb => format!("DROP INDEX {quoted} ON {table}"),
            Engine::Sqlite if index.definition.is_none() => return Err(Note::SqliteRebuild),
            Engine::Sqlite => format!("DROP INDEX IF EXISTS {quoted}"),
        };
        Ok(vec![sql])
    }

    fn create_index(&self, table: &str, index: &IndexDetail) -> Result<Vec<String>, Note> {
        if let Some(definition) = &index.definition {
            return Ok(vec![self.moved(definition)]);
        }
        let built = rebuilt_index(self.engine, index)?;
        Ok(vec![self.moved(&index_sql(self.engine, table, &built))])
    }

    fn missing_types<'c>(&self, columns: impl Iterator<Item = &'c ColumnDetail>) -> Vec<Note> {
        let (source, target) = (self.source, self.target);
        let columns: Vec<&ColumnDetail> = columns.collect();
        let lacking = source.types.iter();
        let lacking = lacking.filter(|t| !target.types.iter().any(|o| self.same(o, t)));
        let used = |t: &&String| {
            let reads = |c: &&ColumnDetail| mentions(source.engine, &c.type_name, t);
            columns.iter().any(reads)
        };
        let used = lacking.filter(used);
        used.map(|t| Note::TypeMissing { name: t.clone() })
            .collect()
    }

    fn created(&self, object: &SnapshotObject) -> Vec<Statement> {
        let (engine, details) = (self.engine, &object.details);
        let ddl = details.ddl_before_data.as_ref().unwrap_or(&details.ddl);
        let (ddl, keys) = match (object.view, is_mysql(engine)) {
            (true, true) => (without_definer(engine, ddl), Vec::new()),
            (false, true) => {
                let table = ddl_name(engine, &object.table);
                let keys = details.constraints.iter();
                let keys = keys.filter(|c| c.kind == ConstraintKind::ForeignKey);
                let added = keys.filter_map(|c| self.add_constraint(&table, c).ok());
                (without_foreign_keys(ddl), added.flatten().collect())
            }
            (_, false) => (ddl.clone(), Vec::new()),
        };
        let (create, then) = match (object.view, engine) {
            (true, _) => (Phase::CreateViews, Phase::CreateViews),
            (false, Engine::Sqlite) => (Phase::CreateTables, Phase::CreateViews),
            (false, _) => (Phase::CreateTables, Phase::ForeignKeys),
        };
        let owned = sequences(engine, &details.columns).into_iter();
        let made = owned.chain(split(engine, &ddl)).map(|s| (create, s));
        let after = details.after_data.iter().map(|s| (then, s.clone()));
        let moved = made.chain(after).map(|(p, s)| (p, self.moved(&s)));
        let keys = keys.into_iter().map(|s| (Phase::ForeignKeys, s));
        let all = moved.chain(keys);
        all.map(|(phase, sql)| Statement::new(phase, sql, false))
            .collect()
    }

    fn dropped(&self, object: &SnapshotObject) -> Vec<Statement> {
        let (engine, details) = (self.engine, &object.details);
        let mut plan = Plan::default();
        if !object.view {
            let keys = drop_foreign_keys(engine, &object.table, details);
            plan.add(Phase::DropForeignKeys, keys, false);
        }
        let phase = if object.view {
            Phase::DropViews
        } else {
            Phase::DropTables
        };
        let dropped = drop_statement(engine, &object.table, details.kind);
        plan.add(phase, vec![dropped], false);
        plan.statements
    }

    fn entry(&self, kind: DiffKind, object: &SnapshotObject, plan: Plan) -> DiffEntry {
        let with_sql = self.sql;
        DiffEntry {
            kind,
            object: TableRef {
                schema: self.target.schema.clone(),
                table: object.table.table.clone(),
                qualify: true,
            },
            view: object.view,
            changes: plan.changes,
            notes: if with_sql { plan.notes } else { Vec::new() },
            statements: if with_sql {
                plan.statements
            } else {
                Vec::new()
            },
        }
    }

    fn whole(&self, kind: DiffKind, object: &SnapshotObject) -> DiffEntry {
        let statements = match kind {
            DiffKind::Drop => self.dropped(object),
            DiffKind::Create | DiffKind::Alter => self.created(object),
        };
        let notes = match kind {
            DiffKind::Create if !object.view => self.missing_types(object.details.columns.iter()),
            _ => Vec::new(),
        };
        let plan = Plan {
            statements,
            notes,
            ..Plan::default()
        };
        self.entry(kind, object, plan)
    }

    fn forced(&self, cause: &Alter<'_>, all: &[Alter<'_>]) -> Vec<Forced> {
        let touched = |columns: &[String]| {
            let hit = |c: &String| cause.touched.iter().any(|t| self.same(t, c));
            columns.iter().any(hit)
        };
        let mut found = Vec::new();
        let mut lifted_key = false;
        if self.engine == Engine::Mssql && !cause.touched.is_empty() {
            for (old, new) in cause.kept_constraints() {
                let reads = |t: &String| mentions(self.engine, &old.definition, t);
                let checked = old.kind == ConstraintKind::Check && cause.touched.iter().any(reads);
                if old.kind != ConstraintKind::ForeignKey && (touched(&old.columns) || checked) {
                    lifted_key |= old.kind != ConstraintKind::Check;
                    found.push(cause.force_constraint(old, new));
                }
            }
            for (old, new) in cause.kept_indexes() {
                if touched(&old.columns) || touched(&old.included) {
                    found.push(cause.force_index(old, new));
                }
            }
        }
        // SQL Server lifts the keys a retyped column is in; the others refuse retyping a referenced one.
        let retyped = self.engine != Engine::Mssql && !cause.touched.is_empty();
        let rekeyed = cause.unkeyed || lifted_key || retyped;
        let table = &cause.old.table;
        let points =
            |r: &ConstraintTarget| r.schema == table.schema && self.same(&r.table, &table.table);
        for owner in all {
            let own = std::ptr::eq(owner.old, cause.old);
            for (old, new) in owner.kept_constraints() {
                if old.kind != ConstraintKind::ForeignKey {
                    continue;
                }
                let referenced = rekeyed && old.references.as_ref().is_some_and(points);
                if (own && touched(&old.columns)) || referenced {
                    found.push(owner.force_constraint(old, new));
                }
            }
        }
        found
    }

    fn cascade(&self, alters: &mut [Alter<'_>]) {
        if !self.sql || self.engine == Engine::Sqlite {
            return;
        }
        for i in 0..alters.len() {
            let forced = self.forced(&alters[i], alters);
            let plan = &mut alters[i].plan;
            let mut seen: Vec<(String, String)> = Vec::new();
            for item in forced {
                if seen.contains(&item.key) {
                    continue;
                }
                seen.push(item.key);
                match (item.drop, item.add) {
                    ((drop_phase, Ok(drop)), (add_phase, Ok(add))) => {
                        plan.changes.push(item.change);
                        plan.add(drop_phase, drop, true);
                        plan.add(add_phase, add, true);
                    }
                    ((_, Err(note)), _) | (_, (_, Err(note))) => plan.note(note),
                }
            }
        }
    }

    fn entries(&self) -> Vec<DiffEntry> {
        let (source, target) = (self.source, self.target);
        let gone = target
            .objects
            .iter()
            .filter(|o| self.find(source, o).is_none());
        let (gone_views, mut gone_tables): (Vec<_>, Vec<_>) = gone.partition(|o| o.view);
        let new = source
            .objects
            .iter()
            .filter(|o| self.find(target, o).is_none());
        let mut new_tables: Vec<&SnapshotObject> = new.filter(|o| !o.view).collect();
        let mut views: Vec<&SnapshotObject> = source.objects.iter().filter(|o| o.view).collect();
        by_keys(source.engine, &mut new_tables);
        by_keys(target.engine, &mut gone_tables);
        gone_tables.reverse();
        by_reads(source.engine, &mut views);

        let tables = source.objects.iter().filter(|o| !o.view);
        let pairs = tables.filter_map(|o| Some((o, self.find(target, o)?)));
        let mut alters: Vec<Alter<'_>> = pairs.map(|(n, o)| Alter::run(self, n, o)).collect();
        self.cascade(&mut alters);
        let reshaped = alters.iter().filter(|a| a.reshaped);
        let reshaped: Vec<String> = reshaped.map(|a| a.old.table.table.clone()).collect();

        let mut entries: Vec<DiffEntry> = new_tables
            .iter()
            .map(|o| self.whole(DiffKind::Create, o))
            .collect();
        entries.extend(alters.into_iter().filter_map(Alter::finish));
        entries.extend(gone_tables.iter().map(|o| self.whole(DiffKind::Drop, o)));

        let kept: Vec<(&SnapshotObject, &SnapshotObject)> = views
            .iter()
            .filter_map(|v| Some((*v, self.find(target, v)?)))
            .collect();
        let reasons = self.view_reasons(&kept, &reshaped, &gone_views);
        let mut leaving: Vec<&SnapshotObject> = gone_views.clone();
        for view in &views {
            let Some(i) = kept.iter().position(|(new, _)| std::ptr::eq(*new, *view)) else {
                entries.push(self.whole(DiffKind::Create, view));
                continue;
            };
            let (new, old) = kept[i];
            let Some(reason) = reasons[i].clone() else {
                continue;
            };
            leaving.push(old);
            let mut statements = self.dropped(old);
            statements.extend(self.created(new));
            let plan = Plan {
                changes: vec![reason],
                notes: Vec::new(),
                statements,
            };
            entries.push(self.entry(DiffKind::Alter, old, plan));
        }
        entries.extend(gone_views.iter().map(|o| self.whole(DiffKind::Drop, o)));

        by_reads(target.engine, &mut leaving);
        leaving.reverse();
        let dropping: Vec<String> = leaving.iter().map(|o| self.key(&o.table.table)).collect();
        self.rank(&mut entries, &dropping);
        entries
    }

    // Changed views, and unchanged ones that read a reshaped table or a view that goes.
    fn view_reasons(
        &self,
        kept: &[(&SnapshotObject, &SnapshotObject)],
        reshaped: &[String],
        gone_views: &[&SnapshotObject],
    ) -> Vec<Option<Change>> {
        let (source, target) = (self.source, self.target);
        let changed = |(new, old): &(&SnapshotObject, &SnapshotObject)| {
            let differs = source.view_text(&new.details) != target.view_text(&old.details);
            differs.then_some(Change::ViewDefinition)
        };
        let mut reasons: Vec<Option<Change>> = kept.iter().map(changed).collect();
        loop {
            let rebuilt = kept.iter().zip(&reasons).filter(|(_, r)| r.is_some());
            let mut going: Vec<String> = rebuilt
                .map(|((_, old), _)| old.table.table.clone())
                .collect();
            going.extend(reshaped.iter().cloned());
            going.extend(gone_views.iter().map(|v| v.table.table.clone()));
            let reads = |(_, old): &(&SnapshotObject, &SnapshotObject)| {
                let ddl = &old.details.ddl;
                going
                    .iter()
                    .find(|n| mentions(target.engine, ddl, n))
                    .cloned()
            };
            let found = kept.iter().enumerate().find_map(|(i, pair)| {
                let read = reasons[i].is_none().then(|| reads(pair)).flatten()?;
                Some((i, read))
            });
            let Some((i, reads)) = found else {
                return reasons;
            };
            reasons[i] = Some(Change::ViewRebuilt { reads });
        }
    }

    fn rank(&self, entries: &mut [DiffEntry], dropping: &[String]) {
        let stride = entries.len() + 1;
        for (i, entry) in entries.iter_mut().enumerate() {
            let name = self.key(&entry.object.table);
            let dropped_at = dropping.iter().position(|d| *d == name);
            let slot = dropped_at.filter(|_| entry.view).unwrap_or(i);
            for statement in &mut entry.statements {
                let at = if statement.phase == Phase::DropViews {
                    slot
                } else {
                    i
                };
                statement.rank = statement.phase as usize * stride + at;
            }
            entry.statements.sort_by_key(|s| s.rank);
        }
    }
}

fn by_keys(engine: Engine, objects: &mut [&SnapshotObject]) {
    order_by(engine, objects, |o| &o.table, |_, o| references(&o.details));
}

fn by_reads(engine: Engine, objects: &mut [&SnapshotObject]) {
    let names: Vec<TableRef> = objects.iter().map(|o| o.table.clone()).collect();
    order_by(
        engine,
        objects,
        |o| &o.table,
        |i, o| view_reads(engine, &names, i, &o.details.ddl),
    );
}

struct Alter<'a> {
    ctx: &'a Ctx<'a>,
    new: &'a SnapshotObject,
    old: &'a SnapshotObject,
    name: String,
    plan: Plan,
    /// Target columns whose type changes.
    touched: Vec<String>,
    /// A primary or unique key of the target is dropped.
    unkeyed: bool,
    /// A column is dropped or changes type.
    reshaped: bool,
}

impl<'a> Alter<'a> {
    fn run(ctx: &'a Ctx<'a>, new: &'a SnapshotObject, old: &'a SnapshotObject) -> Self {
        let mut alter = Alter {
            ctx,
            new,
            old,
            name: ddl_name(ctx.engine, &old.table),
            plan: Plan::default(),
            touched: Vec::new(),
            unkeyed: false,
            reshaped: false,
        };
        alter.columns();
        alter.constraints();
        alter.indexes();
        alter
    }

    fn finish(self) -> Option<DiffEntry> {
        if self.plan.changes.is_empty() {
            return None;
        }
        Some(self.ctx.entry(DiffKind::Alter, self.old, self.plan))
    }

    fn kept_constraints(&self) -> Vec<(&'a ConstraintDetail, &'a ConstraintDetail)> {
        let (ctx, new, old) = (self.ctx, self.new, self.old);
        let pair = |theirs: &'a ConstraintDetail| {
            let key = ctx.constraint_key(ctx.target, theirs);
            let mut ours = new.details.constraints.iter();
            let found = ours.find(|c| ctx.constraint_key(ctx.source, c) == key)?;
            Some((theirs, found))
        };
        old.details.constraints.iter().filter_map(pair).collect()
    }

    fn kept_indexes(&self) -> Vec<(&'a IndexDetail, &'a IndexDetail)> {
        let (ctx, new, old) = (self.ctx, self.new, self.old);
        let ours = compared_indexes(ctx.source.engine, &new.details);
        let pair = |theirs: &'a IndexDetail| {
            let found = *ours.iter().find(|i| ctx.same(&i.name, &theirs.name))?;
            let same = ctx.index_key(ctx.target, theirs) == ctx.index_key(ctx.source, found);
            same.then_some((theirs, found))
        };
        let theirs = compared_indexes(ctx.target.engine, &old.details);
        theirs.into_iter().filter_map(pair).collect()
    }

    fn rebuilt(&self, name: &str) -> ((String, String), Change) {
        let table = &self.old.table.table;
        let key = (self.ctx.key(table), self.ctx.key(name));
        let change = Change::Rebuilt {
            table: table.clone(),
            name: name.to_owned(),
        };
        (key, change)
    }

    fn force_constraint(&self, old: &ConstraintDetail, new: &ConstraintDetail) -> Forced {
        let (drop_phase, add_phase) = key_phases(old.kind);
        let (key, change) = self.rebuilt(old.name.as_deref().unwrap_or_default());
        Forced {
            key,
            change,
            drop: (drop_phase, self.ctx.drop_constraint(&self.name, old)),
            add: (add_phase, self.ctx.add_constraint(&self.name, new)),
        }
    }

    fn force_index(&self, old: &IndexDetail, new: &IndexDetail) -> Forced {
        let (key, change) = self.rebuilt(&old.name);
        Forced {
            key,
            change,
            drop: (Phase::DropKeys, self.ctx.drop_index(&self.name, old)),
            add: (Phase::Adds, self.ctx.create_index(&self.name, new)),
        }
    }

    fn columns(&mut self) {
        let (ctx, new, old) = (self.ctx, self.new, self.old);
        for column in &old.details.columns {
            let mut ours = new.details.columns.iter();
            if ours.any(|c| ctx.same(&c.name, &column.name)) {
                continue;
            }
            let sql = self.drop_column(column);
            self.reshaped |= sql.is_ok();
            if sql.is_ok() {
                let column = column.name.clone();
                self.plan.note(Note::DropsColumnData { column });
            }
            let removed = Change::ColumnRemoved {
                column: column.name.clone(),
            };
            self.plan.record(vec![removed], Phase::Columns, sql);
        }
        for column in &new.details.columns {
            let mut theirs = old.details.columns.iter();
            let Some(prev) = theirs.find(|c| ctx.same(&c.name, &column.name)) else {
                for note in ctx.missing_types(slice::from_ref(column).iter()) {
                    self.plan.note(note);
                }
                let sql = self.add_column(column);
                if sql.is_ok() && unfilled(column) {
                    let name = column.name.clone();
                    self.plan
                        .note(Note::AddNotNullWithoutDefault { column: name });
                }
                let added = Change::ColumnAdded {
                    column: column.name.clone(),
                    type_name: column.type_name.clone(),
                };
                self.plan.record(vec![added], Phase::Columns, sql);
                continue;
            };
            let change = self.column_change(column, prev);
            if change.changes.is_empty() {
                continue;
            }
            let sql = self.alter_column(column, prev, &change);
            if sql.is_ok() {
                let lifted = ctx.engine == Engine::Mssql && change.null;
                if change.ty || lifted {
                    self.touched.push(prev.name.clone());
                }
                self.reshaped |= change.ty;
                if change.null && !column.nullable {
                    let name = column.name.clone();
                    self.plan.note(Note::NotNullOnExistingRows { column: name });
                }
            }
            self.plan.record(change.changes, Phase::Columns, sql);
        }
    }

    fn column_change(&self, new: &ColumnDetail, old: &ColumnDetail) -> ColumnChange {
        let (source, target) = (self.ctx.source, self.ctx.target);
        let column = || new.name.clone();
        let mut change = ColumnChange::default();
        if target.type_of(old) != source.type_of(new) {
            change.ty = true;
            change.changes.push(Change::ColumnType {
                column: column(),
                from: old.type_name.clone(),
                to: new.type_name.clone(),
            });
        }
        if new.nullable != old.nullable {
            change.null = true;
            change.changes.push(Change::ColumnNullable {
                column: column(),
                nullable: new.nullable,
            });
        }
        if target.default_of(old) != source.default_of(new) {
            change.default = true;
            change.changes.push(Change::ColumnDefault {
                column: column(),
                from: old.default.clone(),
                to: new.default.clone(),
            });
        }
        if target.extra_of(old) != source.extra_of(new) {
            change.extra = true;
            change.changes.push(Change::ColumnGenerated {
                column: column(),
                from: old.extra.clone(),
                to: new.extra.clone(),
            });
        }
        let collation =
            |c: &ColumnDetail| c.collation.as_ref().map(|c| c.replace("utf8mb3", "utf8"));
        if self.ctx.collations() && collation(old) != collation(new) {
            change.changes.push(Change::ColumnCollation {
                column: column(),
                from: old.collation.clone(),
                to: new.collation.clone(),
            });
        }
        change
    }

    fn definition(&self, column: &ColumnDetail) -> String {
        let ctx = self.ctx;
        let definition = column_definition(ctx.source.engine, ctx.engine, ctx.collations(), column);
        ctx.moved(&definition)
    }

    fn sequences_for(&self, column: &ColumnDetail) -> Vec<String> {
        let created = sequences(self.ctx.engine, slice::from_ref(column));
        created.iter().map(|s| self.ctx.moved(s)).collect()
    }

    fn add_column(&self, column: &ColumnDetail) -> Result<Vec<String>, Note> {
        let ctx = self.ctx;
        let generated = computed(ctx.source.engine, column);
        let add = match ctx.engine {
            Engine::Sqlite if generated || unfilled(column) || column.primary_key => {
                return Err(Note::SqliteRebuild)
            }
            Engine::Mysql | Engine::Mariadb if generated => return Err(Note::GeneratedColumn),
            Engine::Mssql => "ADD",
            _ => "ADD COLUMN",
        };
        let mut list = self.sequences_for(column);
        let clause = format!("{add} {}", self.definition(column));
        list.push(altered(&self.name, &clause));
        Ok(list)
    }

    fn drop_column(&self, column: &ColumnDetail) -> Result<Vec<String>, Note> {
        let engine = self.ctx.engine;
        let mut list = Vec::new();
        match engine {
            Engine::Sqlite if !self.drops_in_place(column) => return Err(Note::SqliteRebuild),
            Engine::Mssql if column.default.is_some() => {
                list.push(self.mssql_drop_default(&column.name))
            }
            _ => {}
        }
        let name = quote_ident(engine, &column.name);
        list.push(altered(&self.name, &format!("DROP COLUMN {name}")));
        Ok(list)
    }

    // SQLite refuses to drop a column a key or index still uses, but not one another table's key
    // references: those go through the rebuild, whose key check rolls back.
    fn drops_in_place(&self, column: &ColumnDetail) -> bool {
        let ctx = self.ctx;
        let details = &self.new.details;
        let named = |names: &[String]| names.iter().any(|n| ctx.same(n, &column.name));
        let keyed = details
            .constraints
            .iter()
            .any(|c| c.kind != ConstraintKind::Check && named(&c.columns));
        let indexed = details.indexes.iter().any(|i| {
            let written = i.definition.as_deref();
            named(&i.columns) || written.is_some_and(|d| mentions(ctx.engine, d, &column.name))
        });
        let ours = |table: &str| {
            [&self.new.table, &self.old.table]
                .iter()
                .any(|t| ctx.same(&t.table, table))
        };
        let keys = ctx
            .source
            .objects
            .iter()
            .flat_map(|o| &o.details.constraints);
        let referenced = keys
            .filter_map(|c| c.references.as_ref())
            .any(|r| ours(&r.table) && named(&r.columns));
        ctx.designer && !column.primary_key && !keyed && !indexed && !referenced
    }

    fn alter_column(
        &self,
        new: &ColumnDetail,
        old: &ColumnDetail,
        change: &ColumnChange,
    ) -> Result<Vec<String>, Note> {
        let ctx = self.ctx;
        let generated = computed(ctx.source.engine, new) || computed(ctx.target.engine, old);
        match ctx.engine {
            Engine::Sqlite => Err(Note::SqliteRebuild),
            _ if generated => Err(Note::GeneratedColumn),
            Engine::Mysql | Engine::Mariadb => {
                let modify = format!("MODIFY COLUMN {}", self.definition(new));
                Ok(vec![altered(&self.name, &modify)])
            }
            Engine::Postgres => self.postgres_column(new, old, change),
            Engine::Mssql => self.mssql_column(new, old, change),
        }
    }

    fn postgres_column(
        &self,
        new: &ColumnDetail,
        old: &ColumnDetail,
        change: &ColumnChange,
    ) -> Result<Vec<String>, Note> {
        let ctx = self.ctx;
        let column = quote_ident(ctx.engine, &new.name);
        let at = |clause: &str| altered(&self.name, &format!("ALTER COLUMN {column} {clause}"));
        let mut list = Vec::new();
        if change.ty {
            let ty = ctx.moved(&new.type_name);
            list.push(at(&format!("TYPE {ty} USING {column}::{ty}")));
        }
        if change.null {
            list.push(at(if new.nullable {
                "DROP NOT NULL"
            } else {
                "SET NOT NULL"
            }));
        }
        if change.default {
            match &new.default {
                Some(default) => {
                    list.extend(self.sequences_for(new));
                    list.push(at(&format!("SET DEFAULT {}", ctx.moved(default))));
                }
                None => list.push(at("DROP DEFAULT")),
            }
        }
        if change.extra {
            let identity = |extra: Option<&str>| {
                let kind = extra.and_then(|e| e.strip_suffix(" AS IDENTITY"));
                kind.map(str::to_owned)
            };
            let kinds = (
                identity(new.extra.as_deref()),
                identity(old.extra.as_deref()),
            );
            let clause = match kinds {
                (Some(kind), None) => format!("ADD {kind} AS IDENTITY"),
                (None, Some(_)) => "DROP IDENTITY IF EXISTS".to_owned(),
                (Some(kind), Some(_)) => format!("SET {kind}"),
                (None, None) => return Err(Note::GeneratedColumn),
            };
            list.push(at(&clause));
        }
        Ok(list)
    }

    // SQL Server refuses a type change on a column bound to a default, so it is dropped around it.
    fn mssql_column(
        &self,
        new: &ColumnDetail,
        old: &ColumnDetail,
        change: &ColumnChange,
    ) -> Result<Vec<String>, Note> {
        if change.extra {
            return Err(Note::GeneratedColumn);
        }
        let ctx = self.ctx;
        let column = quote_ident(ctx.engine, &new.name);
        let rebind = change.ty || change.default;
        let mut list = Vec::new();
        if rebind && old.default.is_some() {
            list.push(self.mssql_drop_default(&old.name));
        }
        if change.ty || change.null {
            let ty = ctx.moved(&new.type_name);
            let null = if new.nullable { "NULL" } else { "NOT NULL" };
            let clause = format!("ALTER COLUMN {column} {ty} {null}");
            list.push(altered(&self.name, &clause));
        }
        if let Some(default) = new.default.as_ref().filter(|_| rebind) {
            let clause = format!("ADD DEFAULT {} FOR {column}", ctx.moved(default));
            list.push(altered(&self.name, &clause));
        }
        Ok(list)
    }

    // SQL Server names default constraints itself, so the name is looked up when the script runs.
    fn mssql_drop_default(&self, column: &str) -> String {
        let engine = Engine::Mssql;
        let drop = string_literal(engine, &altered(&self.name, "DROP CONSTRAINT "));
        let table = string_literal(engine, &self.name);
        let column = string_literal(engine, column);
        format!(
            "DECLARE @drop nvarchar(max) = (SELECT {drop} + QUOTENAME(d.name) \
             FROM sys.default_constraints d WHERE d.parent_object_id = OBJECT_ID({table}) \
             AND d.parent_column_id = COLUMNPROPERTY(d.parent_object_id, {column}, 'ColumnId'));\n\
             IF @drop IS NOT NULL EXEC (@drop)"
        )
    }

    fn constraints(&mut self) {
        let (ctx, new, old) = (self.ctx, self.new, self.old);
        let keys = |snapshot: &SchemaSnapshot, details: &TableDetails| -> Vec<String> {
            let found = details.constraints.iter();
            found.map(|c| ctx.constraint_key(snapshot, c)).collect()
        };
        let ours = keys(ctx.source, &new.details);
        let theirs = keys(ctx.target, &old.details);
        for (constraint, key) in old.details.constraints.iter().zip(&theirs) {
            if ours.contains(key) {
                continue;
            }
            let mut sql = ctx.drop_constraint(&self.name, constraint);
            let remaining = old.details.constraints.iter().zip(&theirs);
            let mut remaining =
                remaining.filter(|(c, k)| ours.contains(k) && c.name != constraint.name);
            let shared = remaining.any(|(c, _)| {
                c.kind == ConstraintKind::ForeignKey && c.columns == constraint.columns
            });
            if let (Ok(list), false) = (sql.as_mut(), shared) {
                list.extend(self.leftover_indexes(constraint));
            }
            let key_dropped = matches!(
                constraint.kind,
                ConstraintKind::PrimaryKey | ConstraintKind::Unique
            );
            self.unkeyed |= key_dropped && sql.is_ok();
            let removed = Change::ConstraintRemoved(constraint_change(constraint));
            self.plan
                .record(vec![removed], key_phases(constraint.kind).0, sql);
        }
        for (constraint, key) in new.details.constraints.iter().zip(&ours) {
            if theirs.contains(key) {
                continue;
            }
            let sql = ctx.add_constraint(&self.name, constraint);
            let added = Change::ConstraintAdded(constraint_change(constraint));
            self.plan
                .record(vec![added], key_phases(constraint.kind).1, sql);
        }
    }

    // MySQL may keep the index that backed a dropped foreign key, so it goes only if still there.
    fn leftover_indexes(&self, constraint: &ConstraintDetail) -> Vec<String> {
        let (ctx, new, old) = (self.ctx, self.new, self.old);
        if constraint.kind != ConstraintKind::ForeignKey || !is_mysql(ctx.engine) {
            return Vec::new();
        }
        let backing = old.details.indexes.iter().filter(|i| {
            let kept = new
                .details
                .indexes
                .iter()
                .any(|n| ctx.same(&n.name, &i.name));
            !i.primary && !i.unique && i.columns == constraint.columns && !kept
        });
        let table = &old.table.table;
        backing
            .flat_map(|i| drop_index_if_present(ctx.engine, &self.name, table, &i.name))
            .collect()
    }

    fn indexes(&mut self) {
        let (ctx, new, old) = (self.ctx, self.new, self.old);
        let ours = compared_indexes(ctx.source.engine, &new.details);
        let theirs = compared_indexes(ctx.target.engine, &old.details);
        for index in &theirs {
            if ours.iter().any(|i| ctx.same(&i.name, &index.name)) {
                continue;
            }
            let sql = ctx.drop_index(&self.name, index);
            let removed = Change::IndexRemoved {
                name: index.name.clone(),
            };
            self.plan.record(vec![removed], Phase::DropKeys, sql);
        }
        for index in &ours {
            let name = index.name.clone();
            let Some(prev) = theirs.iter().find(|i| ctx.same(&i.name, &index.name)) else {
                let sql = ctx.create_index(&self.name, index);
                self.plan
                    .record(vec![Change::IndexAdded { name }], Phase::Adds, sql);
                continue;
            };
            if ctx.index_key(ctx.source, index) == ctx.index_key(ctx.target, prev) {
                continue;
            }
            let sql = ctx.drop_index(&self.name, prev);
            let changed = Change::IndexChanged { name };
            self.plan.record(vec![changed], Phase::DropKeys, sql);
            let sql = ctx.create_index(&self.name, index);
            self.plan.record(Vec::new(), Phase::Adds, sql);
        }
    }
}

/// What makes `target` match `source`; SQL only when both are on the same engine.
pub fn compare(source: &SchemaSnapshot, target: &SchemaSnapshot) -> SchemaDiff {
    compared(source, target, false)
}

pub(crate) fn compared(
    source: &SchemaSnapshot,
    target: &SchemaSnapshot,
    designer: bool,
) -> SchemaDiff {
    let reason = no_sql_reason(source.engine, target.engine);
    let ctx = Ctx {
        source,
        target,
        engine: target.engine,
        fold: folds(source.engine, target.engine),
        sql: reason.is_none(),
        designer,
    };
    SchemaDiff {
        source_engine: source.engine,
        target_engine: target.engine,
        entries: ctx.entries(),
        sql_available: reason.is_none(),
        reason,
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::describe::ObjectKind;
    use crate::import::tests::{restored, seeded};
    use crate::DbErrorKind;
    use Engine::*;

    pub(crate) fn column(
        name: &str,
        ty: &str,
        nullable: bool,
        default: Option<&str>,
    ) -> ColumnDetail {
        ColumnDetail {
            name: name.into(),
            type_name: ty.into(),
            nullable,
            default: default.map(Into::into),
            primary_key: false,
            extra: None,
            comment: None,
            collation: None,
            default_expression: None,
        }
    }

    pub(crate) fn extra(column: ColumnDetail, extra: &str) -> ColumnDetail {
        ColumnDetail {
            extra: Some(extra.into()),
            ..column
        }
    }

    pub(crate) fn keyed(
        kind: ConstraintKind,
        name: Option<&str>,
        columns: &[&str],
        definition: &str,
    ) -> ConstraintDetail {
        ConstraintDetail {
            name: name.map(Into::into),
            kind,
            columns: columns.iter().map(|c| (*c).to_owned()).collect(),
            definition: definition.into(),
            references: None,
        }
    }

    pub(crate) fn foreign(
        name: Option<&str>,
        columns: &[&str],
        definition: &str,
        to: (&str, &str),
    ) -> ConstraintDetail {
        ConstraintDetail {
            references: Some(ConstraintTarget {
                schema: to.0.into(),
                table: to.1.into(),
                ..ConstraintTarget::default()
            }),
            ..keyed(ConstraintKind::ForeignKey, name, columns, definition)
        }
    }

    pub(crate) fn index(name: &str, columns: &[&str], definition: Option<&str>) -> IndexDetail {
        IndexDetail {
            name: name.into(),
            columns: columns.iter().map(|c| (*c).to_owned()).collect(),
            unique: false,
            primary: false,
            method: None,
            definition: definition.map(Into::into),
            included: Vec::new(),
            filter: None,
        }
    }

    pub(crate) fn table(columns: Vec<ColumnDetail>) -> TableDetails {
        TableDetails {
            columns,
            ..TableDetails::default()
        }
    }

    fn view(ddl: &str) -> TableDetails {
        TableDetails {
            ddl: ddl.into(),
            kind: ObjectKind::View,
            ..TableDetails::default()
        }
    }

    fn object(schema: &str, name: &str, details: TableDetails) -> SnapshotObject {
        SnapshotObject {
            table: TableRef {
                schema: schema.into(),
                table: name.into(),
                qualify: true,
            },
            view: details.kind == ObjectKind::View,
            details,
        }
    }

    fn snap(engine: Engine, schema: &str, objects: Vec<(&str, TableDetails)>) -> SchemaSnapshot {
        let objects = objects.into_iter();
        SchemaSnapshot {
            engine,
            schema: schema.into(),
            objects: objects.map(|(n, d)| object(schema, n, d)).collect(),
            types: Vec::new(),
        }
    }

    fn only(diff: &SchemaDiff) -> &DiffEntry {
        assert_eq!(diff.entries.len(), 1, "{diff:#?}");
        &diff.entries[0]
    }

    fn sql(entry: &DiffEntry) -> Vec<&str> {
        entry.statements.iter().map(|s| s.sql.as_str()).collect()
    }

    fn column_type(column: &str, from: &str, to: &str) -> Change {
        Change::ColumnType {
            column: column.into(),
            from: from.into(),
            to: to.into(),
        }
    }

    fn keyed_change(
        constraint: ConstraintKind,
        columns: &[&str],
        references: Option<&str>,
        definition: Option<&str>,
    ) -> ConstraintChange {
        ConstraintChange {
            constraint,
            columns: columns.iter().map(|c| (*c).to_owned()).collect(),
            references: references.map(Into::into),
            definition: definition.map(Into::into),
        }
    }

    fn position(script: &str, needle: &str) -> usize {
        script
            .find(needle)
            .unwrap_or_else(|| panic!("{needle} is missing from:\n{script}"))
    }

    fn kinds(diff: &SchemaDiff) -> Vec<(DiffKind, &str)> {
        let entries = diff.entries.iter();
        entries.map(|e| (e.kind, e.object.table.as_str())).collect()
    }

    #[test]
    fn a_failed_key_lookup_falls_back_to_wrapping_unless_cancelled() {
        let (go, stop) = (AtomicBool::new(false), AtomicBool::new(true));
        let denied = || Err::<bool, _>(DbError::new(DbErrorKind::Other, "permission denied"));
        assert!(tolerated(Ok(true), &go).unwrap());
        assert!(!tolerated(denied(), &go).unwrap());
        assert_eq!(
            tolerated(denied(), &stop).unwrap_err().kind,
            DbErrorKind::Cancelled
        );
        let cancelled = Err::<bool, _>(DbError::cancelled());
        assert_eq!(
            tolerated(cancelled, &go).unwrap_err().kind,
            DbErrorKind::Cancelled
        );
    }

    #[test]
    fn type_spellings_compare_equal_per_engine() {
        let same = [
            (Postgres, "int4", "integer"),
            (Postgres, "varchar(50)", "character varying(50)"),
            (Postgres, "character varying( 50 )", "VARCHAR(50)"),
            (Postgres, "timestamptz", "timestamp with time zone"),
            (Postgres, "timestamp(3)", "timestamp(3) without time zone"),
            (Postgres, "float8", "double precision"),
            (Postgres, "float", "double precision"),
            (Postgres, "float(10)", "real"),
            (Postgres, "bool", "boolean"),
            (Postgres, "int4[]", "integer []"),
            (Postgres, "decimal(10,2)", "numeric(10, 2)"),
            (Mysql, "int(11)", "int"),
            (Mariadb, "INT(10) UNSIGNED", "int unsigned"),
            (Mysql, "integer", "int"),
            (Mysql, "tinyint(1)", "bool"),
            (Mysql, "decimal", "decimal(10,0)"),
            (Mysql, "numeric(8)", "decimal(8,0)"),
            (Mysql, "varchar(50)", "character varying(50)"),
            (Mysql, "bigint(20) signed", "bigint"),
            (Mssql, "integer", "int"),
            (Mssql, "numeric(10,2)", "decimal(10, 2)"),
            (Mssql, "datetime2", "datetime2(7)"),
            (Mssql, "rowversion", "timestamp"),
            (Mssql, "NVARCHAR(MAX)", "nvarchar(max)"),
            (Mssql, "decimal", "decimal(18,0)"),
            (Mssql, "float", "float(53)"),
            (Mssql, "double precision", "float"),
            (Sqlite, "INTEGER", "integer"),
            (Sqlite, "VARCHAR( 50 )", "varchar(50)"),
        ];
        for (engine, a, b) in same {
            let pair = (normalise_type(engine, a), normalise_type(engine, b));
            assert_eq!(pair.0, pair.1, "{engine:?}: {a} / {b}");
        }
        let different = [
            (Postgres, "varchar(20)", "varchar(50)"),
            (Postgres, "timestamp", "timestamptz"),
            (Postgres, "int4", "int8"),
            (Postgres, "integer[]", "integer"),
            (Mysql, "int", "int unsigned"),
            (Mysql, "enum('a','b')", "enum('A','b')"),
            (Mysql, "int", "bigint"),
            (Mssql, "varchar(10)", "nvarchar(10)"),
            (Mssql, "datetime2(3)", "datetime2"),
            (Sqlite, "int", "integer"),
        ];
        for (engine, a, b) in different {
            let pair = (normalise_type(engine, a), normalise_type(engine, b));
            assert_ne!(pair.0, pair.1, "{engine:?}: {a} / {b}");
        }
        assert_eq!(
            normalise_type(Postgres, "timestamp(3)"),
            "timestamp(3) without time zone"
        );
        assert_eq!(normalise_type(Postgres, "int4[]"), "integer[]");
        assert_eq!(
            normalise_type(Mysql, "INT(10) UNSIGNED ZEROFILL"),
            "int unsigned zerofill"
        );
        assert_eq!(normalise_type(Mssql, "numeric"), "decimal(18,0)");
    }

    #[test]
    fn mysql_defaults_come_back_as_sql() {
        let with = |engine: Engine, default: &str, generated: Option<&str>| {
            let plain = column("c", "int", true, Some(default));
            let c = match generated {
                Some(e) => extra(plain, e),
                None => plain,
            };
            default_sql(engine, &c)
        };
        assert_eq!(with(Mysql, "it's", None).as_deref(), Some("'it''s'"));
        let now = with(Mysql, "CURRENT_TIMESTAMP", Some("DEFAULT_GENERATED"));
        assert_eq!(now.as_deref(), Some("CURRENT_TIMESTAMP"));
        let id = with(Mysql, "uuid()", Some("DEFAULT_GENERATED"));
        assert_eq!(id.as_deref(), Some("(uuid())"));
        assert_eq!(with(Mysql, "b'1'", None).as_deref(), Some("b'1'"));
        assert_eq!(with(Mariadb, "NULL", None), None);
        assert_eq!(with(Mariadb, "'x'", None).as_deref(), Some("'x'"));
    }

    #[test]
    fn mysql_raw_defaults_turn_back_into_the_same_sql() {
        let cases = [
            ("'it''s'", "it's", false),
            ("'a\\\\b'", "a\\b", false),
            ("(uuid())", "uuid()", true),
            ("CURRENT_TIMESTAMP", "CURRENT_TIMESTAMP", true),
            ("current_timestamp(3)", "current_timestamp(3)", true),
            ("b'1'", "b'1'", false),
            ("0x1F", "0x1F", false),
        ];
        for (sql, raw, generated) in cases {
            assert_eq!(mysql_raw_default(sql), (raw.to_owned(), generated), "{sql}");
            let extra = if generated { "DEFAULT_GENERATED" } else { "" };
            assert_eq!(mysql_default(raw, extra), sql);
        }
        for literal in ["42", "-1.5", "NULL", "x'1F'"] {
            assert_eq!(mysql_raw_default(literal), (literal.to_owned(), false));
        }
        for expression in ["NOW()", "TRUE", "uuid()"] {
            assert_eq!(mysql_raw_default(expression), (expression.to_owned(), true));
        }
    }

    #[test]
    fn changes_and_notes_serialise_tagged_for_the_ui() {
        let added = Change::ColumnAdded {
            column: "c".into(),
            type_name: "int".into(),
        };
        assert_eq!(
            serde_json::to_value(&added).unwrap(),
            serde_json::json!({"kind": "columnAdded", "column": "c", "typeName": "int"})
        );
        let key = Change::ConstraintAdded(keyed_change(
            ConstraintKind::ForeignKey,
            &["a"],
            Some("p"),
            None,
        ));
        assert_eq!(
            serde_json::to_value(&key).unwrap(),
            serde_json::json!({
                "kind": "constraintAdded",
                "constraint": "foreign_key",
                "columns": ["a"],
                "references": "p",
                "definition": null
            })
        );
        let note = Note::NotNullOnExistingRows { column: "c".into() };
        assert_eq!(
            serde_json::to_value(&note).unwrap(),
            serde_json::json!({"kind": "notNullOnExistingRows", "column": "c"})
        );
        let dropped = Note::DropsColumnData { column: "c".into() };
        assert_eq!(
            serde_json::to_value(&dropped).unwrap(),
            serde_json::json!({"kind": "dropsColumnData", "column": "c"})
        );
        let lacking = Note::TypeMissing {
            name: "mood".into(),
        };
        assert_eq!(
            serde_json::to_value(&lacking).unwrap(),
            serde_json::json!({"kind": "typeMissing", "name": "mood"})
        );
        let collation = Change::ColumnCollation {
            column: "c".into(),
            from: None,
            to: Some(BIN.into()),
        };
        assert_eq!(
            serde_json::to_value(&collation).unwrap(),
            serde_json::json!({"kind": "columnCollation", "column": "c", "from": null, "to": BIN})
        );
        let reason = NoSqlReason::DifferentEngines {
            source: Postgres,
            target: Mssql,
        };
        assert_eq!(
            serde_json::to_value(&reason).unwrap(),
            serde_json::json!({"kind": "differentEngines", "source": "postgres", "target": "mssql"})
        );
    }

    #[test]
    fn postgres_columns_are_added_dropped_and_altered() {
        let source = snap(
            Postgres,
            "app",
            vec![(
                "users",
                table(vec![
                    column("id", "integer", false, None),
                    column("name", "character varying(50)", false, None),
                    column("note", "text", true, Some("'a'::text")),
                    column("score", "integer", true, Some("0")),
                    column("qty", "integer", true, None),
                    column("mood", "app.mood", true, None),
                    column("code", "text", false, None),
                ]),
            )],
        );
        let target = snap(
            Postgres,
            "stage",
            vec![(
                "users",
                table(vec![
                    column("id", "integer", false, None),
                    column("name", "character varying(20)", true, None),
                    column("note", "text", true, None),
                    column("qty", "int4", true, None),
                    column("mood", "stage.mood", true, None),
                    column("extra", "text", true, None),
                ]),
            )],
        );
        let diff = compare(&source, &target);
        assert!(diff.sql_available && diff.reason.is_none());
        let entry = only(&diff);
        assert_eq!(
            (entry.kind, entry.object.schema.as_str(), entry.view),
            (DiffKind::Alter, "stage", false)
        );
        assert_eq!(
            entry.changes,
            [
                Change::ColumnRemoved {
                    column: "extra".into()
                },
                column_type("name", "character varying(20)", "character varying(50)"),
                Change::ColumnNullable {
                    column: "name".into(),
                    nullable: false
                },
                Change::ColumnDefault {
                    column: "note".into(),
                    from: None,
                    to: Some("'a'::text".into())
                },
                Change::ColumnAdded {
                    column: "score".into(),
                    type_name: "integer".into()
                },
                Change::ColumnAdded {
                    column: "code".into(),
                    type_name: "text".into()
                },
            ]
        );
        assert_eq!(
            sql(entry),
            [
                "ALTER TABLE \"stage\".\"users\" DROP COLUMN \"extra\"",
                "ALTER TABLE \"stage\".\"users\" ALTER COLUMN \"name\" TYPE character varying(50) \
                 USING \"name\"::character varying(50)",
                "ALTER TABLE \"stage\".\"users\" ALTER COLUMN \"name\" SET NOT NULL",
                "ALTER TABLE \"stage\".\"users\" ALTER COLUMN \"note\" SET DEFAULT 'a'::text",
                "ALTER TABLE \"stage\".\"users\" ADD COLUMN \"score\" integer DEFAULT 0",
                "ALTER TABLE \"stage\".\"users\" ADD COLUMN \"code\" text NOT NULL",
            ]
        );
        assert!(entry.statements.iter().all(|s| s.phase == Phase::Columns));
        assert_eq!(
            entry.notes,
            [
                Note::DropsColumnData {
                    column: "extra".into()
                },
                Note::NotNullOnExistingRows {
                    column: "name".into()
                },
                Note::AddNotNullWithoutDefault {
                    column: "code".into()
                },
            ]
        );
    }

    #[test]
    fn tables_using_a_type_the_target_lacks_say_to_create_it_first() {
        let typed = |ty: &str| {
            table(vec![
                column("id", "integer", false, None),
                column("m", ty, true, None),
            ])
        };
        let mut source = snap(
            Postgres,
            "app",
            vec![("fresh", typed("app.mood[]")), ("kept", typed("integer"))],
        );
        source.objects[1]
            .details
            .columns
            .push(column("tone", "\"Tone\"", true, None));
        source.types = vec!["mood".into(), "Tone".into(), "spare".into()];
        let mut target = snap(Postgres, "stage", vec![("kept", typed("integer"))]);
        let diff = compare(&source, &target);
        let notes: Vec<(&str, &[Note])> = diff
            .entries
            .iter()
            .map(|e| (e.object.table.as_str(), e.notes.as_slice()))
            .collect();
        let missing = |name: &str| [Note::TypeMissing { name: name.into() }];
        let (fresh, kept) = (missing("mood"), missing("Tone"));
        assert_eq!(notes, [("fresh", &fresh[..]), ("kept", &kept[..])]);
        target.types = vec!["mood".into(), "Tone".into()];
        let diff = compare(&source, &target);
        assert!(diff.entries.iter().all(|e| e.notes.is_empty()), "{diff:#?}");
    }

    #[test]
    fn keys_indexes_and_new_tables_move_to_the_target_schema() {
        let customers = TableDetails {
            ddl_before_data: Some(
                "CREATE TABLE \"app\".\"customers\" (\n  \"id\" integer NOT NULL\n);\n\n\
                 CREATE INDEX customers_id ON app.customers USING btree (id);\n"
                    .into(),
            ),
            after_data: vec![
                "ALTER TABLE \"app\".\"customers\" ADD CONSTRAINT \"customers_id_fkey\" \
                 FOREIGN KEY (id) REFERENCES app.accounts(id)"
                    .into(),
            ],
            ..table(vec![column("id", "integer", false, None)])
        };
        let columns = || {
            vec![
                column("id", "integer", false, None),
                column("customer_id", "integer", true, None),
                column("total", "integer", true, None),
            ]
        };
        let key = || {
            keyed(
                ConstraintKind::PrimaryKey,
                Some("orders_pkey"),
                &["id"],
                "PRIMARY KEY (id)",
            )
        };
        let check = |definition: &str| {
            keyed(
                ConstraintKind::Check,
                Some("orders_total_check"),
                &["total"],
                definition,
            )
        };
        let total = |schema: &str| {
            let definition =
                format!("CREATE INDEX orders_total ON {schema}.orders USING btree (total)");
            index("orders_total", &["total"], Some(definition.as_str()))
        };
        let new_orders = TableDetails {
            constraints: vec![
                key(),
                foreign(
                    Some("orders_customer_id_fkey"),
                    &["customer_id"],
                    "FOREIGN KEY (customer_id) REFERENCES app.customers(id)",
                    ("app", "customers"),
                ),
                check("CHECK (total > 0)"),
            ],
            indexes: vec![total("app")],
            ..table(columns())
        };
        let old_orders = TableDetails {
            constraints: vec![key(), check("CHECK (total >= 0)")],
            indexes: vec![
                total("stage"),
                index(
                    "orders_old",
                    &["customer_id"],
                    Some("CREATE INDEX orders_old ON stage.orders USING btree (customer_id)"),
                ),
            ],
            ..table(columns())
        };
        let source = snap(
            Postgres,
            "app",
            vec![("customers", customers), ("orders", new_orders)],
        );
        let target = snap(Postgres, "stage", vec![("orders", old_orders)]);
        let diff = compare(&source, &target);
        assert_eq!(
            kinds(&diff),
            [(DiffKind::Create, "customers"), (DiffKind::Alter, "orders")]
        );
        let created = &diff.entries[0];
        assert_eq!(
            sql(created),
            [
                "CREATE TABLE \"stage\".\"customers\" (\n  \"id\" integer NOT NULL\n)",
                "CREATE INDEX customers_id ON \"stage\".customers USING btree (id)",
                "ALTER TABLE \"stage\".\"customers\" ADD CONSTRAINT \"customers_id_fkey\" \
                 FOREIGN KEY (id) REFERENCES \"stage\".accounts(id)",
            ]
        );
        let phases: Vec<Phase> = created.statements.iter().map(|s| s.phase).collect();
        assert_eq!(
            phases,
            [Phase::CreateTables, Phase::CreateTables, Phase::ForeignKeys]
        );
        let orders = &diff.entries[1];
        let check_change = |definition: &str| {
            keyed_change(ConstraintKind::Check, &["total"], None, Some(definition))
        };
        assert_eq!(
            orders.changes,
            [
                Change::ConstraintRemoved(check_change("CHECK (total >= 0)")),
                Change::ConstraintAdded(keyed_change(
                    ConstraintKind::ForeignKey,
                    &["customer_id"],
                    Some("customers"),
                    None
                )),
                Change::ConstraintAdded(check_change("CHECK (total > 0)")),
                Change::IndexRemoved {
                    name: "orders_old".into()
                },
            ]
        );
        assert_eq!(
            sql(orders),
            [
                "ALTER TABLE \"stage\".\"orders\" DROP CONSTRAINT \"orders_total_check\"",
                "DROP INDEX IF EXISTS \"stage\".\"orders_old\"",
                "ALTER TABLE \"stage\".\"orders\" ADD CONSTRAINT \"orders_total_check\" CHECK (total > 0)",
                "ALTER TABLE \"stage\".\"orders\" ADD CONSTRAINT \"orders_customer_id_fkey\" \
                 FOREIGN KEY (customer_id) REFERENCES \"stage\".customers(id)",
            ]
        );
        let script = diff.script(&[0, 1]);
        let order = [
            "DROP CONSTRAINT \"orders_total_check\"",
            "CREATE TABLE \"stage\".\"customers\"",
            "CHECK (total > 0)",
            "\"customers_id_fkey\"",
            "\"orders_customer_id_fkey\"",
        ];
        let found: Vec<usize> = order.iter().map(|n| position(&script, n)).collect();
        assert!(found.is_sorted(), "{script}");
    }

    #[test]
    fn drops_go_views_first_then_referencing_tables_before_the_ones_they_reference() {
        let child = TableDetails {
            constraints: vec![foreign(
                Some("child_parent_fkey"),
                &["parent_id"],
                "FOREIGN KEY (parent_id) REFERENCES stage.parent(id)",
                ("stage", "parent"),
            )],
            ddl_before_data: Some(String::new()),
            ..table(vec![column("parent_id", "integer", true, None)])
        };
        let target = snap(
            Postgres,
            "stage",
            vec![
                ("child", child),
                ("parent", table(vec![column("id", "integer", false, None)])),
                (
                    "v",
                    view("CREATE OR REPLACE VIEW \"stage\".\"v\" AS SELECT 1"),
                ),
            ],
        );
        let diff = compare(&snap(Postgres, "app", Vec::new()), &target);
        assert_eq!(
            kinds(&diff),
            [
                (DiffKind::Drop, "child"),
                (DiffKind::Drop, "parent"),
                (DiffKind::Drop, "v")
            ]
        );
        assert!(diff.entries[2].view);
        assert_eq!(
            diff.script(&[0, 1, 2]),
            "DROP VIEW IF EXISTS \"stage\".\"v\";\n\n\
             ALTER TABLE IF EXISTS \"stage\".\"child\" DROP CONSTRAINT IF EXISTS \"child_parent_fkey\";\n\n\
             DROP TABLE IF EXISTS \"stage\".\"child\";\n\n\
             DROP TABLE IF EXISTS \"stage\".\"parent\";\n"
        );
        assert_eq!(
            diff.script(&[2, 1]),
            "DROP VIEW IF EXISTS \"stage\".\"v\";\n\nDROP TABLE IF EXISTS \"stage\".\"parent\";\n"
        );
    }

    #[test]
    fn statements_match_script() {
        let target = snap(
            Postgres,
            "stage",
            vec![("t", table(vec![column("id", "integer", false, None)]))],
        );
        let diff = compare(&snap(Postgres, "app", Vec::new()), &target);
        let all: Vec<usize> = (0..diff.entries.len()).collect();
        let statements = diff.statements(&all);
        assert!(!statements.is_empty());
        assert_eq!(script(Postgres, statements), diff.script(&all));
    }

    #[test]
    fn views_compare_by_text_and_are_dropped_first_and_created_last() {
        let t = || table(vec![column("id", "integer", false, None)]);
        let source = snap(
            Postgres,
            "app",
            vec![
                ("t", t()),
                (
                    "a_top",
                    view("CREATE OR REPLACE VIEW \"app\".\"a_top\" AS SELECT w.id FROM app.w;\n"),
                ),
                (
                    "u",
                    view("CREATE OR REPLACE VIEW \"app\".\"u\" AS SELECT w.id FROM app.w;\n"),
                ),
                (
                    "v",
                    view("CREATE OR REPLACE VIEW \"app\".\"v\" AS\n SELECT t.id\n   FROM app.t;\n"),
                ),
                (
                    "w",
                    view(
                        "CREATE OR REPLACE VIEW \"app\".\"w\" AS\n SELECT t.id, t.name\n   FROM app.t;\n",
                    ),
                ),
            ],
        );
        let target = snap(
            Postgres,
            "stage",
            vec![
                ("t", t()),
                (
                    "u",
                    view("CREATE OR REPLACE VIEW \"stage\".\"u\" AS SELECT w.id FROM stage.w;\n"),
                ),
                (
                    "v",
                    view("CREATE OR REPLACE VIEW \"stage\".\"v\" AS SELECT t.id FROM stage.t;\n"),
                ),
                (
                    "w",
                    view("CREATE OR REPLACE VIEW \"stage\".\"w\" AS SELECT t.id FROM stage.t;\n"),
                ),
            ],
        );
        let diff = compare(&source, &target);
        assert_eq!(
            kinds(&diff),
            [
                (DiffKind::Alter, "w"),
                (DiffKind::Create, "a_top"),
                (DiffKind::Alter, "u")
            ]
        );
        let changed = &diff.entries[0];
        assert!(changed.view);
        assert_eq!(changed.changes, [Change::ViewDefinition]);
        assert_eq!(
            sql(changed),
            [
                "DROP VIEW IF EXISTS \"stage\".\"w\"",
                "CREATE OR REPLACE VIEW \"stage\".\"w\" AS\n SELECT t.id, t.name\n   FROM \"stage\".t",
            ]
        );
        assert_eq!(
            diff.entries[2].changes,
            [Change::ViewRebuilt { reads: "w".into() }]
        );
        let script = diff.script(&[0, 1, 2]);
        let order = [
            "DROP VIEW IF EXISTS \"stage\".\"u\"",
            "DROP VIEW IF EXISTS \"stage\".\"w\"",
            "VIEW \"stage\".\"w\" AS",
            "VIEW \"stage\".\"a_top\" AS",
            "VIEW \"stage\".\"u\" AS",
        ];
        let found: Vec<usize> = order.iter().map(|n| position(&script, n)).collect();
        assert!(found.is_sorted(), "{script}");
    }

    #[test]
    fn views_reading_a_reshaped_table_are_dropped_around_it() {
        let reader = |schema: &str| {
            view(&format!(
                "CREATE OR REPLACE VIEW \"{schema}\".\"v\" AS SELECT t.id FROM {schema}.t;\n"
            ))
        };
        let source = snap(
            Postgres,
            "app",
            vec![
                ("t", table(vec![column("id", "bigint", false, None)])),
                ("v", reader("app")),
            ],
        );
        let target = snap(
            Postgres,
            "stage",
            vec![
                ("t", table(vec![column("id", "integer", false, None)])),
                ("v", reader("stage")),
            ],
        );
        let diff = compare(&source, &target);
        assert_eq!(
            kinds(&diff),
            [(DiffKind::Alter, "t"), (DiffKind::Alter, "v")]
        );
        assert_eq!(
            diff.entries[1].changes,
            [Change::ViewRebuilt { reads: "t".into() }]
        );
        let script = diff.script(&[0, 1]);
        let order = ["DROP VIEW", "TYPE bigint", "CREATE OR REPLACE VIEW"];
        let found: Vec<usize> = order.iter().map(|n| position(&script, n)).collect();
        assert!(found.is_sorted(), "{script}");
    }

    const BIN: &str = "CHARACTER SET utf8mb4 COLLATE utf8mb4_bin";
    const AI: &str = "CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci";

    fn collated(column: ColumnDetail, collation: &str, comment: Option<&str>) -> ColumnDetail {
        ColumnDetail {
            collation: Some(collation.into()),
            comment: comment.map(Into::into),
            ..column
        }
    }

    #[test]
    fn collations_compare_and_are_written_on_one_engine_only_and_utf8mb3_is_utf8() {
        let one = |engine: Engine, columns: Vec<ColumnDetail>| {
            snap(engine, "app", vec![("t", table(columns))])
        };
        let text = |name: &str| column(name, "varchar(5)", true, None);
        let general = "CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci";

        let plain = |engine: Engine| one(engine, vec![text("a")]);
        assert!(compare(&plain(Mysql), &plain(Mariadb)).entries.is_empty());

        let source = one(
            Mysql,
            vec![
                collated(text("a"), AI, None),
                collated(text("b"), BIN, None),
            ],
        );
        let target = one(Mariadb, vec![collated(text("a"), general, None)]);
        let diff = compare(&source, &target);
        let entry = only(&diff);
        let added = Change::ColumnAdded {
            column: "b".into(),
            type_name: "varchar(5)".into(),
        };
        assert_eq!(entry.changes, [added]);
        assert_eq!(sql(entry), ["ALTER TABLE `t` ADD COLUMN `b` varchar(5)"]);

        let utf8 = "CHARACTER SET utf8 COLLATE utf8_general_ci";
        let mb3 = "CHARACTER SET utf8mb3 COLLATE utf8mb3_general_ci";
        let source = one(
            Mysql,
            vec![
                collated(text("a"), utf8, None),
                collated(text("b"), BIN, None),
            ],
        );
        let target = one(Mysql, vec![collated(text("a"), mb3, None), text("b")]);
        let diff = compare(&source, &target);
        let entry = only(&diff);
        let changed = Change::ColumnCollation {
            column: "b".into(),
            from: None,
            to: Some(BIN.into()),
        };
        assert_eq!(entry.changes, [changed]);
        assert_eq!(
            sql(entry),
            ["ALTER TABLE `t` MODIFY COLUMN `b` varchar(5) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin"]
        );
    }

    #[test]
    fn mysql_modifies_columns_and_drops_keys_by_their_own_clauses() {
        let primary = || IndexDetail {
            unique: true,
            primary: true,
            ..index("PRIMARY", &["id"], None)
        };
        let source = snap(
            Mysql,
            "app1",
            vec![(
                "t",
                TableDetails {
                    constraints: vec![keyed(
                        ConstraintKind::PrimaryKey,
                        Some("PRIMARY"),
                        &["id"],
                        "PRIMARY KEY (`id`)",
                    )],
                    indexes: vec![primary()],
                    ..table(vec![
                        column("id", "int", false, None),
                        column("n", "int(11)", true, Some("5")),
                        collated(
                            column("label", "varchar(10)", true, None),
                            BIN,
                            Some("it's"),
                        ),
                        collated(column("code", "varchar(5)", true, None), BIN, None),
                        column("flag", "tinyint(1)", false, Some("0")),
                    ])
                },
            )],
        );
        let target = snap(
            Mysql,
            "app2",
            vec![(
                "t",
                TableDetails {
                    constraints: vec![
                        keyed(
                            ConstraintKind::PrimaryKey,
                            Some("PRIMARY"),
                            &["id", "n"],
                            "PRIMARY KEY (`id`, `n`)",
                        ),
                        foreign(
                            Some("t_ibfk_1"),
                            &["n"],
                            "FOREIGN KEY (`n`) REFERENCES `app2`.`p` (`id`)",
                            ("app2", "p"),
                        ),
                        keyed(
                            ConstraintKind::Check,
                            Some("t_chk_1"),
                            &["n"],
                            "CHECK ((`n` > 0))",
                        ),
                    ],
                    indexes: vec![primary(), index("t_ibfk_1", &["n"], None)],
                    ..table(vec![
                        column("id", "int", false, None),
                        column("n", "int", true, Some("5")),
                        collated(column("label", "varchar(5)", true, None), BIN, Some("it's")),
                        collated(column("code", "varchar(5)", true, None), AI, None),
                    ])
                },
            )],
        );
        let diff = compare(&source, &target);
        let entry = only(&diff);
        assert_eq!(
            entry.changes,
            [
                column_type("label", "varchar(5)", "varchar(10)"),
                Change::ColumnCollation {
                    column: "code".into(),
                    from: Some(AI.into()),
                    to: Some(BIN.into())
                },
                Change::ColumnAdded {
                    column: "flag".into(),
                    type_name: "tinyint(1)".into()
                },
                Change::ConstraintRemoved(keyed_change(
                    ConstraintKind::PrimaryKey,
                    &["id", "n"],
                    None,
                    None
                )),
                Change::ConstraintRemoved(keyed_change(
                    ConstraintKind::ForeignKey,
                    &["n"],
                    Some("p"),
                    None
                )),
                Change::ConstraintRemoved(keyed_change(
                    ConstraintKind::Check,
                    &["n"],
                    None,
                    Some("CHECK ((`n` > 0))")
                )),
                Change::ConstraintAdded(keyed_change(
                    ConstraintKind::PrimaryKey,
                    &["id"],
                    None,
                    None
                )),
            ]
        );
        assert_eq!(
            sql(entry),
            [
                "ALTER TABLE `t` DROP FOREIGN KEY `t_ibfk_1`",
                "SET @voltius_drop = (SELECT IF(COUNT(*) > 0, 'ALTER TABLE `t` DROP INDEX `t_ibfk_1`', \
                 'DO 0') FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() \
                 AND TABLE_NAME = 't' AND INDEX_NAME = 't_ibfk_1')",
                "PREPARE voltius_drop FROM @voltius_drop",
                "EXECUTE voltius_drop",
                "DEALLOCATE PREPARE voltius_drop",
                "ALTER TABLE `t` DROP PRIMARY KEY",
                "ALTER TABLE `t` DROP CHECK `t_chk_1`",
                "ALTER TABLE `t` MODIFY COLUMN `label` varchar(10) \
                 CHARACTER SET utf8mb4 COLLATE utf8mb4_bin COMMENT 'it''s'",
                "ALTER TABLE `t` MODIFY COLUMN `code` varchar(5) \
                 CHARACTER SET utf8mb4 COLLATE utf8mb4_bin",
                "ALTER TABLE `t` ADD COLUMN `flag` tinyint(1) NOT NULL DEFAULT '0'",
                "ALTER TABLE `t` ADD PRIMARY KEY (`id`)",
            ]
        );
        assert!(entry.notes.is_empty(), "{:?}", entry.notes);
        let script = diff.script(&[0]);
        assert!(
            script.starts_with("SET FOREIGN_KEY_CHECKS=0;\n"),
            "{script}"
        );
        assert!(script.ends_with("SET FOREIGN_KEY_CHECKS=1;\n"), "{script}");
    }

    fn drop_default(table: &str, column: &str) -> String {
        format!(
            "DECLARE @drop nvarchar(max) = (SELECT N'ALTER TABLE [dbo].[{table}] DROP CONSTRAINT ' \
             + QUOTENAME(d.name) FROM sys.default_constraints d \
             WHERE d.parent_object_id = OBJECT_ID(N'[dbo].[{table}]') \
             AND d.parent_column_id = COLUMNPROPERTY(d.parent_object_id, N'{column}', 'ColumnId'));\n\
             IF @drop IS NOT NULL EXEC (@drop)"
        )
    }

    #[test]
    fn mssql_replaces_defaults_by_looking_their_names_up() {
        let source = snap(
            Mssql,
            "dbo",
            vec![(
                "t",
                table(vec![
                    extra(column("id", "int", false, None), "IDENTITY(1,1)"),
                    column("qty", "int", false, Some("((0))")),
                ]),
            )],
        );
        let target = snap(
            Mssql,
            "dbo",
            vec![(
                "t",
                table(vec![
                    column("id", "int", false, None),
                    column("qty", "int", true, Some("((1))")),
                    column("old", "varchar(5)", true, Some("('x')")),
                ]),
            )],
        );
        let diff = compare(&source, &target);
        let entry = only(&diff);
        assert_eq!(
            entry.changes,
            [
                Change::ColumnRemoved {
                    column: "old".into()
                },
                Change::ColumnGenerated {
                    column: "id".into(),
                    from: None,
                    to: Some("IDENTITY(1,1)".into())
                },
                Change::ColumnNullable {
                    column: "qty".into(),
                    nullable: false
                },
                Change::ColumnDefault {
                    column: "qty".into(),
                    from: Some("((1))".into()),
                    to: Some("((0))".into())
                },
            ]
        );
        assert_eq!(
            sql(entry),
            [
                drop_default("t", "old").as_str(),
                "ALTER TABLE [dbo].[t] DROP COLUMN [old]",
                drop_default("t", "qty").as_str(),
                "ALTER TABLE [dbo].[t] ALTER COLUMN [qty] int NOT NULL",
                "ALTER TABLE [dbo].[t] ADD DEFAULT ((0)) FOR [qty]",
            ]
        );
        assert_eq!(
            entry.notes,
            [
                Note::DropsColumnData {
                    column: "old".into()
                },
                Note::GeneratedColumn,
                Note::NotNullOnExistingRows {
                    column: "qty".into()
                }
            ]
        );
    }

    #[test]
    fn mssql_type_changes_lift_defaults_keys_indexes_and_referencing_keys_around_them() {
        let details = |ty: &str| TableDetails {
            constraints: vec![keyed(
                ConstraintKind::PrimaryKey,
                Some("PK_t2"),
                &["id"],
                "PRIMARY KEY CLUSTERED ([id])",
            )],
            indexes: vec![IndexDetail {
                method: Some("NONCLUSTERED".into()),
                ..index("ix_amount", &["amount"], None)
            }],
            ..table(vec![
                column("id", ty, false, None),
                column("amount", ty, true, Some("((5))")),
            ])
        };
        let referencing = |ty: &str| TableDetails {
            constraints: vec![foreign(
                Some("FK_r"),
                &["t2_id"],
                "FOREIGN KEY ([t2_id]) REFERENCES [dbo].[t2] ([id])",
                ("dbo", "t2"),
            )],
            ..table(vec![column("t2_id", ty, true, None)])
        };
        let source = snap(
            Mssql,
            "dbo",
            vec![("r", referencing("bigint")), ("t2", details("bigint"))],
        );
        let target = snap(
            Mssql,
            "dbo",
            vec![("r", referencing("int")), ("t2", details("int"))],
        );
        let diff = compare(&source, &target);
        assert_eq!(
            kinds(&diff),
            [(DiffKind::Alter, "r"), (DiffKind::Alter, "t2")]
        );
        let drop_key = "ALTER TABLE [dbo].[r] DROP CONSTRAINT [FK_r]";
        let add_key = "ALTER TABLE [dbo].[r] ADD CONSTRAINT [FK_r] FOREIGN KEY ([t2_id]) \
                       REFERENCES [dbo].[t2] ([id])";
        assert_eq!(
            sql(&diff.entries[0]),
            [
                drop_key,
                "ALTER TABLE [dbo].[r] ALTER COLUMN [t2_id] bigint NULL",
                add_key
            ]
        );
        let picks: [&[usize]; 3] = [&[0, 1], &[0], &[1]];
        for picked in picks {
            let script = diff.script(picked);
            assert_eq!(script.matches(drop_key).count(), 1, "{script}");
            assert_eq!(script.matches(add_key).count(), 1, "{script}");
            assert!(position(&script, drop_key) < position(&script, "ALTER COLUMN"));
        }
        let sent_back: SchemaDiff =
            serde_json::from_value(serde_json::to_value(&diff).unwrap()).unwrap();
        for picked in picks {
            assert_eq!(sent_back.script(picked), diff.script(picked));
        }
        let entry = &diff.entries[1];
        let rebuilt = |table: &str, name: &str| Change::Rebuilt {
            table: table.into(),
            name: name.into(),
        };
        assert_eq!(
            entry.changes,
            [
                column_type("id", "int", "bigint"),
                column_type("amount", "int", "bigint"),
                rebuilt("t2", "PK_t2"),
                rebuilt("t2", "ix_amount"),
                rebuilt("r", "FK_r"),
            ]
        );
        assert_eq!(
            sql(entry),
            [
                "ALTER TABLE [dbo].[r] DROP CONSTRAINT [FK_r]",
                "ALTER TABLE [dbo].[t2] DROP CONSTRAINT [PK_t2]",
                "DROP INDEX IF EXISTS [ix_amount] ON [dbo].[t2]",
                "ALTER TABLE [dbo].[t2] ALTER COLUMN [id] bigint NOT NULL",
                drop_default("t2", "amount").as_str(),
                "ALTER TABLE [dbo].[t2] ALTER COLUMN [amount] bigint NULL",
                "ALTER TABLE [dbo].[t2] ADD DEFAULT ((5)) FOR [amount]",
                "ALTER TABLE [dbo].[t2] ADD CONSTRAINT [PK_t2] PRIMARY KEY CLUSTERED ([id])",
                "CREATE NONCLUSTERED INDEX [ix_amount] ON [dbo].[t2] ([amount])",
                "ALTER TABLE [dbo].[r] ADD CONSTRAINT [FK_r] FOREIGN KEY ([t2_id]) REFERENCES [dbo].[t2] ([id])",
            ]
        );
    }

    #[test]
    fn mssql_lifts_indexes_around_a_nullability_change() {
        let details = |nullable: bool| TableDetails {
            indexes: vec![IndexDetail {
                method: Some("NONCLUSTERED".into()),
                ..index("ix_code", &["code"], None)
            }],
            ..table(vec![column("code", "varchar(10)", nullable, None)])
        };
        let source = snap(Mssql, "dbo", vec![("t", details(false))]);
        let target = snap(Mssql, "dbo", vec![("t", details(true))]);
        let diff = compare(&source, &target);
        let entry = only(&diff);
        assert_eq!(
            sql(entry),
            [
                "DROP INDEX IF EXISTS [ix_code] ON [dbo].[t]",
                "ALTER TABLE [dbo].[t] ALTER COLUMN [code] varchar(10) NOT NULL",
                "CREATE NONCLUSTERED INDEX [ix_code] ON [dbo].[t] ([code])",
            ]
        );
        let rebuilt = Change::Rebuilt {
            table: "t".into(),
            name: "ix_code".into(),
        };
        assert!(entry.changes.contains(&rebuilt), "{:?}", entry.changes);
    }

    #[test]
    fn mysql_ignores_the_indexes_it_makes_for_foreign_keys_and_adds_keys_after_creates() {
        let entry = |schema: &str, named: &str| TableDetails {
            constraints: vec![foreign(
                Some("entry_ibfk_1"),
                &["acct_id"],
                &format!("FOREIGN KEY (`acct_id`) REFERENCES `{schema}`.`acct` (`id`)"),
                (schema, "acct"),
            )],
            indexes: vec![index(named, &["acct_id"], None)],
            ..table(vec![column("acct_id", "int", true, None)])
        };
        let ddl = "CREATE TABLE `child` (\n  `id` int NOT NULL,\n  `parent_id` int DEFAULT NULL,\n  \
                   PRIMARY KEY (`id`),\n  KEY `parent_id` (`parent_id`),\n  CONSTRAINT `child_ibfk_1` \
                   FOREIGN KEY (`parent_id`) REFERENCES `parent` (`id`)\n) ENGINE=InnoDB;\n";
        let child = TableDetails {
            ddl: ddl.into(),
            constraints: vec![foreign(
                Some("child_ibfk_1"),
                &["parent_id"],
                "FOREIGN KEY (`parent_id`) REFERENCES `app1`.`parent` (`id`)",
                ("app1", "parent"),
            )],
            ..table(vec![column("parent_id", "int", true, None)])
        };
        let source = snap(
            Mysql,
            "app1",
            vec![("child", child), ("entry", entry("app1", "acct_id"))],
        );
        let target = snap(
            Mysql,
            "app2",
            vec![("entry", entry("app2", "entry_ibfk_1"))],
        );
        let diff = compare(&source, &target);
        let created = only(&diff);
        assert_eq!(
            sql(created),
            [
                "CREATE TABLE `child` (\n  `id` int NOT NULL,\n  `parent_id` int DEFAULT NULL,\n  \
                 PRIMARY KEY (`id`),\n  KEY `parent_id` (`parent_id`)\n) ENGINE=InnoDB",
                "ALTER TABLE `child` ADD CONSTRAINT `child_ibfk_1` FOREIGN KEY (`parent_id`) \
                 REFERENCES `parent` (`id`)",
            ]
        );
        let phases: Vec<Phase> = created.statements.iter().map(|s| s.phase).collect();
        assert_eq!(phases, [Phase::CreateTables, Phase::ForeignKeys]);
    }

    #[test]
    fn mysql_compares_fulltext_indexes_and_keeps_an_index_another_key_needs() {
        let key = |name: &str| {
            foreign(
                Some(name),
                &["a"],
                &format!("FOREIGN KEY (`a`) REFERENCES `p{name}` (`id`)"),
                ("app", "p"),
            )
        };
        let fulltext = IndexDetail {
            method: Some("FULLTEXT".into()),
            ..index("ft", &["a"], None)
        };
        let source = snap(
            Mysql,
            "app",
            vec![(
                "t",
                TableDetails {
                    constraints: vec![key("fk2")],
                    indexes: vec![fulltext, index("a", &["a"], None)],
                    ..table(vec![column("a", "int", true, None)])
                },
            )],
        );
        let target = snap(
            Mysql,
            "app",
            vec![(
                "t",
                TableDetails {
                    constraints: vec![key("fk1"), key("fk2")],
                    indexes: vec![index("a", &["a"], None)],
                    ..table(vec![column("a", "int", true, None)])
                },
            )],
        );
        let diff = compare(&source, &target);
        let entry = only(&diff);
        assert_eq!(
            sql(entry),
            [
                "ALTER TABLE `t` DROP FOREIGN KEY `fk1`",
                "CREATE FULLTEXT INDEX `ft` ON `t` (`a`)",
            ]
        );
        assert!(entry
            .changes
            .contains(&Change::IndexAdded { name: "ft".into() }));
    }

    #[test]
    fn sqlite_drops_tables_with_triggers_without_altering_their_keys() {
        let details = TableDetails {
            ddl_before_data: Some("CREATE TABLE t (a INTEGER REFERENCES u (id))".into()),
            constraints: vec![foreign(
                Some("fk0"),
                &["a"],
                "FOREIGN KEY (\"a\") REFERENCES \"u\" (\"id\")",
                ("main", "u"),
            )],
            ..table(vec![column("a", "INTEGER", true, None)])
        };
        let target = snap(Sqlite, "main", vec![("t", details)]);
        let diff = compare(&snap(Sqlite, "main", Vec::new()), &target);
        assert_eq!(sql(only(&diff)), ["DROP TABLE IF EXISTS \"t\""]);
    }

    #[test]
    fn sqlite_adds_columns_and_indexes_and_notes_the_rest() {
        let key = || {
            keyed(
                ConstraintKind::PrimaryKey,
                None,
                &["id"],
                "PRIMARY KEY (\"id\")",
            )
        };
        let id = || ColumnDetail {
            primary_key: true,
            ..column("id", "INTEGER", false, None)
        };
        let source = snap(
            Sqlite,
            "main",
            vec![(
                "t",
                TableDetails {
                    constraints: vec![
                        key(),
                        foreign(
                            None,
                            &["name"],
                            "FOREIGN KEY (\"name\") REFERENCES \"u\" (\"n\")",
                            ("main", "u"),
                        ),
                    ],
                    indexes: vec![index("ix", &["c"], Some("CREATE INDEX ix ON t (c)"))],
                    ..table(vec![
                        id(),
                        column("name", "TEXT", true, None),
                        column("c", "TEXT", true, Some("'x'")),
                    ])
                },
            )],
        );
        let target = snap(
            Sqlite,
            "main",
            vec![(
                "t",
                TableDetails {
                    constraints: vec![key()],
                    ..table(vec![
                        id(),
                        column("name", "VARCHAR(5)", true, None),
                        column("gone", "TEXT", true, None),
                    ])
                },
            )],
        );
        let diff = compare(&source, &target);
        let entry = only(&diff);
        assert_eq!(
            entry.changes,
            [
                Change::ColumnRemoved {
                    column: "gone".into()
                },
                column_type("name", "VARCHAR(5)", "TEXT"),
                Change::ColumnAdded {
                    column: "c".into(),
                    type_name: "TEXT".into()
                },
                Change::ConstraintAdded(keyed_change(
                    ConstraintKind::ForeignKey,
                    &["name"],
                    Some("u"),
                    None
                )),
                Change::IndexAdded { name: "ix".into() },
            ]
        );
        assert_eq!(
            sql(entry),
            [
                "ALTER TABLE \"t\" ADD COLUMN \"c\" TEXT DEFAULT 'x'",
                "CREATE INDEX ix ON t (c)",
            ]
        );
        assert_eq!(entry.notes, [Note::SqliteRebuild]);
    }

    #[test]
    fn other_engines_list_differences_without_sql() {
        let source = snap(
            Postgres,
            "public",
            vec![(
                "t",
                TableDetails {
                    constraints: vec![keyed(
                        ConstraintKind::PrimaryKey,
                        Some("t_pkey"),
                        &["id"],
                        "PRIMARY KEY (id)",
                    )],
                    ..table(vec![
                        column("id", "integer", false, None),
                        column("name", "text", true, None),
                    ])
                },
            )],
        );
        let target = snap(
            Mysql,
            "app",
            vec![
                (
                    "T",
                    TableDetails {
                        constraints: vec![keyed(
                            ConstraintKind::PrimaryKey,
                            Some("PRIMARY"),
                            &["id"],
                            "PRIMARY KEY (`id`)",
                        )],
                        ..table(vec![column("id", "int", false, None)])
                    },
                ),
                ("u", table(vec![column("id", "int", false, None)])),
            ],
        );
        let diff = compare(&source, &target);
        assert!(!diff.sql_available);
        assert_eq!(
            diff.reason,
            Some(NoSqlReason::DifferentEngines {
                source: Postgres,
                target: Mysql
            })
        );
        assert_eq!((diff.source_engine, diff.target_engine), (Postgres, Mysql));
        assert_eq!(
            kinds(&diff),
            [(DiffKind::Alter, "T"), (DiffKind::Drop, "u")]
        );
        let silent = |e: &DiffEntry| e.statements.is_empty() && e.notes.is_empty();
        assert!(diff.entries.iter().all(silent));
        let changes = &diff.entries[0].changes;
        let added = Change::ColumnAdded {
            column: "name".into(),
            type_name: "text".into(),
        };
        assert!(changes.contains(&added), "{changes:?}");
        let is_key =
            |c: &Change| matches!(c, Change::ConstraintAdded(_) | Change::ConstraintRemoved(_));
        assert!(!changes.iter().any(is_key), "{changes:?}");
        assert_eq!(diff.script(&[0, 1]), "");

        let maria = SchemaSnapshot {
            engine: Mariadb,
            ..target.clone()
        };
        let diff = compare(&target, &maria);
        assert!(diff.sql_available && diff.entries.is_empty(), "{diff:#?}");
    }

    const SOURCE: [&str; 4] = [
        "CREATE TABLE parent (id INT PRIMARY KEY, name VARCHAR(50) NOT NULL, score INT DEFAULT 0, \
         qty INTEGER)",
        "CREATE TABLE child (id INT PRIMARY KEY, parent_id INT REFERENCES parent (id))",
        "CREATE INDEX ix_parent_name ON parent (name)",
        "CREATE VIEW v_names AS SELECT id, name FROM parent",
    ];

    const TARGET: [&str; 3] = [
        "CREATE TABLE parent (id INT PRIMARY KEY, name VARCHAR(20), qty INTEGER, extra INT)",
        "CREATE TABLE legacy (id INT PRIMARY KEY)",
        "CREATE VIEW v_names AS SELECT id FROM parent",
    ];

    async fn taken(session: &mut dyn Session) -> SchemaSnapshot {
        let cancel = AtomicBool::new(false);
        snapshot(session, None, &cancel, |_| {}).await.unwrap()
    }

    #[tokio::test]
    async fn sqlite_target_matches_after_the_script_except_for_rebuilds() {
        let (_source_dir, mut source) = seeded(&SOURCE).await;
        let (_target_dir, mut target) = seeded(&TARGET).await;
        let cancel = AtomicBool::new(false);
        let mut seen = Vec::new();
        let wanted = snapshot(source.as_mut(), None, &cancel, |p| seen.push(p))
            .await
            .unwrap();
        let last = SnapshotProgress {
            objects_done: 3,
            objects: 3,
            current: None,
        };
        assert_eq!(seen.last(), Some(&last));
        assert_eq!(seen[0].current.as_deref(), Some("child"));
        let diff = compare(&wanted, &taken(target.as_mut()).await);
        assert_eq!(
            kinds(&diff),
            [
                (DiffKind::Create, "child"),
                (DiffKind::Alter, "parent"),
                (DiffKind::Drop, "legacy"),
                (DiffKind::Alter, "v_names"),
            ]
        );
        let parent = &diff.entries[1];
        assert_eq!(
            sql(parent),
            [
                "ALTER TABLE \"parent\" ADD COLUMN \"score\" INT DEFAULT 0",
                "CREATE INDEX ix_parent_name ON parent (name)",
            ]
        );
        assert_eq!(parent.notes, [Note::SqliteRebuild]);

        let all: Vec<usize> = (0..diff.entries.len()).collect();
        restored(target.as_mut(), diff.script(&all)).await;
        let left = compare(&wanted, &taken(target.as_mut()).await);
        let parent = only(&left);
        assert_eq!(
            (parent.kind, parent.object.table.as_str()),
            (DiffKind::Alter, "parent")
        );
        assert!(parent.statements.is_empty());
        assert_eq!(
            parent.changes,
            [
                Change::ColumnRemoved {
                    column: "extra".into()
                },
                column_type("name", "VARCHAR(20)", "VARCHAR(50)"),
                Change::ColumnNullable {
                    column: "name".into(),
                    nullable: false
                },
            ]
        );
    }

    #[tokio::test]
    async fn a_cancelled_snapshot_stops() {
        let (_dir, mut session) = seeded(&TARGET).await;
        let cancel = AtomicBool::new(true);
        let err = snapshot(session.as_mut(), None, &cancel, |_| {})
            .await
            .unwrap_err();
        assert_eq!(
            (err.kind, err.message.as_str()),
            (DbErrorKind::Cancelled, "Comparison cancelled")
        );
    }

    #[tokio::test]
    async fn a_missing_schema_is_an_error_not_an_empty_snapshot() {
        let (_dir, mut session) = seeded(&TARGET).await;
        let cancel = AtomicBool::new(false);
        let err = snapshot(session.as_mut(), Some("nope"), &cancel, |_| {})
            .await
            .unwrap_err();
        assert_eq!(err.message, "Schema nope not found");
    }
}
