mod run;
pub(crate) mod types;
pub(crate) mod values;

pub(crate) use run::write_rows;
pub use run::{copy_into, copy_source, CopyPhase, CopyProgress, CopyRows, CopySpool, CopySummary};

use crate::describe::{
    built_ddl, ddl_name, own_indexes, quoted_list, ColumnDetail, ConstraintDetail, ConstraintKind,
    IndexDetail, ObjectKind, TableDetails,
};
use crate::diff::{default_sql, family, folds, kept_extra, name_key, rebuilt_index, unfilled};
use crate::dump::{computed, pg_identity, PgSequence};
use crate::effects::{write_effects, WriteEffects};
use crate::export::{sql_literal, string_literal};
use crate::sql::{is_mysql, mentions, quote_ident, retarget_index};
use crate::{DbError, DbErrorKind, Engine, Session, TableRef, Value};
use serde::{Deserialize, Serialize};
use std::sync::atomic::AtomicBool;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CopyMode {
    #[default]
    Create,
    Append,
    Replace,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyRequest {
    pub source: TableRef,
    pub target: TableRef,
    /// `None`: Create when the target table is missing, else Append.
    #[serde(default)]
    pub mode: Option<CopyMode>,
}

/// The first eight describe a column's type and sit on its `CopyColumn`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum CopyNote {
    StoredAsText,
    LosesTimeZone,
    LosesPrecision,
    LosesTime,
    LosesDate,
    LimitsLength {
        length: u32,
    },
    LimitsBytes {
        length: u32,
    },
    /// A MySQL row holds 65,535 bytes at most, so this column became LONGTEXT or LONGBLOB.
    OutOfRow,
    IdentityAsPlain {
        column: String,
    },
    ComputedAsValues {
        column: String,
    },
    ComputedByTarget {
        column: String,
    },
    DefaultDropped {
        column: String,
        default: String,
    },
    ForeignKeyNotCopied {
        columns: Vec<String>,
        references: String,
    },
    ConstraintNotCopied {
        constraint: ConstraintKind,
        columns: Vec<String>,
    },
    IndexNotCopied {
        name: String,
    },
    /// Append and Replace: target columns no source column fills, left to their defaults.
    TargetDefaults {
        columns: Vec<String>,
    },
    /// MySQL and MariaDB commit a CREATE TABLE at once, so a failed copy drops the table again.
    CreateNotTransactional,
    /// Replace: the target's DELETE also deletes the rows of these tables that refer to it.
    DeleteCascades {
        tables: Vec<String>,
    },
    /// The target's storage engine has no transactions: what a stopped copy wrote stays.
    NotTransactional {
        engine: String,
    },
    /// SQLite's catalog reports neither, so a copy of a SQLite table has neither.
    ChecksNotCopied,
    AutoincrementNotCopied,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum CopyRefusal {
    SameTable,
    TableExists,
    TableMissing,
    NotATable,
    MissingValues { columns: Vec<String> },
    NoColumns,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyColumn {
    pub source: String,
    pub source_type: String,
    pub target: String,
    pub target_type: String,
    pub notes: Vec<CopyNote>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyPlan {
    pub mode: CopyMode,
    pub target_exists: bool,
    /// The script that creates the target table (Create only); it is what the copy runs.
    pub create: Option<String>,
    pub columns: Vec<CopyColumn>,
    /// Source columns left out: no target column takes them.
    pub skipped: Vec<String>,
    pub notes: Vec<CopyNote>,
    pub refused: Option<CopyRefusal>,
    /// The target's columns the rows fill, in `columns` order.
    #[serde(skip)]
    pub written: Vec<ColumnDetail>,
    /// The source's primary key, which orders the read.
    #[serde(skip)]
    pub(crate) key: Vec<String>,
}

/// An existing target table, and what writing to it reaches beyond its rows.
#[derive(Debug, Clone, Default)]
pub struct CopyTarget {
    pub details: TableDetails,
    pub effects: WriteEffects,
}

impl From<TableDetails> for CopyTarget {
    fn from(details: TableDetails) -> Self {
        Self {
            details,
            effects: WriteEffects::default(),
        }
    }
}

/// The target table a copy is planned against; `None` while there is none.
pub async fn copy_target(
    session: &mut dyn Session,
    table: &TableRef,
    cancel: &AtomicBool,
) -> Result<Option<CopyTarget>, DbError> {
    let details = match session.describe_table(table).await {
        Ok(details) => details,
        Err(e) if e.kind == DbErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let effects = write_effects(session, table, cancel).await?;
    Ok(Some(CopyTarget { details, effects }))
}

/// The type a `type_name` column of `from` is created as on `to`, and what its values lose there.
pub fn map_type(from: Engine, to: Engine, type_name: &str) -> (String, Vec<CopyNote>) {
    types::mapped(from, to, type_name, None)
}

/// How `source` is copied to `req.target`; `target` is that table when it exists, and
/// `same_database` says both tables are on one connection's database.
pub fn plan_copy(
    source_engine: Engine,
    source: &TableDetails,
    target_engine: Engine,
    target: Option<&CopyTarget>,
    req: &CopyRequest,
    same_database: bool,
) -> CopyPlan {
    let effects = target.map(|t| &t.effects);
    let target = target.map(|t| &t.details);
    let fallback = if target.is_some() {
        CopyMode::Append
    } else {
        CopyMode::Create
    };
    let mode = req.mode.unwrap_or(fallback);
    let sides = Sides {
        from: source_engine,
        to: target_engine,
        req,
    };
    let mut plan = match (mode, target) {
        (CopyMode::Create, _) => sides.created(source),
        (_, Some(existing)) => sides.filled(source, existing),
        (_, None) => CopyPlan::default(),
    };
    let viewed =
        |t: &TableDetails| matches!(t.kind, ObjectKind::View | ObjectKind::MaterializedView);
    let refused = match (mode, target) {
        _ if same_database && same_table(target_engine, &req.source, &req.target) => {
            Some(CopyRefusal::SameTable)
        }
        (CopyMode::Create, Some(_)) => Some(CopyRefusal::TableExists),
        (CopyMode::Create, None) => None,
        (_, None) => Some(CopyRefusal::TableMissing),
        (_, Some(existing)) if viewed(existing) => Some(CopyRefusal::NotATable),
        (_, Some(_)) => None,
    };
    if let Some(effects) = effects.filter(|_| mode != CopyMode::Create) {
        if mode == CopyMode::Replace && !effects.cascades.is_empty() {
            let tables = effects.cascades.clone();
            plan.notes.push(CopyNote::DeleteCascades { tables });
        }
        if let Some(engine) = effects.no_rollback.clone() {
            plan.notes.push(CopyNote::NotTransactional { engine });
        }
    }
    plan.mode = mode;
    plan.target_exists = target.is_some();
    plan.refused = refused.or(plan.refused);
    plan.key = primary_key(source);
    plan
}

struct Sides<'a> {
    from: Engine,
    to: Engine,
    req: &'a CopyRequest,
}

fn same_table(engine: Engine, a: &TableRef, b: &TableRef) -> bool {
    let key = |name: &str| name_key(folds(engine, engine), name);
    key(&a.schema) == key(&b.schema) && key(&a.table) == key(&b.table)
}

fn primary_key(details: &TableDetails) -> Vec<String> {
    let mut found = details.constraints.iter();
    let key = found.find(|c| c.kind == ConstraintKind::PrimaryKey);
    key.map(|c| c.columns.clone()).unwrap_or_default()
}

// SQLite fills a lone INTEGER PRIMARY KEY column itself: it is the rowid.
fn rowid(engine: Engine, column: &ColumnDetail, details: &TableDetails) -> bool {
    let integer = column.type_name.eq_ignore_ascii_case("integer");
    engine == Engine::Sqlite && integer && primary_key(details) == [column.name.as_str()]
}

fn identity(engine: Engine, column: &ColumnDetail, details: &TableDetails) -> bool {
    let extra = column.extra.as_deref().unwrap_or_default();
    match engine {
        Engine::Postgres => pg_identity(column).is_some(),
        Engine::Mysql | Engine::Mariadb => extra.to_ascii_lowercase().contains("auto_increment"),
        Engine::Mssql => extra.starts_with("IDENTITY("),
        Engine::Sqlite => rowid(engine, column, details),
    }
}

fn fills_itself(engine: Engine, column: &ColumnDetail, details: &TableDetails) -> bool {
    !unfilled(column) || computed(engine, column) || rowid(engine, column, details)
}

// PostgreSQL and SQL Server describe the expression; the others only that there is one.
fn keeps_expression(engine: Engine) -> bool {
    matches!(engine, Engine::Postgres | Engine::Mssql)
}

fn name_limit(engine: Engine) -> usize {
    match engine {
        Engine::Postgres => 63,
        Engine::Mysql | Engine::Mariadb => 64,
        Engine::Mssql => 128,
        Engine::Sqlite => usize::MAX,
    }
}

// FNV-1a: the same on every run and build, unlike std's hasher.
fn short_hash(text: &str) -> String {
    let fold = |h: u32, b: u8| (h ^ u32::from(b)).wrapping_mul(0x0100_0193);
    format!("{:08x}", text.bytes().fold(0x811c_9dc5, fold))
}

/// An index of the copy: named after the target table so it can't clash with the source's,
/// cut to the engine's limit and ended by a hash of the whole name so two cut names differ.
fn renamed(engine: Engine, name: &str, from: &str, to: &str) -> String {
    if from == to {
        return name.to_owned();
    }
    let full = match name.strip_prefix(from) {
        Some(rest) => format!("{to}{rest}"),
        None => format!("{to}_{name}"),
    };
    let limit = name_limit(engine);
    if full.len() <= limit {
        return full;
    }
    let mut cut = limit - 9;
    while !full.is_char_boundary(cut) {
        cut -= 1;
    }
    format!("{}_{}", &full[..cut], short_hash(&full))
}

fn names<'c>(columns: impl Iterator<Item = &'c ColumnDetail>) -> Vec<String> {
    columns.map(|c| c.name.clone()).collect()
}

impl Sides<'_> {
    fn alike(&self) -> bool {
        family(self.from) == family(self.to)
    }

    fn copied_column(&self, column: &ColumnDetail, target: &ColumnDetail) -> CopyColumn {
        let notes = types::noted(self.from, self.to, &column.type_name, &target.type_name);
        CopyColumn {
            source: column.name.clone(),
            source_type: column.type_name.clone(),
            target: target.name.clone(),
            target_type: target.type_name.clone(),
            notes,
        }
    }

    fn created(&self, source: &TableDetails) -> CopyPlan {
        let (from, to) = (self.from, self.to);
        let key = primary_key(source);
        let share = u32::try_from(key.len()).unwrap_or(u32::MAX);
        let keys: Vec<bool> = source
            .columns
            .iter()
            .map(|c| key.contains(&c.name))
            .collect();
        let typed = |(c, &keyed): (&ColumnDetail, &bool)| {
            types::mapped(from, to, &c.type_name, keyed.then_some(share)).0
        };
        let mut mapped: Vec<String> = source.columns.iter().zip(&keys).map(typed).collect();
        let out_of_row = if is_mysql(to) && !self.alike() {
            types::fit_mysql_row(&mut mapped, &keys)
        } else {
            Vec::new()
        };
        let mut plan = CopyPlan::default();
        let mut columns = Vec::new();
        for (i, (column, type_name)) in source.columns.iter().zip(mapped).enumerate() {
            let name = || column.name.clone();
            let generated = computed(from, column);
            if generated && self.alike() && keeps_expression(from) {
                plan.notes
                    .push(CopyNote::ComputedByTarget { column: name() });
                columns.push(column.clone());
                continue;
            }
            if generated {
                plan.notes
                    .push(CopyNote::ComputedAsValues { column: name() });
            }
            let keyed = keys[i];
            let (default, extra) = if generated {
                (None, None)
            } else if !self.alike() && identity(from, column, source) {
                plan.notes
                    .push(CopyNote::IdentityAsPlain { column: name() });
                (None, None)
            } else if from == Engine::Postgres
                && matches!(pg_identity(column), Some(PgSequence::Serial(_)))
            {
                let by_default = "GENERATED BY DEFAULT AS IDENTITY".to_owned();
                (None, Some(by_default))
            } else if self.alike() {
                (default_sql(from, column), kept_extra(from, column))
            } else {
                (
                    self.default_on_target(column, &type_name, &mut plan.notes),
                    None,
                )
            };
            let built = ColumnDetail {
                name: name(),
                type_name,
                nullable: column.nullable && (!keyed || self.alike()),
                default,
                primary_key: keyed,
                extra,
                comment: column.comment.clone(),
                collation: column.collation.clone().filter(|_| from == to),
                default_expression: None,
            };
            let mut copied = self.copied_column(column, &built);
            if out_of_row.contains(&i) {
                copied.notes.push(CopyNote::OutOfRow);
            }
            plan.columns.push(copied);
            plan.written.push(built.clone());
            columns.push(built);
        }
        let mut constraints = Vec::new();
        for constraint in &source.constraints {
            let listed = || constraint.columns.clone();
            let complete = !matches!(constraint.definition.as_str(), "CHECK" | "EXCLUDE");
            let unnamed = |definition: String| ConstraintDetail {
                name: None,
                kind: constraint.kind,
                columns: listed(),
                definition,
                references: None,
            };
            match constraint.kind {
                ConstraintKind::ForeignKey => {
                    let target = constraint.references.as_ref();
                    plan.notes.push(CopyNote::ForeignKeyNotCopied {
                        columns: listed(),
                        references: target.map(|r| r.table.clone()).unwrap_or_default(),
                    });
                }
                ConstraintKind::PrimaryKey if !self.alike() => {
                    let list = quoted_list(to, &constraint.columns);
                    constraints.push(unnamed(format!("PRIMARY KEY ({list})")));
                }
                _ if self.alike() && complete => {
                    constraints.push(unnamed(constraint.definition.clone()));
                }
                kind => plan.notes.push(CopyNote::ConstraintNotCopied {
                    constraint: kind,
                    columns: listed(),
                }),
            }
        }
        let mut indexes = Vec::new();
        for index in own_indexes(source) {
            if self.alike() && from == Engine::Sqlite && index.definition.is_none() {
                let list = quoted_list(to, &index.columns);
                constraints.push(ConstraintDetail {
                    name: None,
                    kind: ConstraintKind::Unique,
                    columns: index.columns.clone(),
                    definition: format!("UNIQUE ({list})"),
                    references: None,
                });
                continue;
            }
            match self.copied_index(index) {
                Some(copied) => indexes.push(copied),
                None => plan.notes.push(CopyNote::IndexNotCopied {
                    name: index.name.clone(),
                }),
            }
        }
        let details = TableDetails {
            columns,
            indexes,
            constraints,
            comment: source.comment.clone(),
            ..TableDetails::default()
        };
        plan.create = Some(built_ddl(to, &self.req.target, &details, "TABLE", ""));
        if is_mysql(to) {
            plan.notes.push(CopyNote::CreateNotTransactional);
        }
        let said = |word: &str| from == Engine::Sqlite && mentions(from, &source.ddl, word);
        if said("CHECK") {
            plan.notes.push(CopyNote::ChecksNotCopied);
        }
        if said("AUTOINCREMENT") {
            plan.notes.push(CopyNote::AutoincrementNotCopied);
        }
        if plan.columns.is_empty() {
            plan.refused = Some(CopyRefusal::NoColumns);
        }
        plan
    }

    fn copied_index(&self, index: &IndexDetail) -> Option<IndexDetail> {
        if !self.alike() {
            return None;
        }
        let (source, target) = (&self.req.source.table, &self.req.target.table);
        let name = renamed(self.to, &index.name, source, target);
        let Some(definition) = &index.definition else {
            let rebuilt = rebuilt_index(self.to, index).ok()?;
            return Some(IndexDetail { name, ..rebuilt });
        };
        let table = ddl_name(self.to, &self.req.target);
        let quoted = quote_ident(self.to, &name);
        let moved = retarget_index(self.to, definition, &quoted, &table)?;
        Some(IndexDetail {
            name,
            definition: Some(moved),
            ..index.clone()
        })
    }

    fn default_on_target(
        &self,
        column: &ColumnDetail,
        type_name: &str,
        notes: &mut Vec<CopyNote>,
    ) -> Option<String> {
        let raw = column.default.as_deref()?;
        let Some(found) = literal(self.from, column) else {
            notes.push(CopyNote::DefaultDropped {
                column: column.name.clone(),
                default: raw.to_owned(),
            });
            return None;
        };
        let boolean = types::kind(self.to, type_name) == types::Kind::Bool;
        let sql = match found {
            Literal::Null => return None,
            Literal::Number(n) if boolean && (n == "0" || n == "1") => {
                sql_literal(self.to, &Value::Bool(n == "1"))
            }
            Literal::Number(n) => n,
            Literal::Bool(b) => sql_literal(self.to, &Value::Bool(b)),
            Literal::Text(s) => string_literal(self.to, &s),
        };
        let ty = type_name.to_ascii_lowercase();
        let blob = ty.ends_with("text") || ty.ends_with("blob") || ty == "json";
        // MySQL takes no literal default on TEXT, BLOB or JSON, only an expression.
        Some(if is_mysql(self.to) && blob {
            format!("({sql})")
        } else {
            sql
        })
    }

    fn filled(&self, source: &TableDetails, target: &TableDetails) -> CopyPlan {
        let fold = folds(self.from, self.to);
        let key = |name: &str| name_key(fold, name);
        let mut plan = CopyPlan::default();
        let mut used = vec![false; target.columns.len()];
        for column in &source.columns {
            let found = target.columns.iter();
            let exact = found.clone().position(|t| t.name == column.name);
            let folded = || {
                found
                    .clone()
                    .position(|t| key(&t.name) == key(&column.name))
            };
            let Some(i) = exact.or_else(folded).filter(|&i| !used[i]) else {
                plan.skipped.push(column.name.clone());
                continue;
            };
            used[i] = true;
            let existing = &target.columns[i];
            if computed(self.to, existing) {
                plan.skipped.push(column.name.clone());
                let target = existing.name.clone();
                plan.notes
                    .push(CopyNote::ComputedByTarget { column: target });
                continue;
            }
            plan.columns.push(self.copied_column(column, existing));
            plan.written.push(existing.clone());
        }
        let left = target.columns.iter().zip(&used).filter(|(_, u)| !**u);
        let left: Vec<&ColumnDetail> = left.map(|(c, _)| c).collect();
        let fills = |c: &&ColumnDetail| fills_itself(self.to, c, target);
        let missing = names(left.iter().copied().filter(|c| !fills(c)));
        let defaulted = left
            .iter()
            .copied()
            .filter(|c| fills(c) && !computed(self.to, c));
        let defaulted = names(defaulted);
        if !defaulted.is_empty() {
            plan.notes
                .push(CopyNote::TargetDefaults { columns: defaulted });
        }
        if !missing.is_empty() {
            plan.refused = Some(CopyRefusal::MissingValues { columns: missing });
        } else if plan.columns.is_empty() {
            plan.refused = Some(CopyRefusal::NoColumns);
        }
        plan
    }
}

#[derive(Debug, PartialEq)]
enum Literal {
    Null,
    Bool(bool),
    Number(String),
    Text(String),
}

fn is_number(text: &str) -> bool {
    let digits = text.trim_start_matches(['-', '+']);
    let shape = |c: char| c.is_ascii_digit() || matches!(c, '.' | 'e' | 'E' | '-' | '+');
    digits.starts_with(|c: char| c.is_ascii_digit() || c == '.')
        && digits.chars().all(shape)
        && text.parse::<f64>().is_ok()
}

/// Where the quoted string starting at `at` ends, past its closing quote.
fn quote_end(text: &str, at: usize, backslash: bool) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut i = at + 1;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' if backslash => i += 2,
            b'\'' if bytes.get(i + 1) == Some(&b'\'') => i += 2,
            b'\'' => return Some(i + 1),
            _ => i += 1,
        }
    }
    None
}

