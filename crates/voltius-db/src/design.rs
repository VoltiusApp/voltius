use crate::describe::{
    comment_on, create_statements, ddl_name, foreign_key_sql, own_indexes, quoted_list, rule,
    ColumnDetail, ConstraintDetail, ConstraintKind, ConstraintTarget, IndexDetail, TableDetails,
};
use crate::diff::{
    catalog_rows, column_definition, compared, kept_extra, mysql_raw_default, normalise_type,
    Change, Note, SchemaSnapshot, SnapshotObject,
};
use crate::dump::check;
use crate::export::string_literal as engine_literal;
use crate::references::incoming_keys;
use crate::sql::{is_mysql, mentions, quote_ident, quote_qualified, requalify};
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
    let table = TableRef {
        table: original.clone(),
        ..design.table.clone()
    };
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
    let views = match dependent_views_sql(engine, &table) {
        Some(sql) => catalog_rows(session, &sql, cancel).await?,
        None => Vec::new(),
    };
    let views = views.iter().filter_map(|row| row.first().map(Value::text));
    let views = views.collect();
    alter_plan(engine, &old, design, &dependents, views, other_schemas)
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
    DbError::new(DbErrorKind::Invalid, message)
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
        Engine::Mysql | Engine::Mariadb | Engine::Sqlite => None,
    }
}

pub fn alter_plan(
    engine: Engine,
    old: &TableDetails,
    design: &TableDesign,
    dependents: &[SnapshotObject],
    dependent_views: Vec<String>,
    other_schemas: Vec<String>,
) -> Result<DesignPlan, DbError> {
    let table = &design.table;
    let pairs = Pairs::new(old, design)?;
    let Renamed {
        renames,
        after,
        dependents,
    } = renamed_table(engine, old, design, &pairs, dependents);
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
    let picked: Vec<usize> = (0..diff.entries.len()).collect();
    let mut later = diff.statements(&picked);
    let comments = comment_statements(engine, table, Some(&after), &new);
    let comments: Vec<String> = comments
        .into_iter()
        .filter(|c| !later.contains(c))
        .collect();
    later.extend(comments);

    let changes: Vec<Change> = diff
        .entries
        .iter()
        .flat_map(|e| e.changes.clone())
        .collect();
    let blocked = stale_rename(engine, &renames, &later);
    let rebuilt = |name: &str| {
        let rebuilt = |c: &Change| matches!(c, Change::Rebuilt { table, .. } if table == name);
        changes.iter().any(rebuilt)
    };
    let also_changes = dependents.iter().filter(|d| rebuilt(&d.table.table));
    let also_changes = also_changes.map(|d| d.table.clone()).collect();

    let mut statements: Vec<String> = renames
        .iter()
        .map(|r| rename_sql(engine, table, &after, r))
        .collect();
    statements.extend(later);
    let mut plan = DesignPlan::new(engine, statements);
    for note in diff.entries.iter().flat_map(|e| &e.notes) {
        if !plan.notes.contains(note) {
            plan.notes.push(note.clone());
        }
    }
    if !dependent_views.is_empty() {
        let views = Note::DependentViews {
            views: dependent_views,
        };
        plan.notes.push(views);
    }
    if !other_schemas.is_empty() {
        let tables = Note::ReferencedFromOtherSchemas {
            tables: other_schemas,
        };
        plan.notes.push(tables);
    }
    Ok(DesignPlan {
        renames,
        changes,
        also_changes,
        blocked,
        ..plan
    })
}

/// For each designed item, the position of the described item it came from.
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
                Some(d) if kept_constraint(engine, &built, d) => d.clone(),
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
            _ => index_detail(index),
        });
    TableDetails {
        columns: columns.collect(),
        indexes: carried.chain(indexes).collect(),
        constraints,
        comment: design.comment.clone(),
        ..after.clone()
    }
}

fn stale_rename(engine: Engine, renames: &[Rename], statements: &[String]) -> Option<Note> {
    let stale = |r: &&Rename| {
        let named = matches!(r.what, RenameKind::Table | RenameKind::Column);
        named && statements.iter().any(|s| mentions(engine, s, &r.from))
    };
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

/// Whether the engine renames a constraint of `kind`, or an index when `None`, in place.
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
fn kept_constraint(engine: Engine, built: &ConstraintDetail, described: &ConstraintDetail) -> bool {
    let primary = built.kind == ConstraintKind::PrimaryKey;
    let named = built.name == described.name || (is_mysql(engine) && primary);
    let textual = matches!(
        built.kind,
        ConstraintKind::Check | ConstraintKind::Exclusion
    );
    built.kind == described.kind
        && named
        && built.columns == described.columns
        && built.references == described.references
        && (!textual || built.definition == described.definition)
}

fn rename_sql(engine: Engine, table: &TableRef, after: &TableDetails, rename: &Rename) -> String {
    let name = ddl_name(engine, table);
    let from = quote_ident(engine, &rename.from);
    let to = quote_ident(engine, &rename.to);
    match (engine, rename.what) {
        (Engine::Mssql, _) => sp_rename(table, rename),
        (_, RenameKind::Table) => {
            let old = TableRef {
                table: rename.from.clone(),
                ..table.clone()
            };
            let old = ddl_name(engine, &old);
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
    extra.contains("IDENTITY") || extra.contains("AUTO_INCREMENT")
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
    use crate::import::tests::seeded;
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
            Check => {
                let inner = c.definition.strip_prefix("CHECK (");
                inner.and_then(|d| d.strip_suffix(')')).map(str::to_owned)
            }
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
        alter_plan(engine, old, design, &[], Vec::new(), Vec::new()).unwrap()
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
        let plan = alter_plan(Postgres, &old, &design, &[child], Vec::new(), Vec::new());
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
        assert_eq!(plan.blocked, None);
    }

    #[test]
    fn renamed_table_lifts_incoming_keys_and_blocks_their_old_name() {
        let (old, child) = parent_and_child();
        let mut design = draft(on("public", "parent"), &old);
        design.table.table = "parents".into();
        design.columns[0].type_name = "bigint".into();
        let plan = alter_plan(Postgres, &old, &design, &[child], Vec::new(), Vec::new());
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
        design.columns.extend([quoted, now]);
        assert_eq!(
            altered(Mysql, &old, &design).statements,
            [
                "SET FOREIGN_KEY_CHECKS=0",
                "ALTER TABLE `t` ADD COLUMN `c` varchar(10) NOT NULL DEFAULT 'it''s'",
                "ALTER TABLE `t` ADD COLUMN `at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP",
                "SET FOREIGN_KEY_CHECKS=1",
            ]
        );
    }

    #[tokio::test]
    async fn stale_base_ddl_refuses() {
        let (_dir, mut session) = seeded(&["CREATE TABLE t (id INTEGER)"]).await;
        let table = on("main", "t");
        let details = session.describe_table(&table).await.unwrap();
        let mut design = draft(table, &details);
        design.columns[0].name = "key".into();
        let cancel = AtomicBool::new(false);
        let planned = plan(session.as_mut(), &design, &cancel).await.unwrap();
        assert_eq!(
            planned.statements,
            ["ALTER TABLE \"t\" RENAME COLUMN \"id\" TO \"key\""]
        );
        design.base_ddl = Some("CREATE TABLE t (id TEXT);\n".into());
        let refused = plan(session.as_mut(), &design, &cancel).await.unwrap_err();
        assert_eq!(refused.kind, DbErrorKind::Invalid);
        assert_eq!(
            refused.message,
            "The table changed since the designer opened it. Reload it and try again."
        );
    }
}