fn unwrapped(text: &str, backslash: bool) -> &str {
    let mut text = text.trim();
    while text.starts_with('(') && text.ends_with(')') {
        let bytes = text.as_bytes();
        let (mut depth, mut i) = (0usize, 0);
        let mut closes = None;
        while i < bytes.len() {
            match bytes[i] {
                b'\'' => {
                    let Some(end) = quote_end(text, i, backslash) else {
                        return text;
                    };
                    i = end;
                    continue;
                }
                b'(' => depth += 1,
                b')' => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        closes = Some(i);
                        break;
                    }
                }
                _ => {}
            }
            i += 1;
        }
        if closes != Some(text.len() - 1) {
            return text;
        }
        text = text[1..text.len() - 1].trim();
    }
    text
}

fn without_cast(text: &str) -> &str {
    let mut i = 0;
    while let Some(at) = text[i..].find(['\'', ':']).map(|at| at + i) {
        if text.as_bytes()[at] == b'\'' {
            let Some(end) = quote_end(text, at, false) else {
                return text;
            };
            i = end;
        } else if text[at..].starts_with("::") {
            return text[..at].trim_end();
        } else {
            i = at + 1;
        }
    }
    text
}

fn unquoted(text: &str, backslash: bool) -> Option<String> {
    let start = usize::from(text.starts_with(['N', 'n']));
    if !text[start..].starts_with('\'') || quote_end(text, start, backslash)? != text.len() {
        return None;
    }
    let inner = &text[start + 1..text.len() - 1];
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' if backslash => out.extend(chars.next()),
            '\'' => out.extend(chars.next()),
            c => out.push(c),
        }
    }
    Some(out)
}

/// A default that is a plain value; `None` for an expression.
fn literal(engine: Engine, column: &ColumnDetail) -> Option<Literal> {
    let raw = column.default.as_deref()?.trim();
    // MySQL's catalog keeps literal defaults unquoted and marks expressions.
    if engine == Engine::Mysql {
        let extra = column.extra.as_deref().unwrap_or_default();
        let lower = raw.to_ascii_lowercase();
        let bits = lower.starts_with("b'") || lower.starts_with("0x");
        if extra.contains("DEFAULT_GENERATED") || bits {
            return None;
        }
        let numeric = matches!(
            types::kind(engine, &column.type_name),
            types::Kind::Int { .. }
                | types::Kind::Decimal { .. }
                | types::Kind::Float { .. }
                | types::Kind::Bool
        );
        return Some(if numeric && is_number(raw) {
            Literal::Number(raw.to_owned())
        } else {
            Literal::Text(raw.to_owned())
        });
    }
    let backslash = is_mysql(engine);
    let mut text = unwrapped(raw, backslash);
    if engine == Engine::Postgres {
        text = unwrapped(without_cast(text), backslash);
    }
    if let Some(s) = unquoted(text, backslash) {
        return Some(Literal::Text(s));
    }
    match text.to_ascii_lowercase().as_str() {
        "null" => Some(Literal::Null),
        "true" => Some(Literal::Bool(true)),
        "false" => Some(Literal::Bool(false)),
        _ if is_number(text) => Some(Literal::Number(text.to_owned())),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diff::tests::{column, extra, foreign, index, keyed, table};
    use crate::import::tests::{restored, seeded};
    use serde_json::json;
    use ConstraintKind::*;
    use Engine::*;

    fn at(schema: &str, name: &str) -> TableRef {
        TableRef {
            schema: schema.into(),
            table: name.into(),
            qualify: true,
        }
    }

    fn request(source: TableRef, target: TableRef, mode: Option<CopyMode>) -> CopyRequest {
        CopyRequest {
            source,
            target,
            mode,
        }
    }

    fn keyed_on(columns: Vec<ColumnDetail>, key: &[&str]) -> TableDetails {
        TableDetails {
            constraints: vec![keyed(
                PrimaryKey,
                None,
                key,
                &format!("PRIMARY KEY ({})", key.join(", ")),
            )],
            ..table(columns)
        }
    }

    fn onto(details: &TableDetails) -> CopyTarget {
        details.clone().into()
    }

    fn plan_create(from: Engine, source: &TableDetails, to: Engine) -> CopyPlan {
        let req = request(at("s", "t"), at("d", "t"), None);
        plan_copy(from, source, to, None, &req, false)
    }

    fn copied(plan: &CopyPlan) -> Vec<(&str, &str, &str)> {
        let all = plan.columns.iter();
        all.map(|c| (c.source.as_str(), c.target.as_str(), c.target_type.as_str()))
            .collect()
    }

    const NEXTVAL: &str = "nextval('orders_id_seq'::regclass)";

    fn orders() -> TableDetails {
        TableDetails {
            columns: vec![
                column("id", "integer", false, Some(NEXTVAL)),
                column("email", "character varying(255)", false, None),
                column("status", "text", true, Some("'new'::text")),
                column("placed", "timestamp with time zone", false, Some("now()")),
                column("total", "numeric(10,2)", true, Some("0")),
                column("customer_id", "integer", true, None),
            ],
            constraints: vec![
                keyed(PrimaryKey, Some("orders_pkey"), &["id"], "PRIMARY KEY (id)"),
                keyed(
                    Unique,
                    Some("orders_email_key"),
                    &["email"],
                    "UNIQUE (email)",
                ),
                foreign(
                    Some("orders_customer_id_fkey"),
                    &["customer_id"],
                    "FOREIGN KEY (customer_id) REFERENCES customers(id)",
                    ("public", "customers"),
                ),
            ],
            indexes: vec![
                IndexDetail {
                    primary: true,
                    ..index("orders_pkey", &["id"], None)
                },
                index("orders_email_key", &["email"], None),
                index(
                    "orders_placed_idx",
                    &["placed"],
                    Some("CREATE INDEX orders_placed_idx ON public.orders USING btree (placed)"),
                ),
            ],
            ..TableDetails::default()
        }
    }

    #[test]
    fn create_across_engines_maps_types_keeps_the_key_and_notes_what_it_leaves() {
        let req = request(at("public", "orders"), at("shop", "orders"), None);
        let plan = plan_copy(Postgres, &orders(), Mysql, None, &req, false);
        assert_eq!(
            (plan.mode, plan.target_exists, &plan.refused),
            (CopyMode::Create, false, &None)
        );
        assert_eq!(
            plan.create.as_deref(),
            Some(
                "CREATE TABLE `shop`.`orders` (\n  \
                 `id` int NOT NULL,\n  \
                 `email` varchar(255) NOT NULL,\n  \
                 `status` longtext DEFAULT ('new'),\n  \
                 `placed` datetime(6) NOT NULL,\n  \
                 `total` decimal(10,2) DEFAULT 0,\n  \
                 `customer_id` int,\n  \
                 PRIMARY KEY (`id`)\n);\n"
            )
        );
        assert_eq!(
            copied(&plan),
            [
                ("id", "id", "int"),
                ("email", "email", "varchar(255)"),
                ("status", "status", "longtext"),
                ("placed", "placed", "datetime(6)"),
                ("total", "total", "decimal(10,2)"),
                ("customer_id", "customer_id", "int"),
            ]
        );
        let placed = &plan.columns[3];
        assert_eq!(placed.source_type, "timestamp with time zone");
        assert_eq!(placed.notes, [CopyNote::LosesTimeZone]);
        let mut others = plan.columns.iter().filter(|c| c.source != "placed");
        assert!(others.all(|c| c.notes.is_empty()));
        assert_eq!(
            plan.notes,
            [
                CopyNote::IdentityAsPlain {
                    column: "id".into()
                },
                CopyNote::DefaultDropped {
                    column: "placed".into(),
                    default: "now()".into()
                },
                CopyNote::ConstraintNotCopied {
                    constraint: Unique,
                    columns: vec!["email".into()]
                },
                CopyNote::ForeignKeyNotCopied {
                    columns: vec!["customer_id".into()],
                    references: "customers".into()
                },
                CopyNote::IndexNotCopied {
                    name: "orders_placed_idx".into()
                },
                CopyNote::CreateNotTransactional,
            ]
        );
        let written: Vec<&str> = plan.written.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(
            written,
            ["id", "email", "status", "placed", "total", "customer_id"]
        );
        assert!(plan.written.iter().all(|c| c.extra.is_none()));
    }

    #[test]
    fn create_on_one_engine_keeps_keys_checks_and_indexes_under_the_new_name() {
        let mut source = orders();
        let doubled = column("doubled", "numeric", true, None);
        source
            .columns
            .push(extra(doubled, "GENERATED ALWAYS AS ((total * 2)) STORED"));
        let check = "CHECK ((total >= (0)::numeric))";
        let checked = keyed(Check, Some("orders_total_check"), &["total"], check);
        source.constraints.insert(2, checked);
        let lower = "CREATE INDEX by_email ON public.orders USING btree (lower((email)::text))";
        source
            .indexes
            .push(index("by_email", &["email"], Some(lower)));
        let req = request(at("public", "orders"), at("public", "orders_copy"), None);
        let plan = plan_copy(Postgres, &source, Postgres, None, &req, true);
        assert_eq!(plan.refused, None);
        assert_eq!(
            plan.create.as_deref(),
            Some(
                "CREATE TABLE \"public\".\"orders_copy\" (\n  \
                 \"id\" integer GENERATED BY DEFAULT AS IDENTITY NOT NULL,\n  \
                 \"email\" character varying(255) NOT NULL,\n  \
                 \"status\" text DEFAULT 'new'::text,\n  \
                 \"placed\" timestamp with time zone NOT NULL DEFAULT now(),\n  \
                 \"total\" numeric(10,2) DEFAULT 0,\n  \
                 \"customer_id\" integer,\n  \
                 \"doubled\" numeric GENERATED ALWAYS AS ((total * 2)) STORED,\n  \
                 PRIMARY KEY (id),\n  \
                 UNIQUE (email),\n  \
                 CHECK ((total >= (0)::numeric))\n);\n\n\
                 CREATE INDEX \"orders_copy_placed_idx\" ON \"public\".\"orders_copy\" USING btree \
                 (placed);\n\n\
                 CREATE INDEX \"orders_copy_by_email\" ON \"public\".\"orders_copy\" USING btree \
                 (lower((email)::text));\n"
            )
        );
        let names: Vec<&str> = plan.columns.iter().map(|c| c.target.as_str()).collect();
        assert_eq!(
            names,
            ["id", "email", "status", "placed", "total", "customer_id"]
        );
        let kept = |c: &CopyColumn| c.target_type == c.source_type && c.notes.is_empty();
        assert!(plan.columns.iter().all(kept));
        assert_eq!(
            plan.notes,
            [
                CopyNote::ComputedByTarget {
                    column: "doubled".into()
                },
                CopyNote::ForeignKeyNotCopied {
                    columns: vec!["customer_id".into()],
                    references: "customers".into()
                },
            ]
        );
    }

    #[test]
    fn identity_is_kept_on_one_engine_family_and_plain_across() {
        let cases = [
            (
                Postgres,
                Postgres,
                "integer",
                Some("GENERATED ALWAYS AS IDENTITY"),
                None,
                Some("GENERATED ALWAYS AS IDENTITY"),
                false,
            ),
            (
                Postgres,
                Postgres,
                "integer",
                None,
                Some(NEXTVAL),
                Some("GENERATED BY DEFAULT AS IDENTITY"),
                false,
            ),
            (Postgres, Mssql, "bigint", None, Some(NEXTVAL), None, true),
            (
                Mysql,
                Mysql,
                "int",
                Some("auto_increment"),
                None,
                Some("auto_increment"),
                false,
            ),
            (
                Mariadb,
                Mysql,
                "int",
                Some("auto_increment"),
                None,
                Some("auto_increment"),
                false,
            ),
            (
                Mysql,
                Postgres,
                "int",
                Some("auto_increment"),
                None,
                None,
                true,
            ),
            (
                Mssql,
                Mssql,
                "int",
                Some("IDENTITY(1,1)"),
                None,
                Some("IDENTITY(1,1)"),
                false,
            ),
            (
                Mssql,
                Sqlite,
                "int",
                Some("IDENTITY(1,1)"),
                None,
                None,
                true,
            ),
            (Sqlite, Sqlite, "INTEGER", None, None, None, false),
            (Sqlite, Postgres, "INTEGER", None, None, None, true),
            (
                Postgres,
                Mysql,
                "integer",
                Some("GENERATED BY DEFAULT AS IDENTITY"),
                None,
                None,
                true,
            ),
        ];
        for (from, to, ty, source_extra, default, kept, noted) in cases {
            let mut id = column("id", ty, false, default);
            id.extra = source_extra.map(Into::into);
            let plan = plan_create(from, &keyed_on(vec![id], &["id"]), to);
            let written = &plan.written[0];
            let case = format!("{from:?} {source_extra:?} {default:?} -> {to:?}");
            assert_eq!(written.extra.as_deref(), kept, "{case}");
            assert_eq!(written.default, None, "{case}");
            let note = CopyNote::IdentityAsPlain {
                column: "id".into(),
            };
            assert_eq!(plan.notes.contains(&note), noted, "{case}");
        }
    }

    #[test]
    fn literal_defaults_cross_engines_and_expressions_are_noted() {
        let cases = [
            (Mssql, "int", "((0))", Postgres, Some("0")),
            (Mssql, "int", "((-1))", Postgres, Some("-1")),
            (
                Mssql,
                "nvarchar(20)",
                "(N'it''s')",
                Postgres,
                Some("'it''s'"),
            ),
            (Mssql, "bit", "((1))", Postgres, Some("TRUE")),
            (Mssql, "datetime2(7)", "(getdate())", Postgres, None),
            (
                Postgres,
                "character varying(9)",
                "'abc'::character varying",
                Mssql,
                Some("N'abc'"),
            ),
            (Postgres, "boolean", "true", Mysql, Some("TRUE")),
            (Postgres, "boolean", "false", Mssql, Some("0")),
            (Postgres, "integer", "'-1'::integer", Sqlite, Some("'-1'")),
            (Postgres, "text", "NULL::text", Sqlite, None),
            (Postgres, "jsonb", "'{}'::jsonb", Mysql, Some("('{}')")),
            (Mysql, "varchar(9)", "it's", Postgres, Some("'it''s'")),
            (Mysql, "int", "7", Mssql, Some("7")),
            (Mysql, "varchar(9)", "007", Postgres, Some("'007'")),
            (Mysql, "decimal(5,2)", "1.50", Sqlite, Some("1.50")),
            (Mysql, "tinyint(1)", "1", Postgres, Some("TRUE")),
            (Mariadb, "varchar(9)", "'a''b'", Sqlite, Some("'a''b'")),
            (Sqlite, "TEXT", "CURRENT_TIMESTAMP", Postgres, None),
            (Sqlite, "REAL", "(1.5)", Mssql, Some("1.5")),
            (Sqlite, "TEXT", "'x'", Mysql, Some("('x')")),
        ];
        for (from, ty, default, to, kept) in cases {
            let plan = plan_create(from, &table(vec![column("c", ty, true, Some(default))]), to);
            let case = format!("{from:?} {ty} {default} -> {to:?}");
            assert_eq!(plan.written[0].default.as_deref(), kept, "{case}");
            let dropped = CopyNote::DefaultDropped {
                column: "c".into(),
                default: default.into(),
            };
            let null = default.starts_with("NULL");
            assert_eq!(
                plan.notes.contains(&dropped),
                kept.is_none() && !null,
                "{case}"
            );
        }
        let generated = extra(
            column("at", "datetime", true, Some("CURRENT_TIMESTAMP")),
            "DEFAULT_GENERATED",
        );
        let plan = plan_create(Mysql, &table(vec![generated]), Postgres);
        assert_eq!(plan.written[0].default, None);
    }

    #[test]
    fn a_text_key_gets_a_bounded_type_with_a_note() {
        let code = column("code", "text", false, None);
        let plan = plan_create(Postgres, &keyed_on(vec![code], &["code"]), Mssql);
        let created = plan.create.unwrap();
        assert!(
            created.contains("[code] nvarchar(450) NOT NULL"),
            "{created}"
        );
        assert_eq!(
            plan.columns[0].notes,
            [CopyNote::LimitsLength { length: 450 }]
        );
    }

    #[test]
    fn computed_columns_carry_their_values_where_the_expression_is_not_rebuilt() {
        let total = extra(column("total", "int", true, None), "STORED GENERATED");
        let plan = plan_create(
            Mysql,
            &table(vec![column("a", "int", true, None), total]),
            Mysql,
        );
        let names: Vec<&str> = plan.columns.iter().map(|c| c.target.as_str()).collect();
        assert_eq!(names, ["a", "total"]);
        assert!(plan.written[1].extra.is_none());
        let note = CopyNote::ComputedAsValues {
            column: "total".into(),
        };
        assert_eq!(plan.notes, [note, CopyNote::CreateNotTransactional]);
        let stamp = column("rv", "timestamp", false, None);
        let plan = plan_create(
            Mssql,
            &table(vec![column("a", "int", true, None), stamp]),
            Postgres,
        );
        assert_eq!(
            copied(&plan),
            [("a", "a", "integer"), ("rv", "rv", "bytea")]
        );
        let note = CopyNote::ComputedAsValues {
            column: "rv".into(),
        };
        assert_eq!(plan.notes, [note]);
    }

    #[test]
    fn create_onto_an_existing_table_is_refused() {
        let source = table(vec![column("id", "int", false, None)]);
        let req = request(at("dbo", "t"), at("dbo", "t"), Some(CopyMode::Create));
        let plan = plan_copy(Mssql, &source, Mssql, Some(&onto(&source)), &req, false);
        assert_eq!((plan.mode, plan.target_exists), (CopyMode::Create, true));
        assert_eq!(plan.refused, Some(CopyRefusal::TableExists));
    }

    #[test]
    fn the_mode_defaults_to_create_on_a_free_name_else_append() {
        let source = table(vec![column("id", "int", false, None)]);
        let req = request(at("dbo", "t"), at("dbo", "u"), None);
        let free = plan_copy(Mssql, &source, Mssql, None, &req, true);
        assert_eq!((free.mode, &free.refused), (CopyMode::Create, &None));
        let taken = plan_copy(Mssql, &source, Mssql, Some(&onto(&source)), &req, true);
        assert_eq!(
            (taken.mode, &taken.refused, taken.create),
            (CopyMode::Append, &None, None)
        );
    }

    #[test]
    fn append_and_replace_need_an_existing_table() {
        let source = table(vec![column("id", "int", false, None)]);
        for mode in [CopyMode::Append, CopyMode::Replace] {
            let req = request(at("dbo", "t"), at("dbo", "u"), Some(mode));
            let plan = plan_copy(Mssql, &source, Mssql, None, &req, false);
            assert_eq!(
                (plan.mode, &plan.refused),
                (mode, &Some(CopyRefusal::TableMissing))
            );
            let view = TableDetails {
                kind: ObjectKind::View,
                ..source.clone()
            };
            let plan = plan_copy(Mssql, &source, Mssql, Some(&onto(&view)), &req, false);
            assert_eq!(plan.refused, Some(CopyRefusal::NotATable));
        }
    }

    #[test]
    fn copying_a_table_onto_itself_is_refused() {
        let source = table(vec![column("id", "int", false, None)]);
        let same = request(at("public", "t"), at("public", "t"), Some(CopyMode::Append));
        let plan = plan_copy(
            Postgres,
            &source,
            Postgres,
            Some(&onto(&source)),
            &same,
            true,
        );
        assert_eq!(plan.refused, Some(CopyRefusal::SameTable));
        let elsewhere = plan_copy(
            Postgres,
            &source,
            Postgres,
            Some(&onto(&source)),
            &same,
            false,
        );
        assert_eq!(elsewhere.refused, None);
        let cased = request(at("public", "t"), at("public", "T"), Some(CopyMode::Create));
        let plan = plan_copy(Postgres, &source, Postgres, None, &cased, true);
        assert_eq!(plan.refused, None);
        let cased = request(
            at("dbo", "Orders"),
            at("DBO", "orders"),
            Some(CopyMode::Append),
        );
        let plan = plan_copy(Mssql, &source, Mssql, Some(&onto(&source)), &cased, true);
        assert_eq!(plan.refused, Some(CopyRefusal::SameTable));
    }

    fn existing() -> TableDetails {
        let mut serial = column("id", "integer", false, None);
        serial.extra = Some("GENERATED BY DEFAULT AS IDENTITY".into());
        keyed_on(
            vec![
                serial,
                column("userid", "integer", true, None),
                column("Name", "text", true, None),
                column("name", "text", false, None),
                column(
                    "created",
                    "timestamp without time zone",
                    false,
                    Some("now()"),
                ),
                extra(
                    column("upper_name", "text", true, None),
                    "GENERATED ALWAYS AS (upper(name)) STORED",
                ),
            ],
            &["id"],
        )
    }

    #[test]
    fn append_matches_columns_by_name_folding_case_as_the_engines_do() {
        let source = table(vec![
            column("UserId", "int", true, None),
            column("name", "nvarchar(50)", false, None),
            column("upper_name", "nvarchar(50)", true, None),
            column("Extra", "datetimeoffset(7)", true, None),
        ]);
        let req = request(at("dbo", "people"), at("public", "people"), None);
        let plan = plan_copy(
            Mssql,
            &source,
            Postgres,
            Some(&onto(&existing())),
            &req,
            false,
        );
        assert_eq!((plan.mode, &plan.refused), (CopyMode::Append, &None));
        assert_eq!(
            copied(&plan),
            [("UserId", "userid", "integer"), ("name", "name", "text")]
        );
        assert_eq!(plan.skipped, ["upper_name", "Extra"]);
        assert_eq!(
            plan.notes,
            [
                CopyNote::ComputedByTarget {
                    column: "upper_name".into()
                },
                CopyNote::TargetDefaults {
                    columns: vec!["id".into(), "Name".into(), "created".into()]
                },
            ]
        );
        let written: Vec<&str> = plan.written.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(written, ["userid", "name"]);

        let source = table(vec![column("UserId", "integer", true, None)]);
        let req = request(
            at("a", "people"),
            at("public", "people"),
            Some(CopyMode::Replace),
        );
        let plan = plan_copy(
            Postgres,
            &source,
            Postgres,
            Some(&onto(&existing())),
            &req,
            false,
        );
        assert_eq!(plan.skipped, ["UserId"]);
        let missing = CopyRefusal::MissingValues {
            columns: vec!["name".into()],
        };
        assert_eq!(
            (plan.mode, plan.refused),
            (CopyMode::Replace, Some(missing))
        );

        let lower = table(vec![column("userid", "INTEGER", true, None)]);
        let upper = table(vec![column("UserId", "INTEGER", true, None)]);
        let req = request(at("main", "a"), at("main", "b"), None);
        let plan = plan_copy(Sqlite, &upper, Sqlite, Some(&onto(&lower)), &req, true);
        assert_eq!(copied(&plan), [("UserId", "userid", "INTEGER")]);
    }

    #[test]
    fn append_refuses_a_required_column_no_source_column_fills() {
        let target = keyed_on(
            vec![
                column("id", "INTEGER", false, None),
                column("code", "TEXT", false, None),
                column("note", "TEXT", true, None),
            ],
            &["id"],
        );
        let source = table(vec![column("note", "text", true, None)]);
        let req = request(at("public", "t"), at("main", "t"), Some(CopyMode::Append));
        let plan = plan_copy(Postgres, &source, Sqlite, Some(&onto(&target)), &req, false);
        let missing = CopyRefusal::MissingValues {
            columns: vec!["code".into()],
        };
        assert_eq!(plan.refused, Some(missing));
        let unmatched = table(vec![column("other", "text", true, None)]);
        let lenient = table(vec![column("note", "TEXT", true, None)]);
        let plan = plan_copy(
            Postgres,
            &unmatched,
            Sqlite,
            Some(&onto(&lenient)),
            &req,
            false,
        );
        assert_eq!(plan.refused, Some(CopyRefusal::NoColumns));
    }

    #[test]
    fn append_notes_what_an_existing_column_loses() {
        let source = table(vec![
            column("at", "timestamp with time zone", true, None),
            column("code", "character varying(50)", true, None),
        ]);
        let target = table(vec![
            column("at", "datetime(6)", true, None),
            column("code", "varchar(10)", true, None),
        ]);
        let req = request(at("public", "t"), at("shop", "t"), None);
        let plan = plan_copy(Postgres, &source, Mysql, Some(&onto(&target)), &req, false);
        let notes: Vec<_> = plan.columns.iter().map(|c| c.notes.clone()).collect();
        assert_eq!(
            notes,
            [
                vec![CopyNote::LosesTimeZone],
                vec![CopyNote::LimitsLength { length: 10 }]
            ]
        );
    }

    #[test]
    fn plans_serialise_with_tagged_notes_and_refusals() {
        let note = CopyNote::ForeignKeyNotCopied {
            columns: vec!["a".into()],
            references: "p".into(),
        };
        assert_eq!(
            serde_json::to_value(note).unwrap(),
            json!({"kind": "foreignKeyNotCopied", "columns": ["a"], "references": "p"})
        );
        assert_eq!(
            serde_json::to_value(CopyNote::LimitsLength { length: 768 }).unwrap(),
            json!({"kind": "limitsLength", "length": 768})
        );
        let refusal = CopyRefusal::MissingValues {
            columns: vec!["b".into()],
        };
        assert_eq!(
            serde_json::to_value(refusal).unwrap(),
            json!({"kind": "missingValues", "columns": ["b"]})
        );
        let plan = plan_create(
            Postgres,
            &table(vec![column("a", "uuid", true, None)]),
            Mssql,
        );
        let shown = serde_json::to_value(plan).unwrap();
        assert_eq!(shown["mode"], json!("create"));
        assert_eq!(shown["targetExists"], json!(false));
        assert_eq!(
            shown["columns"][0],
            json!({"source": "a", "sourceType": "uuid", "target": "a",
                   "targetType": "uniqueidentifier", "notes": []})
        );
        assert!(shown.get("written").is_none());
        let req: CopyRequest = serde_json::from_value(json!({
            "source": {"schema": "public", "table": "t"},
            "target": {"schema": "dbo", "table": "t", "qualify": true},
        }))
        .unwrap();
        assert_eq!(req.mode, None);
        let replace: CopyRequest = serde_json::from_value(json!({
            "source": {"schema": "public", "table": "t"},
            "target": {"schema": "dbo", "table": "t"},
            "mode": "replace",
        }))
        .unwrap();
        assert_eq!(replace.mode, Some(CopyMode::Replace));
    }

    #[test]
    fn literals_unwrap_parentheses_casts_and_quotes() {
        let of = |engine, default: &str| literal(engine, &column("c", "t", true, Some(default)));
        assert_eq!(
            of(Postgres, "'a::b'::text"),
            Some(Literal::Text("a::b".into()))
        );
        assert_eq!(
            of(Postgres, "('(x)'::text)"),
            Some(Literal::Text("(x)".into()))
        );
        assert_eq!(of(Mssql, "((1)+(2))"), None);
        assert_eq!(of(Mssql, "(1)+(2)"), None);
        assert_eq!(of(Sqlite, "'a' || 'b'"), None);
        assert_eq!(of(Sqlite, "1e3"), Some(Literal::Number("1e3".into())));
        assert_eq!(of(Sqlite, "-"), None);
        assert_eq!(of(Mariadb, "'a\\'b'"), Some(Literal::Text("a'b".into())));
    }

    #[test]
    fn a_composite_key_shares_the_engines_key_length() {
        let source = keyed_on(
            vec![
                column("a", "text", false, None),
                column("b", "text", false, None),
                column("c", "integer", false, None),
            ],
            &["a", "b", "c"],
        );
        let plan = plan_create(Postgres, &source, Mysql);
        assert_eq!(
            copied(&plan),
            [
                ("a", "a", "varchar(256)"),
                ("b", "b", "varchar(256)"),
                ("c", "c", "int")
            ]
        );
    }

    #[test]
    fn a_mysql_create_moves_wide_columns_out_of_row_with_a_note() {
        let source = keyed_on(
            vec![
                column("id", "character varying(100)", false, None),
                column("a", "character varying(9000)", true, None),
                column("b", "character varying(8000)", true, None),
            ],
            &["id"],
        );
        let plan = plan_create(Postgres, &source, Mariadb);
        assert_eq!(
            copied(&plan),
            [
                ("id", "id", "varchar(100)"),
                ("a", "a", "longtext"),
                ("b", "b", "varchar(8000)")
            ]
        );
        assert_eq!(plan.columns[1].notes, [CopyNote::OutOfRow]);
        assert!(plan.columns[2].notes.is_empty());
        let kept = table(vec![
            column("a", "varchar(9000)", true, None),
            column("b", "varchar(9000)", true, None),
        ]);
        let plan = plan_create(Mysql, &kept, Mysql);
        assert!(plan.columns.iter().all(|c| c.notes.is_empty()));
    }

    #[test]
    fn mariadb_only_types_are_mapped_for_mysql() {
        let source = table(vec![
            column("id", "uuid", true, None),
            column("ip", "inet6", true, None),
            column("n", "int", true, None),
        ]);
        let plan = plan_create(Mariadb, &source, Mysql);
        assert_eq!(
            copied(&plan),
            [
                ("id", "id", "char(36)"),
                ("ip", "ip", "longtext"),
                ("n", "n", "int")
            ]
        );
        assert_eq!(plan.columns[1].notes, [CopyNote::StoredAsText]);
        let back = plan_create(Mysql, &source, Mariadb);
        assert_eq!(back.columns[0].target_type, "uuid");
    }

    #[test]
    fn a_sqlite_source_notes_the_checks_and_autoincrement_it_cannot_copy() {
        let mut source = keyed_on(vec![column("id", "INTEGER", false, None)], &["id"]);
        source.ddl =
            "CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT CHECK (id > 0));\n".into();
        let plan = plan_create(Sqlite, &source, Postgres);
        let wanted = [CopyNote::ChecksNotCopied, CopyNote::AutoincrementNotCopied];
        assert!(
            wanted.iter().all(|n| plan.notes.contains(n)),
            "{:?}",
            plan.notes
        );
        source.ddl = "CREATE TABLE t (id INTEGER PRIMARY KEY);\n".into();
        let plan = plan_create(Sqlite, &source, Sqlite);
        assert!(!plan.notes.iter().any(|n| wanted.contains(n)));
    }

    #[test]
    fn an_on_update_clause_does_not_fill_a_required_column() {
        let stamp = extra(
            column("at", "datetime", false, None),
            "on update CURRENT_TIMESTAMP",
        );
        let target = table(vec![column("id", "int", true, None), stamp]);
        let source = table(vec![column("id", "integer", true, None)]);
        let req = request(at("public", "t"), at("shop", "t"), Some(CopyMode::Append));
        let plan = plan_copy(Postgres, &source, Mysql, Some(&onto(&target)), &req, false);
        let missing = CopyRefusal::MissingValues {
            columns: vec!["at".into()],
        };
        assert_eq!(plan.refused, Some(missing));
    }

    #[test]
    fn index_names_swap_the_table_prefix_or_gain_one() {
        assert_eq!(
            renamed(Postgres, "orders_placed_idx", "orders", "archive"),
            "archive_placed_idx"
        );
        assert_eq!(
            renamed(Postgres, "ix_orders_placed", "orders", "archive"),
            "archive_ix_orders_placed"
        );
        assert_eq!(
            renamed(Postgres, "ix_orders", "orders", "orders"),
            "ix_orders"
        );
    }

    #[test]
    fn long_index_names_are_cut_to_the_engines_limit_and_stay_apart() {
        let long = "x".repeat(60);
        let placed = renamed(Postgres, "orders_placed_idx", "orders", &long);
        let total = renamed(Postgres, "orders_total_idx", "orders", &long);
        assert_eq!((placed.len(), total.len()), (63, 63));
        assert!(
            placed.starts_with(&format!("{}_", "x".repeat(54))),
            "{placed}"
        );
        assert_ne!(placed, total);
        assert_eq!(
            renamed(Postgres, "orders_placed_idx", "orders", &long),
            placed
        );
        let wide = renamed(Mssql, "orders_placed_idx", "orders", &long);
        assert_eq!(wide, format!("{long}_placed_idx"));
        let accented = format!("a{}", "é".repeat(40));
        let cut = renamed(Postgres, "orders_idx", "orders", &accented);
        assert_eq!(cut.len(), 62, "{cut}");
        assert!(cut.starts_with(&accented[..53]), "{cut}");
    }

    #[test]
    fn a_target_whose_deletes_cascade_or_that_never_rolls_back_is_noted() {
        let source = table(vec![column("id", "int", false, None)]);
        let target = CopyTarget {
            details: source.clone(),
            effects: WriteEffects {
                cascades: vec!["shop.lines".into()],
                no_rollback: Some("MyISAM".into()),
            },
        };
        let plan_as = |mode| {
            let req = request(at("dbo", "t"), at("shop", "t"), Some(mode));
            plan_copy(Mssql, &source, Mysql, Some(&target), &req, false).notes
        };
        let cascades = CopyNote::DeleteCascades {
            tables: vec!["shop.lines".into()],
        };
        let kept = CopyNote::NotTransactional {
            engine: "MyISAM".into(),
        };
        assert_eq!(plan_as(CopyMode::Replace), [cascades.clone(), kept.clone()]);
        assert_eq!(plan_as(CopyMode::Append), [kept]);
        assert_eq!(
            plan_as(CopyMode::Create),
            [CopyNote::CreateNotTransactional]
        );
        assert_eq!(
            serde_json::to_value(cascades).unwrap(),
            json!({"kind": "deleteCascades", "tables": ["shop.lines"]})
        );
    }

    const SQLITE_SOURCE: [&str; 2] = [
        "CREATE TABLE parent (id INTEGER PRIMARY KEY, name VARCHAR(50) NOT NULL UNIQUE, \
         score INT DEFAULT 0, ref INT REFERENCES other (id))",
        "CREATE INDEX ix_parent_score ON parent (score)",
    ];

    #[tokio::test]
    async fn a_sqlite_copy_creates_the_planned_table_beside_its_source() {
        let (_dir, mut session) = seeded(&SQLITE_SOURCE).await;
        let parent = at("main", "parent");
        let source = session.describe_table(&parent).await.unwrap();
        let req = request(parent, at("main", "parent_copy"), None);
        let plan = plan_copy(Sqlite, &source, Sqlite, None, &req, true);
        assert_eq!(plan.refused, None);
        let fk = CopyNote::ForeignKeyNotCopied {
            columns: vec!["ref".into()],
            references: "other".into(),
        };
        assert_eq!(plan.notes, [fk]);
        restored(session.as_mut(), plan.create.unwrap()).await;
        let copy = session
            .describe_table(&at("main", "parent_copy"))
            .await
            .unwrap();
        let shape = |d: &TableDetails| {
            let columns = d
                .columns
                .iter()
                .map(|c| (c.name.clone(), c.type_name.clone(), c.nullable));
            columns.collect::<Vec<_>>()
        };
        assert_eq!(shape(&copy), shape(&source));
        assert_eq!(primary_key(&copy), ["id"]);
        assert_eq!(copy.columns[2].default.as_deref(), Some("0"));
        assert!(copy.constraints.iter().all(|c| c.kind != ForeignKey));
        let indexes: Vec<(&str, bool)> = copy
            .indexes
            .iter()
            .map(|i| (i.columns[0].as_str(), i.unique))
            .collect();
        assert_eq!(indexes, [("score", false), ("name", true)]);
        assert!(copy
            .indexes
            .iter()
            .any(|i| i.name == "parent_copy_ix_parent_score"));
    }

    #[tokio::test]
    async fn a_mapped_create_script_runs_on_sqlite() {
        let source = keyed_on(
            vec![
                column("code", "text", false, None),
                column("id", "uuid", true, None),
                column("at", "timestamp with time zone", true, Some("now()")),
                column("price", "numeric(10,2)", true, Some("0")),
                column("ok", "boolean", true, Some("true")),
                column("tags", "text[]", true, Some("'{}'::text[]")),
                column("raw", "bytea", true, None),
            ],
            &["code"],
        );
        let (_dir, mut session) = seeded(&[]).await;
        let req = request(at("public", "items"), at("main", "items"), None);
        let plan = plan_copy(Postgres, &source, Sqlite, None, &req, false);
        restored(session.as_mut(), plan.create.unwrap()).await;
        let made = session.describe_table(&at("main", "items")).await.unwrap();
        let types: Vec<&str> = made.columns.iter().map(|c| c.type_name.as_str()).collect();
        assert_eq!(
            types,
            [
                "TEXT",
                "UUID",
                "TIMESTAMPTZ",
                "NUMERIC(10,2)",
                "BOOLEAN",
                "TEXT",
                "BLOB"
            ]
        );
        assert_eq!(primary_key(&made), ["code"]);
        assert_eq!(made.columns[4].default.as_deref(), Some("1"));
        assert_eq!(made.columns[5].default.as_deref(), Some("'{}'"));
    }
}
