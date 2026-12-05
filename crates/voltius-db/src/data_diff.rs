use crate::browse::searchable;
use crate::describe::{ColumnDetail, ConstraintKind, TableDetails};
use crate::diff::{catalog_rows, folds, name_key, no_sql_reason, NoSqlReason, WHAT};
use crate::dump::{always_identity, check, computed, label, put, stopped, Counted, RowsScript};
use crate::edit::{invalid, is_text};
use crate::export::{
    is_money, read_column, string_literal, typed_literal, write_failed, ExportFormat, ExportWriter,
    EXPORT_BATCH_ROWS,
};
use crate::sql::{is_mysql, quote_ident};
use crate::{
    Canceller, Column, DbError, DbErrorKind, Engine, ExecOptions, ResultSink, Session, TableRef,
    Value,
};
use serde::{Deserialize, Serialize};
use std::borrow::Borrow;
use std::cmp::Ordering;
use std::fs::{File, OpenOptions};
use std::io::{self, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::atomic::{self, AtomicBool, AtomicU64};
use std::time::Instant;

const REPORT_EVERY: u64 = 2000;
const SAMPLE_ROWS: usize = 200;
// Past this the script is dropped rather than filling a phone's disk.
const SCRIPT_LIMIT_BYTES: u64 = 200 * 1024 * 1024;
// SQL Server runs a script batch by batch; one batch per statement would crawl.
const BATCH_STATEMENTS: usize = 500;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataDiffRequest {
    pub source: TableRef,
    pub target: TableRef,
    /// Source column names to compare; `None` compares every column on both sides.
    #[serde(default)]
    pub columns: Option<Vec<String>>,
    /// The script leaves the rows only in the target alone.
    #[serde(default)]
    pub skip_deletes: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataDiffProgress {
    pub compared: u64,
    pub inserts: u64,
    pub updates: u64,
    pub deletes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RowDiffKind {
    Insert,
    Update,
    Delete,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RowDifference {
    pub kind: RowDiffKind,
    pub key: Vec<Option<String>>,
    /// The changed columns of an update; every compared column of an insert or a delete.
    pub columns: Vec<String>,
    /// Values of `columns`, empty on the side without the row.
    pub source: Vec<Option<String>>,
    pub target: Vec<Option<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataDiffSummary {
    pub key: Vec<String>,
    pub columns: Vec<String>,
    pub skipped_columns: Vec<String>,
    /// Generated on either side, so neither compared nor set.
    pub generated_columns: Vec<String>,
    /// Compared, but the script never sets them: the target's identity columns.
    pub not_updatable_columns: Vec<String>,
    /// Columns on one side only, which the comparison and the script leave alone.
    pub unmatched_columns: Vec<String>,
    pub compared: u64,
    pub inserts: u64,
    pub updates: u64,
    pub deletes: u64,
    pub sample: Vec<RowDifference>,
    pub sql_available: bool,
    pub reason: Option<NoSqlReason>,
    pub script_bytes: Option<u64>,
    /// The script passed its size cap and was dropped; the counts and sample still hold.
    pub script_too_large: bool,
    /// Tables a DELETE on the target also deletes from (ON DELETE CASCADE).
    pub cascades: Vec<String>,
    pub deletes_skipped: bool,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Mapped {
    source: String,
    target: String,
    source_type: String,
    target_type: String,
    numeric: bool,
    updatable: bool,
    /// The target's column is PostgreSQL money.
    money: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum KeyOrder {
    Number,
    Text,
}

struct Plan {
    key: Vec<Mapped>,
    orders: Vec<KeyOrder>,
    compared: Vec<Mapped>,
    common: Vec<Mapped>,
    skipped: Vec<String>,
    generated: Vec<String>,
    unmatched: Vec<String>,
}

fn primary_key(details: &TableDetails) -> Vec<String> {
    let mut constraints = details.constraints.iter();
    match constraints.find(|c| c.kind == ConstraintKind::PrimaryKey) {
        Some(key) if !key.columns.is_empty() => key.columns.clone(),
        _ => {
            let flagged = details.columns.iter().filter(|c| c.primary_key);
            flagged.map(|c| c.name.clone()).collect()
        }
    }
}

fn keyless(table: &TableRef) -> DbError {
    let message = format!(
        "{} has no primary key, so its rows can't be matched",
        label(table)
    );
    invalid(message)
}

// The type's name without its arguments or schema, as `is_text` and friends spell it.
fn bare_type(type_name: &str) -> String {
    let ty = type_name.trim().to_ascii_lowercase();
    let base = ty.split('(').next().unwrap_or_default().trim();
    base.rsplit('.').next().unwrap_or_default().to_owned()
}

fn numeric(type_name: &str) -> bool {
    let ty = bare_type(type_name);
    matches!(
        ty.split(' ').next().unwrap_or_default(),
        "tinyint"
            | "smallint"
            | "mediumint"
            | "int"
            | "integer"
            | "bigint"
            | "int2"
            | "int4"
            | "int8"
            | "serial"
            | "smallserial"
            | "bigserial"
            | "decimal"
            | "numeric"
            | "dec"
            | "fixed"
            | "number"
            | "money"
            | "smallmoney"
            | "year"
            | "real"
            | "float"
            | "float4"
            | "float8"
            | "double"
    )
}

fn text_comparable(engine: Engine, type_name: &str) -> bool {
    let ty = bare_type(type_name);
    let spatial = if is_mysql(engine) {
        matches!(
            ty.as_str(),
            "geometry"
                | "point"
                | "linestring"
                | "polygon"
                | "multipoint"
                | "multilinestring"
                | "multipolygon"
                | "geometrycollection"
                | "geomcollection"
        )
    } else {
        matches!(ty.as_str(), "geometry" | "geography")
    };
    searchable(engine, &ty) && ty != "xml" && !spatial
}

impl Plan {
    fn new(
        engines: (Engine, Engine),
        req: &DataDiffRequest,
        wanted: &TableDetails,
        current: &TableDetails,
    ) -> Result<Self, DbError> {
        let (se, te) = engines;
        let fold = folds(se, te);
        let named = |name: &str| name_key(fold, name);
        let same = |a: &str, b: &str| named(a) == named(b);
        let pairs: Vec<(&ColumnDetail, &ColumnDetail)> = wanted
            .columns
            .iter()
            .filter_map(|s| {
                let found = current.columns.iter().find(|t| same(&t.name, &s.name));
                found.map(|t| (s, t))
            })
            .collect();
        let pair = |name: &str| pairs.iter().find(|(s, _)| same(&s.name, name));
        let mapped = |(s, t): &(&ColumnDetail, &ColumnDetail)| Mapped {
            source: s.name.clone(),
            target: t.name.clone(),
            source_type: s.type_name.clone(),
            target_type: t.type_name.clone(),
            numeric: numeric(&s.type_name) || numeric(&t.type_name),
            updatable: !always_identity(te, t),
            money: is_money(te, &t.type_name),
        };

        let (source_key, target_key) = (primary_key(wanted), primary_key(current));
        for (key, table) in [(&source_key, &req.source), (&target_key, &req.target)] {
            if key.is_empty() {
                return Err(keyless(table));
            }
        }
        let matched = source_key.len() == target_key.len()
            && source_key
                .iter()
                .all(|k| target_key.iter().any(|t| same(t, k)));
        if !matched {
            let message = format!(
                "The primary keys differ: ({}) on {} and ({}) on {}",
                source_key.join(", "),
                label(&req.source),
                target_key.join(", "),
                label(&req.target)
            );
            return Err(invalid(message));
        }
        let mut key = Vec::new();
        for name in &source_key {
            let found =
                pair(name).ok_or_else(|| invalid(format!("Key column {name} is missing")))?;
            key.push(mapped(found));
        }
        let orders = key
            .iter()
            .map(|m| {
                if m.numeric {
                    KeyOrder::Number
                } else {
                    KeyOrder::Text
                }
            })
            .collect();

        if let Some(asked) = &req.columns {
            if let Some(missing) = asked.iter().find(|n| pair(n).is_none()) {
                return Err(invalid(format!("Column {missing} is not on both sides")));
            }
        }
        let asked = |name: &str| {
            let list = req.columns.as_ref();
            list.is_none_or(|list| list.iter().any(|n| same(n, name)))
        };
        let in_key = |name: &str| source_key.iter().any(|k| same(k, name));
        let (mut compared, mut skipped, mut generated) = (Vec::new(), Vec::new(), Vec::new());
        for found in pairs
            .iter()
            .filter(|(s, _)| !in_key(&s.name) && asked(&s.name))
        {
            let (s, t) = *found;
            if computed(se, s) || computed(te, t) {
                generated.push(s.name.clone());
            } else if text_comparable(se, &s.type_name) && text_comparable(te, &t.type_name) {
                compared.push(mapped(found));
            } else {
                skipped.push(s.name.clone());
            }
        }
        let lone_source = wanted.columns.iter().filter(|s| pair(&s.name).is_none());
        let lone_target = current
            .columns
            .iter()
            .filter(|t| !pairs.iter().any(|(_, p)| p.name == t.name));
        let unmatched = lone_source.chain(lone_target).map(|c| c.name.clone());
        Ok(Plan {
            key,
            orders,
            compared,
            common: pairs.iter().map(mapped).collect(),
            skipped,
            generated,
            unmatched: unmatched.collect(),
        })
    }

    fn source_of(&self, target: &str) -> Option<&str> {
        let found = self.common.iter().find(|m| m.target == target);
        found.map(|m| m.source.as_str())
    }

    fn key_of(&self, source: bool) -> Vec<(&str, &str)> {
        self.key.iter().map(|m| end(m, source)).collect()
    }

    fn selected(&self, source: bool, inserted: Vec<&str>) -> Selected {
        let key = self.key.iter().map(|m| end(m, source).0).collect();
        let compared = self.compared.iter().map(|m| end(m, source).0).collect();
        Selected::new(key, compared, inserted)
    }
}

/// One side's name and type of a mapped column.
fn end(column: &Mapped, source: bool) -> (&str, &str) {
    if source {
        (column.source.as_str(), column.source_type.as_str())
    } else {
        (column.target.as_str(), column.target_type.as_str())
    }
}

// A decimal's sign, integer digits without leading zeros and fraction without trailing zeros.
fn number(text: &str) -> Option<(bool, &str, &str)> {
    let (negative, digits) = match text.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, text.strip_prefix('+').unwrap_or(text)),
    };
    let (whole, fraction) = digits.split_once('.').unwrap_or((digits, ""));
    let decimal = |part: &str| part.bytes().all(|b| b.is_ascii_digit());
    if (whole.is_empty() && fraction.is_empty()) || !decimal(whole) || !decimal(fraction) {
        return None;
    }
    let (whole, fraction) = (
        whole.trim_start_matches('0'),
        fraction.trim_end_matches('0'),
    );
    let zero = whole.is_empty() && fraction.is_empty();
    Some((negative && !zero, whole, fraction))
}

fn by_number(a: (bool, &str, &str), b: (bool, &str, &str)) -> Ordering {
    let magnitude = a.1.len().cmp(&b.1.len());
    let magnitude = magnitude
        .then_with(|| a.1.cmp(b.1))
        .then_with(|| a.2.cmp(b.2));
    match (a.0, b.0) {
        (false, false) => magnitude,
        (true, true) => magnitude.reverse(),
        (true, false) => Ordering::Less,
        (false, true) => Ordering::Greater,
    }
}

// NULL, then numbers, then text, then bytes: SQLite's order, and a superset of the others'.
fn rank(order: KeyOrder, value: &Value, text: &str) -> u8 {
    match value {
        Value::Null => 0,
        Value::Int(_) | Value::Float(_) => 1,
        Value::Bytes { .. } => 3,
        _ if order == KeyOrder::Number && number(text).is_some() => 1,
        _ => 2,
    }
}

fn compare_part(order: KeyOrder, a: &Value, b: &Value) -> Ordering {
    let (ta, tb) = (a.text(), b.text());
    let (ra, rb) = (rank(order, a, &ta), rank(order, b, &tb));
    ra.cmp(&rb)
        .then_with(|| match (ra, number(&ta), number(&tb)) {
            (1, Some(x), Some(y)) => by_number(x, y),
            _ => ta.cmp(&tb),
        })
}

fn compare_keys<A: Borrow<Value>, B: Borrow<Value>>(
    orders: &[KeyOrder],
    a: &[A],
    b: &[B],
) -> Ordering {
    let parts = orders.iter().zip(a.iter().zip(b));
    for (&order, (x, y)) in parts {
        let found = compare_part(
            order,
            <A as Borrow<Value>>::borrow(x),
            <B as Borrow<Value>>::borrow(y),
        );
        if found != Ordering::Equal {
            return found;
        }
    }
    Ordering::Equal
}

// Numeric columns match by value, so `1.50` and `1.500` are the same; NULL never matches ''.
fn same_value(numeric: bool, a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Null, Value::Null) => true,
        (Value::Null, _) | (_, Value::Null) => false,
        (Value::Text(x), Value::Text(y)) if x == y => true,
        (Value::Int(x), Value::Int(y)) => x == y,
        _ => {
            let (x, y) = (a.text(), b.text());
            match (numeric, number(&x), number(&y)) {
                (true, Some(p), Some(q)) => by_number(p, q) == Ordering::Equal,
                _ => x == y,
            }
        }
    }
}

fn cell(value: &Value) -> Option<String> {
    match value {
        Value::Null => None,
        other => Some(other.text()),
    }
}

fn texts(values: &[&Value]) -> Vec<Option<String>> {
    values.iter().map(|&v| cell(v)).collect()
}

fn cells<'r>(row: &'r [Value], at: &[usize]) -> Vec<&'r Value> {
    at.iter().map(|&i| &row[i]).collect()
}

fn sources<'m>(columns: impl Iterator<Item = &'m Mapped>) -> Vec<String> {
    columns.map(|m| m.source.clone()).collect()
}

fn lone(kind: RowDiffKind, key: &[&Value], values: &[&Value], columns: &[Mapped]) -> RowDifference {
    let (source, target) = match kind {
        RowDiffKind::Insert => (texts(values), Vec::new()),
        _ => (Vec::new(), texts(values)),
    };
    RowDifference {
        kind,
        key: texts(key),
        columns: sources(columns.iter()),
        source,
        target,
    }
}

fn out_of_order(table: &TableRef) -> DbError {
    let message = format!(
        "The rows of {} don't come back in key order, so they can't be matched",
        label(table)
    );
    invalid(message)
}

/// The columns one side reads, each once, and where the key, compared and inserted ones are.
#[derive(Default)]
struct Selected {
    names: Vec<String>,
    key: Vec<usize>,
    compared: Vec<usize>,
    inserted: Vec<usize>,
}

impl Selected {
    fn new(key: Vec<&str>, compared: Vec<&str>, inserted: Vec<&str>) -> Self {
        let mut selected = Selected::default();
        let mut at = |name: &str| match selected.names.iter().position(|n| n == name) {
            Some(i) => i,
            None => {
                selected.names.push(name.to_owned());
                selected.names.len() - 1
            }
        };
        let key: Vec<usize> = key.into_iter().map(&mut at).collect();
        let compared: Vec<usize> = compared.into_iter().map(&mut at).collect();
        let inserted: Vec<usize> = inserted.into_iter().map(&mut at).collect();
        Selected {
            key,
            compared,
            inserted,
            ..selected
        }
    }
}

// Both sides sort keys by code point, the order the merge compares them in.
fn key_order(engine: Engine, name: &str, type_name: &str, binary: bool) -> String {
    let col = quote_ident(engine, name);
    let ty = bare_type(type_name);
    match engine {
        Engine::Sqlite => format!("{col} COLLATE BINARY"),
        Engine::Mssql if ty == "uniqueidentifier" => {
            format!("UPPER(CAST({col} AS char(36))) COLLATE Latin1_General_BIN2")
        }
        Engine::Postgres if ty == "citext" => format!("CAST({col} AS text) COLLATE \"C\""),
        _ if binary || !is_text(engine, &ty) => col,
        Engine::Postgres => format!("{col} COLLATE \"C\""),
        Engine::Mysql | Engine::Mariadb => format!("CAST(CONVERT({col} USING utf8mb4) AS BINARY)"),
        Engine::Mssql => format!("CAST({col} AS nvarchar(4000)) COLLATE Latin1_General_BIN2"),
    }
}

fn collations_sql(engine: Engine, table: &TableRef) -> Option<String> {
    let literal = |text: &str| string_literal(engine, text);
    Some(match engine {
        // ICU never sorts by code point; the builtin provider always does (datlocprovider: PG 15+).
        Engine::Postgres => format!(
            "SELECT a.attname, CASE p.provider WHEN 'i' THEN '' WHEN 'b' THEN 'C' ELSE p.name END \
             FROM pg_catalog.pg_attribute a \
             LEFT JOIN pg_catalog.pg_collation co ON co.oid = a.attcollation \
             CROSS JOIN LATERAL (SELECT \
             CASE WHEN co.oid IS NULL OR co.collname = 'default' THEN d.datcollate::text \
             ELSE co.collname::text END AS name, \
             CASE WHEN co.oid IS NULL OR co.collname = 'default' \
             THEN COALESCE(to_jsonb(d) ->> 'datlocprovider', 'c') \
             ELSE co.collprovider::text END AS provider \
             FROM pg_catalog.pg_database d WHERE d.datname = current_database()) p \
             WHERE a.attrelid = to_regclass({}) AND a.attnum > 0",
            literal(&table.quoted(engine))
        ),
        Engine::Mysql | Engine::Mariadb => format!(
            "SELECT COLUMN_NAME, COLLATION_NAME FROM information_schema.COLUMNS \
             WHERE TABLE_SCHEMA = {} AND TABLE_NAME = {}",
            literal(&table.schema),
            literal(&table.table)
        ),
        Engine::Mssql => format!(
            "SELECT c.name, c.collation_name FROM sys.columns c \
             WHERE c.object_id = OBJECT_ID({})",
            literal(&table.quoted(engine))
        ),
        Engine::Sqlite => return None,
    })
}

// A collation already in code point order needs no wrapper, so the key's index orders the read.
fn binary_collation(engine: Engine, type_name: &str, collation: &str) -> bool {
    match engine {
        Engine::Postgres => {
            matches!(collation, "C" | "POSIX" | "ucs_basic") || collation.starts_with("C.")
        }
        // Plain `_bin` collations pad with spaces, so 'a\t' sorts before 'a'.
        Engine::Mysql | Engine::Mariadb => {
            let unicode = collation.starts_with("utf8") || collation.starts_with("ascii");
            let no_pad = collation.ends_with("_0900_bin") || collation.ends_with("_nopad_bin");
            let indexed = matches!(bare_type(type_name).as_str(), "enum" | "set");
            unicode && no_pad && !indexed
        }
        Engine::Mssql => {
            let wide = bare_type(type_name).starts_with('n') || collation.contains("UTF8");
            collation.contains("_BIN2") && wide
        }
        Engine::Sqlite => false,
    }
}

async fn ordering(
    session: &mut dyn Session,
    table: &TableRef,
    key: &[(&str, &str)],
    cancel: &AtomicBool,
) -> Result<Vec<String>, DbError> {
    let engine = session.engine();
    let rows = match collations_sql(engine, table) {
        Some(sql) => catalog_rows(session, &sql, cancel).await?,
        None => Vec::new(),
    };
    check(cancel, WHAT)?;
    let collation = |name: &str| {
        let row = rows
            .iter()
            .find(|r| matches!(r.first(), Some(Value::Text(n)) if n == name));
        match row.and_then(|r| r.get(1)) {
            Some(Value::Text(c)) => c.clone(),
            _ => String::new(),
        }
    };
    let order = |&(name, ty): &(&str, &str)| {
        let binary = binary_collation(engine, ty, &collation(name));
        key_order(engine, name, ty, binary)
    };
    Ok(key.iter().map(order).collect())
}

fn money_in(engine: Engine, details: &TableDetails) -> impl Fn(&str) -> bool + '_ {
    move |name| {
        let mut columns = details.columns.iter();
        columns.any(|c| c.name == name && is_money(engine, &c.type_name))
    }
}

/// Reads `names`, money as numeric, in `order`; no order reads them as the table keeps them.
pub(crate) fn read_sql(
    engine: Engine,
    table: &TableRef,
    names: &[String],
    money: impl Fn(&str) -> bool,
    order: &[String],
) -> String {
    let read: Vec<String> = names
        .iter()
        .map(|n| read_column(engine, n, money(n)))
        .collect();
    let ordered = if order.is_empty() {
        String::new()
    } else {
        format!(" ORDER BY {}", order.join(", "))
    };
    format!(
        "SELECT {} FROM {}{ordered}",
        read.join(", "),
        table.quoted(engine)
    )
}

fn cascades_sql(engine: Engine, table: &TableRef) -> String {
    let literal = |text: &str| string_literal(engine, text);
    match engine {
        Engine::Postgres => format!(
            "SELECT DISTINCT n.nspname, c.relname FROM pg_catalog.pg_constraint con \
             JOIN pg_catalog.pg_class c ON c.oid = con.conrelid \
             JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
             WHERE con.contype = 'f' AND con.confdeltype = 'c' \
             AND con.confrelid = to_regclass({})",
            literal(&table.quoted(engine))
        ),
        Engine::Mysql | Engine::Mariadb => format!(
            "SELECT DISTINCT CONSTRAINT_SCHEMA, TABLE_NAME \
             FROM information_schema.REFERENTIAL_CONSTRAINTS \
             WHERE UNIQUE_CONSTRAINT_SCHEMA = {} AND REFERENCED_TABLE_NAME = {} \
             AND DELETE_RULE = 'CASCADE'",
            literal(&table.schema),
            literal(&table.table)
        ),
        Engine::Mssql => format!(
            "SELECT DISTINCT OBJECT_SCHEMA_NAME(fk.parent_object_id), \
             OBJECT_NAME(fk.parent_object_id) FROM sys.foreign_keys fk \
             WHERE fk.referenced_object_id = OBJECT_ID({}) AND fk.delete_referential_action = 1",
            literal(&table.quoted(engine))
        ),
        Engine::Sqlite => format!(
            "SELECT DISTINCT 'main', m.name FROM sqlite_master m \
             JOIN pragma_foreign_key_list(m.name) f \
             WHERE m.type = 'table' AND f.\"table\" = {} COLLATE NOCASE \
             AND f.on_delete = 'CASCADE'",
            literal(&table.table)
        ),
    }
}

pub(crate) async fn cascades(
    session: &mut dyn Session,
    table: &TableRef,
    cancel: &AtomicBool,
) -> Result<Vec<String>, DbError> {
    let engine = session.engine();
    let rows = catalog_rows(session, &cascades_sql(engine, table), cancel).await?;
    let named = rows.into_iter().filter_map(|row| {
        let [schema, name] = <[Value; 2]>::try_from(row).ok()?;
        let table = TableRef {
            schema: schema.text(),
            table: name.text(),
            qualify: engine != Engine::Sqlite,
        };
        Some(label(&table))
    });
    Ok(named.collect())
}

fn write_value(out: &mut impl Write, value: &Value) -> io::Result<()> {
    let (tag, body): (u8, Vec<u8>) = match value {
        Value::Null => (0, Vec::new()),
        Value::Bool(b) => (1, vec![u8::from(*b)]),
        Value::Int(i) => (2, i.to_le_bytes().to_vec()),
        Value::Float(f) => (3, f.to_le_bytes().to_vec()),
        Value::Text(s) | Value::TextPreview { text: s, .. } => (4, s.as_bytes().to_vec()),
        Value::Bytes { data, .. } => (5, data.clone()),
    };
    out.write_all(&[tag])?;
    out.write_all(&(body.len() as u64).to_le_bytes())?;
    out.write_all(&body)
}

fn read_value(input: &mut impl Read) -> io::Result<Value> {
    let mut tag = [0u8; 1];
    input.read_exact(&mut tag)?;
    let mut len = [0u8; 8];
    input.read_exact(&mut len)?;
    let mut body = vec![0u8; u64::from_le_bytes(len) as usize];
    input.read_exact(&mut body)?;
    let word = |body: &[u8]| <[u8; 8]>::try_from(body).unwrap_or_default();
    Ok(match tag[0] {
        0 => Value::Null,
        1 => Value::Bool(body.first() == Some(&1)),
        2 => Value::Int(i64::from_le_bytes(word(&body))),
        3 => Value::Float(f64::from_le_bytes(word(&body))),
        4 => Value::Text(String::from_utf8(body).map_err(io::Error::other)?),
        _ => Value::Bytes {
            len: body.len(),
            data: body,
        },
    })
}

pub(crate) fn write_row(out: &mut impl Write, row: &[Value]) -> io::Result<()> {
    row.iter().try_for_each(|value| write_value(out, value))
}

pub(crate) fn read_row(input: &mut impl Read, width: usize) -> io::Result<Option<Vec<Value>>> {
    let mut row = Vec::with_capacity(width);
    for i in 0..width {
        match read_value(input) {
            Err(e) if i == 0 && e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
            value => row.push(value?),
        }
    }
    Ok(Some(row))
}

pub(crate) fn spool_failed(e: io::Error) -> DbError {
    let message = format!("Cannot read back the scratch file: {e}");
    DbError::new(DbErrorKind::Other, message)
}

/// Stops a read from inside its sink: the first failure wins and interrupts the query.
struct Halt<'c> {
    cancel: &'c AtomicBool,
    what: &'static str,
    stop: Option<Canceller>,
    failed: Option<DbError>,
}

impl<'c> Halt<'c> {
    fn new(cancel: &'c AtomicBool, what: &'static str, stop: Canceller) -> Self {
        Self {
            cancel,
            what,
            stop: Some(stop),
            failed: None,
        }
    }

    fn fail(&mut self, e: DbError) {
        if self.failed.is_none() {
            self.failed = Some(e);
        }
        if let Some(stop) = self.stop.take() {
            tokio::spawn(async move { stop.cancel().await });
        }
    }

    fn going(&mut self) -> bool {
        if let Err(e) = check(self.cancel, self.what) {
            self.fail(e);
        }
        self.failed.is_none()
    }

    fn settle<T>(&mut self, ran: Result<T, DbError>) -> Result<(), DbError> {
        if let Some(e) = self.failed.take() {
            return Err(e);
        }
        ran.map(|_| ())
            .map_err(|e| stopped(self.cancel, self.what, e))
    }
}

/// Keeps one side's keys strictly ascending; a database that sorts otherwise can't be merged.
struct Ascending<'p> {
    orders: &'p [KeyOrder],
    last: Option<Vec<Value>>,
}

impl<'p> Ascending<'p> {
    fn new(orders: &'p [KeyOrder]) -> Self {
        Self { orders, last: None }
    }

    fn admit(&mut self, key: Vec<&Value>) -> bool {
        if let Some(last) = &self.last {
            if compare_keys(self.orders, last.as_slice(), key.as_slice()) != Ordering::Less {
                return false;
            }
        }
        self.last = Some(key.into_iter().cloned().collect());
        true
    }
}

/// Writes rows as they are read to a scratch file, each once `admit` lets it through.
struct Spooling<'p, A> {
    admit: A,
    out: Counted<BufWriter<File>>,
    halt: Halt<'p>,
}

impl<A: FnMut(&[Value], u64) -> Result<(), DbError> + Send> ResultSink for Spooling<'_, A> {
    fn begin_result(&mut self, _: Vec<Column>) {}

    fn rows(&mut self, rows: Vec<Vec<Value>>) {
        for row in rows {
            if !self.halt.going() {
                return;
            }
            let admitted = (self.admit)(&row, self.out.bytes);
            let written =
                admitted.and_then(|()| write_row(&mut self.out, &row).map_err(write_failed));
            if let Err(e) = written {
                self.halt.fail(e);
                return;
            }
        }
    }
}

/// Spools the rows `sql` reads; `admit` sees each row and the bytes spooled before it.
/// Returns the spool and its size in bytes.
pub(crate) async fn spool_rows(
    session: &mut dyn Session,
    sql: &str,
    what: &'static str,
    cancel: &AtomicBool,
    admit: impl FnMut(&[Value], u64) -> Result<(), DbError> + Send,
) -> Result<(Spool, u64), DbError> {
    let spool = Spool::new()?;
    let mut spooling = Spooling {
        admit,
        out: Counted::new(spool.writer()?),
        halt: Halt::new(cancel, what, session.canceller()),
    };
    let ran = session.execute(sql, &read_options(), &mut spooling).await;
    spooling.halt.settle(ran)?;
    spooling.out.flush().map_err(write_failed)?;
    Ok((spool, spooling.out.bytes))
}

#[derive(Default)]
struct Tally {
    counts: DataDiffProgress,
    sample: Vec<RowDifference>,
}

impl Tally {
    fn add(&mut self, kind: RowDiffKind, difference: impl FnOnce() -> RowDifference) {
        let count = match kind {
            RowDiffKind::Insert => &mut self.counts.inserts,
            RowDiffKind::Update => &mut self.counts.updates,
            RowDiffKind::Delete => &mut self.counts.deletes,
        };
        *count += 1;
        if self.sample.len() < SAMPLE_ROWS {
            self.sample.push(difference());
        }
    }
}

/// A file in the scratch directory holding rows or a part of the script until the end.
pub(crate) struct Spool {
    path: PathBuf,
    file: File,
}

impl Spool {
    pub(crate) fn new() -> Result<Self, DbError> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let n = NEXT.fetch_add(1, atomic::Ordering::Relaxed);
        let dir = crate::scratch_dir().join(crate::SCRATCH_AREA);
        std::fs::create_dir_all(&dir).map_err(write_failed)?;
        let path = dir.join(format!("{}-{n}.tmp", std::process::id()));
        let mut options = OpenOptions::new();
        options.read(true).write(true).create(true).truncate(true);
        let file = options.open(&path).map_err(write_failed)?;
        Ok(Self { path, file })
    }

    // The clones share the file position, so reading back starts where `rewind` put it.
    pub(crate) fn writer(&self) -> Result<BufWriter<File>, DbError> {
        let file = self.file.try_clone().map_err(write_failed)?;
        Ok(BufWriter::new(file))
    }

    pub(crate) fn reader(&mut self) -> Result<BufReader<File>, DbError> {
        self.file.seek(SeekFrom::Start(0)).map_err(spool_failed)?;
        let file = self.file.try_clone().map_err(spool_failed)?;
        Ok(BufReader::new(file))
    }

    fn copy_into(&mut self, out: &mut impl Write) -> Result<(), DbError> {
        io::copy(&mut self.reader()?, out).map_err(write_failed)?;
        Ok(())
    }
}

impl Drop for Spool {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

struct Batched {
    engine: Engine,
    open: usize,
}

impl Batched {
    fn new(engine: Engine) -> Self {
        Self { engine, open: 0 }
    }

    fn put(&mut self, out: &mut impl Write, sql: &str) -> Result<(), DbError> {
        self.open += 1;
        let go = self.engine == Engine::Mssql && self.open == BATCH_STATEMENTS;
        if go {
            self.open = 0;
        }
        let end = if go { ";\nGO\n" } else { ";\n" };
        put(out, &format!("{sql}{end}"))
    }

    fn close(&mut self, out: &mut impl Write) -> Result<(), DbError> {
        if self.engine == Engine::Mssql && self.open > 0 {
            self.open = 0;
            put(out, "GO\n")?;
        }
        Ok(())
    }
}

// Identity columns compare, but the target refuses a new value for them.
fn settable<'p, 'v>(
    compared: &'p [Mapped],
    changed: &[usize],
    wanted: &[&'v Value],
) -> Vec<(&'p Mapped, &'v Value)> {
    let open = changed.iter().filter(|&&i| compared[i].updatable);
    open.map(|&i| (&compared[i], wanted[i])).collect()
}

fn assignment(engine: Engine, column: &Mapped, value: &Value) -> String {
    let name = quote_ident(engine, &column.target);
    format!("{name} = {}", typed_literal(engine, value, column.money))
}

fn matching(engine: Engine, key: &[Mapped], values: &[&Value]) -> String {
    let parts = key.iter().zip(values).map(|(column, &value)| match value {
        Value::Null => format!("{} IS NULL", quote_ident(engine, &column.target)),
        value => assignment(engine, column, value),
    });
    parts.collect::<Vec<_>>().join(" AND ")
}

/// The alignment script: deletes, updates, then inserts, so a freed unique value can be reused.
struct Script<'d, W: Write> {
    out: Counted<W>,
    engine: Engine,
    rows: RowsScript<'d>,
    deletes: Batched,
    updates: Batched,
    update_lines: Counted<BufWriter<File>>,
    inserts: ExportWriter<Counted<BufWriter<File>>, fn(u64)>,
    inserted: bool,
    skip_deletes: bool,
    limit: u64,
    full: bool,
    update_spool: Spool,
    insert_spool: Spool,
}

impl<'d, W: Write> Script<'d, W> {
    fn new(
        out: W,
        engine: Engine,
        table: &TableRef,
        details: &'d TableDetails,
        written: impl Fn(&ColumnDetail) -> bool,
        skip_deletes: bool,
        limit: u64,
    ) -> Result<Self, DbError> {
        let rows = RowsScript::new(engine, table, details, written);
        let (update_spool, insert_spool) = (Spool::new()?, Spool::new()?);
        let ignore: fn(u64) = |_| {};
        let target = rows.target.clone();
        let mut inserts = ExportWriter::selected(
            Counted::new(insert_spool.writer()?),
            ExportFormat::Sql,
            engine,
            target,
            &rows.selection,
            ignore,
        );
        let columns = rows.selection.columns.iter().map(|name| Column {
            name: name.clone(),
            type_name: String::new(),
        });
        inserts.begin_result(columns.collect());
        Ok(Self {
            out: Counted::new(out),
            engine,
            rows,
            deletes: Batched::new(engine),
            updates: Batched::new(engine),
            update_lines: Counted::new(update_spool.writer()?),
            inserts,
            inserted: false,
            skip_deletes,
            limit,
            full: false,
            update_spool,
            insert_spool,
        })
    }

    fn room(&mut self) -> bool {
        let written = self.out.bytes + self.update_lines.bytes + self.inserts.out().bytes;
        self.full |= written > self.limit;
        !self.full
    }

    fn delete(&mut self, key: &[Mapped], values: &[&Value]) -> Result<(), DbError> {
        if self.skip_deletes || !self.room() {
            return Ok(());
        }
        let found = matching(self.engine, key, values);
        let sql = format!("DELETE FROM {} WHERE {found}", self.rows.target);
        self.deletes.put(&mut self.out, &sql)
    }

    fn update(
        &mut self,
        key: &[Mapped],
        values: &[&Value],
        sets: &[(&Mapped, &Value)],
    ) -> Result<(), DbError> {
        if !self.room() {
            return Ok(());
        }
        let engine = self.engine;
        let sets: Vec<String> = sets
            .iter()
            .map(|&(column, value)| assignment(engine, column, value))
            .collect();
        let sql = format!(
            "UPDATE {} SET {} WHERE {}",
            self.rows.target,
            sets.join(", "),
            matching(engine, key, values)
        );
        self.updates.put(&mut self.update_lines, &sql)
    }

    fn insert(&mut self, values: Vec<Value>) {
        if self.room() {
            self.inserted = true;
            self.inserts.rows(vec![values]);
        }
    }

    /// The script's size, or `None` when it passed the cap and was dropped.
    fn finish(self) -> Result<Option<u64>, DbError> {
        let Script {
            mut out,
            rows,
            mut deletes,
            mut updates,
            mut update_lines,
            inserts,
            inserted,
            full,
            mut update_spool,
            mut insert_spool,
            ..
        } = self;
        if full {
            return Ok(None);
        }
        deletes.close(&mut out)?;
        updates.close(&mut update_lines)?;
        update_lines.flush().map_err(write_failed)?;
        drop(update_lines);
        update_spool.copy_into(&mut out)?;
        inserts.finish().map_err(write_failed)?;
        if inserted {
            put(&mut out, &rows.head())?;
            insert_spool.copy_into(&mut out)?;
            put(&mut out, &rows.tail())?;
        }
        out.flush().map_err(write_failed)?;
        Ok(Some(out.bytes))
    }
}

/// Reads the target's rows in key order and merges each against the spooled source rows.
struct Merging<'p, W: Write, P> {
    plan: &'p Plan,
    from: &'p Selected,
    to: &'p Selected,
    source: BufReader<File>,
    current: Option<Vec<Value>>,
    order: Ascending<'p>,
    tally: Tally,
    script: Option<Script<'p, W>>,
    halt: Halt<'p>,
    table: &'p TableRef,
    progress: P,
    every: u64,
}

impl<W: Write, P: FnMut(DataDiffProgress)> Merging<'_, W, P> {
    fn advance(&mut self) -> Result<(), DbError> {
        let width = self.from.names.len();
        self.current = read_row(&mut self.source, width).map_err(spool_failed)?;
        Ok(())
    }

    fn tick(&mut self) {
        self.tally.counts.compared += 1;
        if self.tally.counts.compared.is_multiple_of(self.every) {
            (self.progress)(self.tally.counts);
        }
    }

    fn only_source(&mut self) -> Result<(), DbError> {
        check(self.halt.cancel, WHAT)?;
        let (plan, from) = (self.plan, self.from);
        if let Some(row) = self.current.take() {
            let (key, values) = (cells(&row, &from.key), cells(&row, &from.compared));
            let kind = RowDiffKind::Insert;
            self.tally
                .add(kind, || lone(kind, &key, &values, &plan.compared));
            if let Some(script) = &mut self.script {
                script.insert(cells(&row, &from.inserted).into_iter().cloned().collect());
            }
            self.tick();
        }
        self.advance()
    }

    fn only_target(&mut self, row: &[Value]) -> Result<(), DbError> {
        let (plan, to) = (self.plan, self.to);
        let (key, values) = (cells(row, &to.key), cells(row, &to.compared));
        let kind = RowDiffKind::Delete;
        self.tally
            .add(kind, || lone(kind, &key, &values, &plan.compared));
        if let Some(script) = &mut self.script {
            script.delete(&plan.key, &key)?;
        }
        self.tick();
        Ok(())
    }

    fn both(&mut self, row: &[Value]) -> Result<(), DbError> {
        let (plan, from, to) = (self.plan, self.from, self.to);
        let Some(source) = self.current.take() else {
            return Ok(());
        };
        let (wanted, found) = (cells(&source, &from.compared), cells(row, &to.compared));
        let compared = &plan.compared;
        let changed: Vec<usize> = (0..compared.len())
            .filter(|&i| !same_value(compared[i].numeric, wanted[i], found[i]))
            .collect();
        if !changed.is_empty() {
            let pick =
                |side: &[&Value]| texts(&changed.iter().map(|&i| side[i]).collect::<Vec<_>>());
            self.tally.add(RowDiffKind::Update, || RowDifference {
                kind: RowDiffKind::Update,
                key: texts(&cells(&source, &from.key)),
                columns: sources(changed.iter().map(|&i| &compared[i])),
                source: pick(&wanted),
                target: pick(&found),
            });
            let sets = settable(compared, &changed, &wanted);
            if let (Some(script), false) = (&mut self.script, sets.is_empty()) {
                script.update(&plan.key, &cells(row, &to.key), &sets)?;
            }
        }
        self.tick();
        self.advance()
    }

    fn merge(&mut self, row: Vec<Value>) -> Result<(), DbError> {
        let (from, to) = (self.from, self.to);
        if !self.order.admit(cells(&row, &to.key)) {
            return Err(out_of_order(self.table));
        }
        loop {
            let step = match &self.current {
                None => Ordering::Greater,
                Some(source) => {
                    let (wanted, found) = (cells(source, &from.key), cells(&row, &to.key));
                    compare_keys(self.order.orders, wanted.as_slice(), found.as_slice())
                }
            };
            match step {
                Ordering::Less => self.only_source()?,
                Ordering::Equal => return self.both(&row),
                Ordering::Greater => return self.only_target(&row),
            }
        }
    }

    /// The tally, and the script's outcome when one was written.
    fn finish(mut self) -> Result<(Tally, Option<Option<u64>>), DbError> {
        while self.current.is_some() {
            self.only_source()?;
        }
        (self.progress)(self.tally.counts);
        let script = self.script.map(Script::finish).transpose()?;
        Ok((self.tally, script))
    }
}

impl<W: Write + Send, P: FnMut(DataDiffProgress) + Send> ResultSink for Merging<'_, W, P> {
    fn begin_result(&mut self, _: Vec<Column>) {}

    fn rows(&mut self, rows: Vec<Vec<Value>>) {
        for row in rows {
            if !self.halt.going() {
                return;
            }
            if let Err(e) = self.merge(row) {
                self.halt.fail(e);
                return;
            }
        }
    }
}

#[derive(Clone, Copy)]
struct Limits {
    every: u64,
    script_bytes: u64,
}

const LIMITS: Limits = Limits {
    every: REPORT_EVERY,
    script_bytes: SCRIPT_LIMIT_BYTES,
};

fn read_options() -> ExecOptions {
    ExecOptions {
        whole_values: true,
        ..ExecOptions::rows(usize::MAX, EXPORT_BATCH_ROWS)
    }
}

/// The target's table as the first phase reads it.
pub struct DiffTarget {
    engine: Engine,
    details: TableDetails,
    cascades: Vec<String>,
    started: Instant,
}

/// The source's rows spooled in key order, for the target's read to merge against.
pub struct SpooledSource {
    req: DataDiffRequest,
    source_engine: Engine,
    target: DiffTarget,
    plan: Plan,
    from: Selected,
    to: Selected,
    spool: Spool,
}

/// First phase, on the target: its table and the tables its deletes cascade to.
pub async fn data_diff_target(
    session: &mut dyn Session,
    req: &DataDiffRequest,
    cancel: &AtomicBool,
) -> Result<DiffTarget, DbError> {
    let started = Instant::now();
    let engine = session.engine();
    check(cancel, WHAT)?;
    let details = session.describe_table(&req.target).await;
    let details = details.map_err(|e| stopped(cancel, WHAT, e))?;
    if primary_key(&details).is_empty() {
        return Err(keyless(&req.target));
    }
    let cascades = cascades(session, &req.target, cancel).await?;
    Ok(DiffTarget {
        engine,
        details,
        cascades,
        started,
    })
}

/// Second phase, on the source: matches its columns to the target's and spools its rows.
pub async fn data_diff_source(
    session: &mut dyn Session,
    req: &DataDiffRequest,
    target: DiffTarget,
    cancel: &AtomicBool,
) -> Result<SpooledSource, DbError> {
    let (se, te) = (session.engine(), target.engine);
    check(cancel, WHAT)?;
    let wanted = session.describe_table(&req.source).await;
    let wanted = wanted.map_err(|e| stopped(cancel, WHAT, e))?;
    let plan = Plan::new((se, te), req, &wanted, &target.details)?;
    let written = |c: &ColumnDetail| plan.source_of(&c.name).is_some();
    let inserted: Vec<&str> = if no_sql_reason(se, te).is_none() {
        let rows = RowsScript::new(te, &req.target, &target.details, written);
        let columns = rows.selection.columns.iter();
        columns.filter_map(|c| plan.source_of(c)).collect()
    } else {
        Vec::new()
    };
    let (from, to) = (
        plan.selected(true, inserted),
        plan.selected(false, Vec::new()),
    );

    check(cancel, WHAT)?;
    let order = ordering(session, &req.source, &plan.key_of(true), cancel).await?;
    let mut ascending = Ascending::new(&plan.orders);
    let admit = |row: &[Value], _: u64| {
        if ascending.admit(cells(row, &from.key)) {
            Ok(())
        } else {
            Err(out_of_order(&req.source))
        }
    };
    let sql = read_sql(se, &req.source, &from.names, money_in(se, &wanted), &order);
    let (spool, _) = spool_rows(session, &sql, WHAT, cancel, admit).await?;
    Ok(SpooledSource {
        req: req.clone(),
        source_engine: se,
        target,
        plan,
        from,
        to,
        spool,
    })
}

/// Last phase, on the target: merges its rows against the spool; `out` gets the SQL that makes
/// them match the source's, written for the target's engine.
pub async fn data_diff_merge<W: Write + Send>(
    session: &mut dyn Session,
    spooled: SpooledSource,
    out: Option<W>,
    cancel: &AtomicBool,
    progress: impl FnMut(DataDiffProgress) + Send,
) -> Result<DataDiffSummary, DbError> {
    merge_rows(session, spooled, out, cancel, progress, LIMITS).await
}

async fn merge_rows<W: Write + Send>(
    session: &mut dyn Session,
    spooled: SpooledSource,
    out: Option<W>,
    cancel: &AtomicBool,
    progress: impl FnMut(DataDiffProgress) + Send,
    limits: Limits,
) -> Result<DataDiffSummary, DbError> {
    let SpooledSource {
        req,
        source_engine: se,
        target,
        plan,
        from,
        to,
        mut spool,
    } = spooled;
    let te = target.engine;
    let reason = no_sql_reason(se, te);
    let written = |c: &ColumnDetail| plan.source_of(&c.name).is_some();
    let (table, details) = (&req.target, &target.details);
    let skip = req.skip_deletes;
    let script = match out {
        Some(out) if reason.is_none() => Some(Script::new(
            out,
            te,
            table,
            details,
            written,
            skip,
            limits.script_bytes,
        )?),
        _ => None,
    };

    check(cancel, WHAT)?;
    let order = ordering(session, table, &plan.key_of(false), cancel).await?;
    let mut merging = Merging {
        plan: &plan,
        from: &from,
        to: &to,
        source: spool.reader()?,
        current: None,
        order: Ascending::new(&plan.orders),
        tally: Tally::default(),
        script,
        halt: Halt::new(cancel, WHAT, session.canceller()),
        table,
        progress,
        every: limits.every,
    };
    merging.advance()?;
    let sql = read_sql(te, table, &to.names, money_in(te, details), &order);
    let ran = session.execute(&sql, &read_options(), &mut merging).await;
    merging.halt.settle(ran)?;
    let (tally, script) = merging.finish()?;
    check(cancel, WHAT)?;

    let counts = tally.counts;
    let fixed = sources(plan.compared.iter().filter(|m| !m.updatable));
    Ok(DataDiffSummary {
        key: sources(plan.key.iter()),
        columns: sources(plan.compared.iter()),
        skipped_columns: plan.skipped,
        generated_columns: plan.generated,
        not_updatable_columns: fixed,
        unmatched_columns: plan.unmatched,
        compared: counts.compared,
        inserts: counts.inserts,
        updates: counts.updates,
        deletes: counts.deletes,
        sample: tally.sample,
        sql_available: reason.is_none(),
        reason,
        script_bytes: script.flatten(),
        script_too_large: matches!(script, Some(None)),
        cascades: target.cascades,
        deletes_skipped: skip,
        elapsed_ms: target.started.elapsed().as_millis() as u64,
    })
}

/// Compares the rows of one table on two connections by primary key, one connection at a time.
pub async fn data_diff<W: Write + Send>(
    source: &mut dyn Session,
    target: &mut dyn Session,
    req: &DataDiffRequest,
    out: Option<W>,
    cancel: &AtomicBool,
    progress: impl FnMut(DataDiffProgress) + Send,
) -> Result<DataDiffSummary, DbError> {
    diff_rows(source, target, req, out, cancel, progress, LIMITS).await
}

async fn diff_rows<W: Write + Send>(
    source: &mut dyn Session,
    target: &mut dyn Session,
    req: &DataDiffRequest,
    out: Option<W>,
    cancel: &AtomicBool,
    progress: impl FnMut(DataDiffProgress) + Send,
    limits: Limits,
) -> Result<DataDiffSummary, DbError> {
    let found = data_diff_target(target, req, cancel).await?;
    let spooled = data_diff_source(source, req, found, cancel).await?;
    merge_rows(target, spooled, out, cancel, progress, limits).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::tests::{restored, run, seeded};

    const SOURCE: [&str; 2] = [
        "CREATE TABLE t (a INTEGER NOT NULL, b TEXT NOT NULL, note TEXT, price REAL, data BLOB, \
         extra TEXT, PRIMARY KEY (a, b))",
        "INSERT INTO t (a, b, note, price, data, extra) VALUES \
         (1, 'a', 'x', NULL, NULL, 'e'), (1, 'b', NULL, NULL, NULL, NULL), \
         (2, 'b', 'y', NULL, NULL, NULL), (3, 'A', 'n3', NULL, NULL, NULL), \
         (3, 'a', 'same', 2, NULL, NULL), (4, 'a', NULL, 1.5, NULL, NULL), \
         (6, 'a', NULL, NULL, X'0a', NULL), (7, 'a', NULL, NULL, X'01', NULL)",
    ];

    const TARGET: [&str; 2] = [
        "CREATE TABLE t (a INTEGER NOT NULL, b TEXT NOT NULL, note TEXT, price REAL, data BLOB, \
         legacy TEXT, PRIMARY KEY (a, b))",
        "INSERT INTO t (a, b, note, price, data, legacy) VALUES \
         (1, 'a', 'x', NULL, NULL, 'l'), (1, 'b', '', NULL, NULL, NULL), \
         (2, 'a', 'gone', NULL, NULL, NULL), (2, 'b', 'y ', NULL, NULL, NULL), \
         (3, 'a', 'same', 2, NULL, NULL), (4, 'a', NULL, 1.25, NULL, NULL), \
         (5, 'a', NULL, NULL, NULL, NULL), (7, 'a', NULL, NULL, X'02', NULL)",
    ];

    const SCRIPT: &str = "DELETE FROM \"t\" WHERE \"a\" = 2 AND \"b\" = 'a';\n\
        DELETE FROM \"t\" WHERE \"a\" = 5 AND \"b\" = 'a';\n\
        UPDATE \"t\" SET \"note\" = NULL WHERE \"a\" = 1 AND \"b\" = 'b';\n\
        UPDATE \"t\" SET \"note\" = 'y' WHERE \"a\" = 2 AND \"b\" = 'b';\n\
        UPDATE \"t\" SET \"price\" = 1.5 WHERE \"a\" = 4 AND \"b\" = 'a';\n\
        INSERT INTO \"t\" (\"a\", \"b\", \"note\", \"price\", \"data\") VALUES\n\
        (3, 'A', 'n3', NULL, NULL),\n\
        (6, 'a', NULL, NULL, X'0a');\n";

    fn table(name: &str) -> TableRef {
        TableRef {
            schema: "main".into(),
            table: name.into(),
            qualify: false,
        }
    }

    fn request(name: &str) -> DataDiffRequest {
        DataDiffRequest {
            source: table(name),
            target: table(name),
            columns: None,
            skip_deletes: false,
        }
    }

    async fn diffed(
        source: &mut dyn Session,
        target: &mut dyn Session,
        req: &DataDiffRequest,
    ) -> Result<(DataDiffSummary, String), DbError> {
        let cancel = AtomicBool::new(false);
        let mut out = Vec::<u8>::new();
        let summary = diff_rows(source, target, req, Some(&mut out), &cancel, |_| {}, LIMITS);
        Ok((summary.await?, String::from_utf8(out).unwrap()))
    }

    fn every(every: u64) -> Limits {
        Limits { every, ..LIMITS }
    }

    fn some(values: &[Option<&str>]) -> Vec<Option<String>> {
        values.iter().map(|v| v.map(str::to_owned)).collect()
    }

    fn update(key: [&str; 2], column: &str, from: Option<&str>, to: Option<&str>) -> RowDifference {
        RowDifference {
            kind: RowDiffKind::Update,
            key: some(&[Some(key[0]), Some(key[1])]),
            columns: vec![column.to_owned()],
            source: some(&[from]),
            target: some(&[to]),
        }
    }

    fn counts(summary: &DataDiffSummary) -> (u64, u64, u64, u64) {
        let s = summary;
        (s.compared, s.inserts, s.updates, s.deletes)
    }

    #[tokio::test]
    async fn rows_merge_by_key_and_the_script_aligns_them() {
        let (_source_dir, mut source) = seeded(&SOURCE).await;
        let (_target_dir, mut target) = seeded(&TARGET).await;
        let req = request("t");
        let (summary, script) = diffed(source.as_mut(), target.as_mut(), &req)
            .await
            .unwrap();
        assert_eq!(counts(&summary), (10, 2, 3, 2));
        assert_eq!(script, SCRIPT);
        assert_eq!(summary.script_bytes, Some(SCRIPT.len() as u64));
        assert!(summary.sql_available && summary.reason.is_none());
        assert_eq!(summary.key, ["a", "b"]);
        assert_eq!(summary.columns, ["note", "price"]);
        assert_eq!(summary.skipped_columns, ["data"]);
        assert!(summary.not_updatable_columns.is_empty());
        assert_eq!(summary.unmatched_columns, ["extra", "legacy"]);
        let kinds: Vec<(RowDiffKind, Vec<Option<String>>)> = summary
            .sample
            .iter()
            .map(|d| (d.kind, d.key.clone()))
            .collect();
        let key = |a: &str, b: &str| some(&[Some(a), Some(b)]);
        assert_eq!(
            kinds,
            [
                (RowDiffKind::Update, key("1", "b")),
                (RowDiffKind::Delete, key("2", "a")),
                (RowDiffKind::Update, key("2", "b")),
                (RowDiffKind::Insert, key("3", "A")),
                (RowDiffKind::Update, key("4", "a")),
                (RowDiffKind::Delete, key("5", "a")),
                (RowDiffKind::Insert, key("6", "a")),
            ]
        );
        assert_eq!(
            summary.sample[0],
            update(["1", "b"], "note", None, Some(""))
        );
        assert_eq!(
            summary.sample[2],
            update(["2", "b"], "note", Some("y"), Some("y "))
        );
        assert_eq!(
            summary.sample[1],
            RowDifference {
                kind: RowDiffKind::Delete,
                key: key("2", "a"),
                columns: vec!["note".into(), "price".into()],
                source: Vec::new(),
                target: some(&[Some("gone"), None]),
            }
        );

        restored(target.as_mut(), SCRIPT.to_owned()).await;
        let (left, script) = diffed(source.as_mut(), target.as_mut(), &req)
            .await
            .unwrap();
        assert_eq!(counts(&left), (8, 0, 0, 0));
        assert!(left.sample.is_empty() && script.is_empty());
        let data = run(target.as_mut(), "SELECT hex(data) FROM t WHERE a = 6").await;
        assert_eq!(data, [[Value::Text("0A".into())]]);
    }

    const MANY: &str = "WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s \
        WHERE n < 2500) SELECT n FROM s";

    #[tokio::test]
    async fn one_sided_keys_merge_across_read_batches() {
        let table = "CREATE TABLE m (id INTEGER PRIMARY KEY, note TEXT)";
        let fill = |skip: i64, changed: &str| {
            format!(
                "INSERT INTO m (id, note) SELECT n, CASE WHEN n = 2000 THEN '{changed}' ELSE 'n' END \
                 FROM ({MANY}) WHERE n <> {skip}"
            )
        };
        let (_source_dir, mut source) = seeded(&[table, fill(1000, "n").as_str()]).await;
        let (_target_dir, mut target) = seeded(&[table, fill(1001, "old").as_str()]).await;
        let (summary, script) = diffed(source.as_mut(), target.as_mut(), &request("m"))
            .await
            .unwrap();
        assert_eq!(counts(&summary), (2500, 1, 1, 1));
        let keys: Vec<Vec<Option<String>>> = summary.sample.iter().map(|d| d.key.clone()).collect();
        assert_eq!(
            keys,
            [
                some(&[Some("1000")]),
                some(&[Some("1001")]),
                some(&[Some("2000")])
            ]
        );
        restored(target.as_mut(), script).await;
        let (left, _) = diffed(source.as_mut(), target.as_mut(), &request("m"))
            .await
            .unwrap();
        assert_eq!(counts(&left), (2499, 0, 0, 0));
    }

    #[tokio::test]
    async fn untyped_nocase_keys_still_merge_by_code_point() {
        let table = "CREATE TABLE n (k COLLATE NOCASE PRIMARY KEY, v)";
        let (_source_dir, mut source) =
            seeded(&[table, "INSERT INTO n VALUES ('a', 1), ('B', 2), ('c', 3)"]).await;
        let (_target_dir, mut target) =
            seeded(&[table, "INSERT INTO n VALUES ('B', 2), ('b2', 9), ('c', 4)"]).await;
        let (summary, script) = diffed(source.as_mut(), target.as_mut(), &request("n"))
            .await
            .unwrap();
        assert_eq!(counts(&summary), (4, 1, 1, 1));
        restored(target.as_mut(), script).await;
        let (left, _) = diffed(source.as_mut(), target.as_mut(), &request("n"))
            .await
            .unwrap();
        assert_eq!(counts(&left), (3, 0, 0, 0));
    }

    #[tokio::test]
    async fn only_the_asked_columns_compare_and_no_script_is_written_without_a_file() {
        let (_source_dir, mut source) = seeded(&SOURCE).await;
        let (_target_dir, mut target) = seeded(&TARGET).await;
        let req = DataDiffRequest {
            columns: Some(vec!["PRICE".into()]),
            ..request("t")
        };
        let cancel = AtomicBool::new(false);
        let mut seen = Vec::new();
        let summary = diff_rows(
            source.as_mut(),
            target.as_mut(),
            &req,
            None::<Vec<u8>>,
            &cancel,
            |p| seen.push(p),
            every(4),
        )
        .await
        .unwrap();
        assert_eq!(summary.columns, ["price"]);
        assert!(summary.skipped_columns.is_empty());
        assert_eq!(counts(&summary), (10, 2, 1, 2));
        assert_eq!(summary.script_bytes, None);
        let last = DataDiffProgress {
            compared: 10,
            inserts: 2,
            updates: 1,
            deletes: 2,
        };
        assert_eq!(seen.first().map(|p| p.compared), Some(4));
        assert_eq!(seen.last(), Some(&last));

        let unknown = DataDiffRequest {
            columns: Some(vec!["extra".into()]),
            ..request("t")
        };
        let err = diffed(source.as_mut(), target.as_mut(), &unknown)
            .await
            .unwrap_err();
        assert_eq!(err.message, "Column extra is not on both sides");
    }

    #[tokio::test]
    async fn tables_without_the_same_primary_key_are_refused() {
        let (_source_dir, mut source) = seeded(&[
            "CREATE TABLE bare (a INTEGER, b TEXT)",
            "CREATE TABLE keyed (a INTEGER PRIMARY KEY, b TEXT)",
        ])
        .await;
        let (_target_dir, mut target) = seeded(&[
            "CREATE TABLE bare (a INTEGER PRIMARY KEY, b TEXT)",
            "CREATE TABLE keyed (a INTEGER, b TEXT, PRIMARY KEY (a, b))",
        ])
        .await;
        let err = diffed(source.as_mut(), target.as_mut(), &request("bare"))
            .await
            .unwrap_err();
        assert_eq!(
            err.message,
            "bare has no primary key, so its rows can't be matched"
        );
        let err = diffed(source.as_mut(), target.as_mut(), &request("keyed"))
            .await
            .unwrap_err();
        assert_eq!(
            err.message,
            "The primary keys differ: (a) on keyed and (a, b) on keyed"
        );
    }

    #[tokio::test]
    async fn a_cancel_stops_the_comparison() {
        let (_source_dir, mut source) = seeded(&SOURCE).await;
        let (_target_dir, mut target) = seeded(&TARGET).await;
        let req = request("t");
        let early = AtomicBool::new(true);
        let run = diff_rows(
            source.as_mut(),
            target.as_mut(),
            &req,
            Some(Vec::<u8>::new()),
            &early,
            |_| {},
            every(2),
        );
        let err = run.await.unwrap_err();
        assert_eq!(
            (err.kind, err.message.as_str()),
            (DbErrorKind::Cancelled, "Comparison cancelled")
        );

        let cancel = AtomicBool::new(false);
        let mut reports = 0;
        let run = diff_rows(
            source.as_mut(),
            target.as_mut(),
            &req,
            Some(Vec::<u8>::new()),
            &cancel,
            |_| {
                reports += 1;
                cancel.store(true, atomic::Ordering::SeqCst);
            },
            every(2),
        );
        let err = run.await.unwrap_err();
        assert_eq!(err.kind, DbErrorKind::Cancelled);
        assert_eq!(reports, 1);
    }

    #[tokio::test]
    async fn a_cancel_while_the_target_ends_and_inserts_remain_still_stops() {
        let (_source_dir, mut source) = seeded(&SOURCE).await;
        let (_target_dir, mut target) = seeded(&TARGET[..1]).await;
        let (req, cancel) = (request("t"), AtomicBool::new(false));
        let mut reports = 0;
        let run = diff_rows(
            source.as_mut(),
            target.as_mut(),
            &req,
            Some(Vec::<u8>::new()),
            &cancel,
            |_| {
                reports += 1;
                cancel.store(true, atomic::Ordering::SeqCst);
            },
            every(2),
        );
        let err = run.await.unwrap_err();
        assert_eq!(err.kind, DbErrorKind::Cancelled);
        assert_eq!(reports, 1);
    }

    #[tokio::test]
    async fn a_cancel_during_the_key_lookup_is_reported() {
        let (_dir, mut session) = seeded(&SOURCE).await;
        let cancel = AtomicBool::new(true);
        let key = [("a", "INTEGER"), ("b", "TEXT")];
        let err = ordering(session.as_mut(), &table("t"), &key, &cancel).await;
        assert_eq!(err.unwrap_err().kind, DbErrorKind::Cancelled);
        cancel.store(false, atomic::Ordering::SeqCst);
        let order = ordering(session.as_mut(), &table("t"), &key, &cancel).await;
        assert_eq!(
            order.unwrap(),
            ["\"a\" COLLATE BINARY", "\"b\" COLLATE BINARY"]
        );
    }

    #[test]
    fn keys_compare_as_their_columns_sort() {
        let int = Value::Int;
        let text = |s: &str| Value::Text(s.into());
        let number = |a: Value, b: Value| compare_part(KeyOrder::Number, &a, &b);
        assert_eq!(number(int(9), int(10)), Ordering::Less);
        assert_eq!(number(text("9"), text("10")), Ordering::Less);
        assert_eq!(number(text("1.50"), text("1.5")), Ordering::Equal);
        assert_eq!(number(text("-2"), text("-10")), Ordering::Greater);
        assert_eq!(number(text("-0.0"), text("0")), Ordering::Equal);
        assert_eq!(number(text("0.05"), text("0.5")), Ordering::Less);
        assert_eq!(number(text("9007199254740993"), int(5)), Ordering::Greater);
        assert_eq!(number(Value::Null, int(-5)), Ordering::Less);
        assert_eq!(number(int(5), text("abc")), Ordering::Less);
        let words = |a: &str, b: &str| compare_part(KeyOrder::Text, &text(a), &text(b));
        assert_eq!(words("10", "9"), Ordering::Less);
        assert_eq!(words("B", "a"), Ordering::Less);
        assert_eq!(words("a", "a "), Ordering::Less);
        assert_eq!(words("é", "z"), Ordering::Greater);
        let orders = [KeyOrder::Number, KeyOrder::Text];
        let key = |n: i64, s: &str| vec![int(n), text(s)];
        let compared = compare_keys(&orders, key(1, "b").as_slice(), key(1, "a").as_slice());
        assert_eq!(compared, Ordering::Greater);
        let compared = compare_keys(&orders, key(1, "b").as_slice(), key(2, "a").as_slice());
        assert_eq!(compared, Ordering::Less);
    }

    #[test]
    fn numeric_columns_match_by_value_and_null_never_matches_empty_text() {
        let text = |s: &str| Value::Text(s.into());
        assert!(same_value(true, &text("1.50"), &text("1.500")));
        assert!(same_value(true, &Value::Float(2.0), &Value::Int(2)));
        assert!(!same_value(true, &text("1.50"), &text("1.51")));
        assert!(!same_value(false, &text("1.50"), &text("1.500")));
        assert!(!same_value(false, &Value::Null, &text("")));
        assert!(!same_value(false, &text("y"), &text("y ")));
        assert!(same_value(false, &Value::Null, &Value::Null));
        assert!(numeric("money") && numeric("smallmoney") && numeric("int(11) unsigned"));
        assert!(numeric("double precision") && !numeric("varchar(10)"));
    }

    #[test]
    fn binary_xml_spatial_and_row_versions_are_not_compared_as_text() {
        let lists: [(Engine, &[&str], &[&str]); 4] = [
            (
                Engine::Postgres,
                &["bytea", "xml"],
                &["text", "jsonb", "point", "numeric(10,2)"],
            ),
            (
                Engine::Mysql,
                &["varbinary(16)", "longblob", "geometry", "point"],
                &["json", "double"],
            ),
            (
                Engine::Mssql,
                &["varbinary(max)", "image", "geography", "rowversion", "xml"],
                &["float", "ntext"],
            ),
            (Engine::Sqlite, &["BLOB"], &["", "REAL"]),
        ];
        for (engine, skipped, kept) in lists {
            for ty in skipped {
                assert!(!text_comparable(engine, ty), "{engine:?} {ty}");
            }
            for ty in kept {
                assert!(text_comparable(engine, ty), "{engine:?} {ty}");
            }
        }
    }

    #[test]
    fn keys_are_read_in_code_point_order_unless_their_collation_already_is() {
        let order = |engine: Engine, ty: &str, binary: bool| key_order(engine, "k", ty, binary);
        assert_eq!(
            order(Engine::Postgres, "character varying(20)", false),
            "\"k\" COLLATE \"C\""
        );
        assert_eq!(
            order(Engine::Postgres, "character varying(20)", true),
            "\"k\""
        );
        assert_eq!(
            order(Engine::Postgres, "public.citext", true),
            "CAST(\"k\" AS text) COLLATE \"C\""
        );
        assert_eq!(order(Engine::Postgres, "uuid", false), "\"k\"");
        assert_eq!(
            order(Engine::Mysql, "enum('b','a')", false),
            "CAST(CONVERT(`k` USING utf8mb4) AS BINARY)"
        );
        assert_eq!(order(Engine::Mariadb, "char(36)", true), "`k`");
        assert_eq!(order(Engine::Mysql, "int(11)", false), "`k`");
        assert_eq!(
            order(Engine::Mssql, "nvarchar(20)", false),
            "CAST([k] AS nvarchar(4000)) COLLATE Latin1_General_BIN2"
        );
        assert_eq!(
            order(Engine::Mssql, "uniqueidentifier", true),
            "UPPER(CAST([k] AS char(36))) COLLATE Latin1_General_BIN2"
        );
        assert_eq!(order(Engine::Sqlite, "", false), "\"k\" COLLATE BINARY");
        assert_eq!(
            order(Engine::Sqlite, "INTEGER", true),
            "\"k\" COLLATE BINARY"
        );

        assert!(binary_collation(Engine::Postgres, "text", "C.UTF-8"));
        assert!(binary_collation(Engine::Postgres, "text", "POSIX"));
        assert!(!binary_collation(Engine::Postgres, "text", "en_US.UTF-8"));
        let mysql = |ty: &str, collation: &str| binary_collation(Engine::Mysql, ty, collation);
        assert!(mysql("varchar(9)", "utf8mb4_0900_bin"));
        assert!(mysql("varchar(9)", "utf8mb4_nopad_bin"));
        assert!(!mysql("varchar(9)", "utf8mb4_bin"));
        assert!(!mysql("char(9)", "ascii_bin"));
        assert!(!mysql("varchar(9)", "utf8mb4_0900_ai_ci"));
        assert!(!mysql("varchar(9)", "latin1_bin"));
        assert!(!mysql("enum('b','a')", "utf8mb4_0900_bin"));
        assert!(!mysql("set('a')", "utf8mb4_nopad_bin"));
        let lookup = collations_sql(Engine::Postgres, &table("t")).unwrap_or_default();
        assert!(lookup.contains("datlocprovider") && lookup.contains("collprovider"));
        assert!(binary_collation(
            Engine::Mssql,
            "nvarchar(9)",
            "Latin1_General_BIN2"
        ));
        assert!(!binary_collation(
            Engine::Mssql,
            "varchar(9)",
            "Latin1_General_BIN2"
        ));
        assert!(!binary_collation(
            Engine::Mssql,
            "nvarchar(9)",
            "SQL_Latin1_General_CP1_CI_AS"
        ));

        let table = TableRef {
            schema: "app".into(),
            table: "t".into(),
            qualify: true,
        };
        let names = ["k".to_owned(), "v".to_owned()];
        assert_eq!(
            read_sql(
                Engine::Mssql,
                &table,
                &names,
                |_| false,
                &[order(Engine::Mssql, "int", false)]
            ),
            "SELECT [k], [v] FROM [app].[t] ORDER BY [k]"
        );
        assert_eq!(
            read_sql(Engine::Mssql, &table, &names, |_| false, &[]),
            "SELECT [k], [v] FROM [app].[t]"
        );
    }

    #[test]
    fn spooled_rows_read_back_exactly() {
        let row = vec![
            Value::Null,
            Value::Bool(true),
            Value::Int(-7),
            Value::Float(1.25),
            Value::Text("é''\n".into()),
            Value::bytes(&[0, 255, 7]),
        ];
        let mut out = Vec::new();
        write_row(&mut out, &row).unwrap();
        write_row(&mut out, &row[..]).unwrap();
        let mut input = out.as_slice();
        assert_eq!(read_row(&mut input, 6).unwrap(), Some(row.clone()));
        assert_eq!(read_row(&mut input, 6).unwrap(), Some(row));
        assert_eq!(read_row(&mut input, 6).unwrap(), None);
    }

    fn detail(name: &str, type_name: &str, extra: Option<&str>) -> ColumnDetail {
        ColumnDetail {
            name: name.into(),
            type_name: type_name.into(),
            nullable: true,
            default: None,
            primary_key: name == "id",
            extra: extra.map(Into::into),
            comment: None,
            collation: None,
        }
    }

    fn details(columns: Vec<ColumnDetail>) -> TableDetails {
        TableDetails {
            columns,
            ..TableDetails::default()
        }
    }

    #[test]
    fn identity_columns_compare_but_are_never_set() {
        for (engine, identity) in [
            (Engine::Mssql, "IDENTITY(1,1)"),
            (Engine::Postgres, "GENERATED ALWAYS AS IDENTITY"),
        ] {
            let table = || {
                details(vec![
                    detail("id", "int", None),
                    detail("seq", "int", Some(identity)),
                    detail("cost", "money", None),
                ])
            };
            let plan = Plan::new((engine, engine), &request("t"), &table(), &table()).unwrap();
            let flags: Vec<(&str, bool, bool)> = plan
                .compared
                .iter()
                .map(|m| (m.source.as_str(), m.updatable, m.numeric))
                .collect();
            assert_eq!(
                flags,
                [("seq", false, true), ("cost", true, true)],
                "{engine:?}"
            );
            let (one, two) = (Value::Int(1), Value::Int(2));
            let sets = settable(&plan.compared, &[0, 1], &[&one, &two]);
            assert_eq!(sets, [(&plan.compared[1], &two)], "{engine:?}");
        }
    }

    fn mapped(name: &str) -> Mapped {
        Mapped {
            source: name.into(),
            target: name.into(),
            source_type: "int".into(),
            target_type: "int".into(),
            numeric: true,
            updatable: true,
            money: false,
        }
    }

    fn scripted(engine: Engine, schema: &str, identity: &str) -> String {
        let details = details(vec![
            detail("id", "int", Some(identity)),
            detail("name", "int", None),
        ]);
        let table = TableRef {
            schema: schema.into(),
            table: "t".into(),
            qualify: true,
        };
        let (key, name) = ([mapped("id")], mapped("name"));
        let mut out = Vec::new();
        let mut script = Script::new(
            &mut out,
            engine,
            &table,
            &details,
            |_| true,
            false,
            u64::MAX,
        )
        .unwrap();
        script.delete(&key, &[&Value::Int(2)]).unwrap();
        let value = Value::Text("x".into());
        script
            .update(&key, &[&Value::Int(1)], &[(&name, &value)])
            .unwrap();
        script.insert(vec![Value::Int(3), Value::Text("z".into())]);
        let bytes = script.finish().unwrap();
        assert_eq!(bytes, Some(out.len() as u64));
        String::from_utf8(out).unwrap()
    }

    #[test]
    fn scripts_are_written_for_the_target_engine() {
        assert_eq!(
            scripted(Engine::Mssql, "dbo", "IDENTITY(1,1)"),
            "DELETE FROM [dbo].[t] WHERE [id] = 2;\nGO\n\
             UPDATE [dbo].[t] SET [name] = N'x' WHERE [id] = 1;\nGO\n\
             SET IDENTITY_INSERT [dbo].[t] ON;\nGO\n\
             INSERT INTO [dbo].[t] ([id], [name]) VALUES\n(3, N'z');\nGO\n\
             SET IDENTITY_INSERT [dbo].[t] OFF;\nGO\n"
        );
        assert_eq!(
            scripted(Engine::Postgres, "public", "GENERATED ALWAYS AS IDENTITY"),
            "DELETE FROM \"public\".\"t\" WHERE \"id\" = 2;\n\
             UPDATE \"public\".\"t\" SET \"name\" = 'x' WHERE \"id\" = 1;\n\
             INSERT INTO \"public\".\"t\" (\"id\", \"name\") OVERRIDING SYSTEM VALUE VALUES\n\
             (3, 'z');\n\
             SELECT setval(pg_get_serial_sequence('\"public\".\"t\"', 'id'), \
             COALESCE(MAX(\"id\"), 1), MAX(\"id\") IS NOT NULL) FROM \"public\".\"t\";\n"
        );
        assert_eq!(
            scripted(Engine::Mysql, "shop", "auto_increment"),
            "DELETE FROM `t` WHERE `id` = 2;\n\
             UPDATE `t` SET `name` = 'x' WHERE `id` = 1;\n\
             INSERT INTO `t` (`id`, `name`) VALUES\n(3, 'z');\n"
        );
    }

    #[test]
    fn null_keys_match_with_is_null_and_long_runs_get_batches() {
        let key = [
            Mapped {
                target: "A".into(),
                ..mapped("a")
            },
            mapped("b"),
        ];
        let found = matching(
            Engine::Sqlite,
            &key,
            &[&Value::Null, &Value::Text("it's".into())],
        );
        assert_eq!(found, "\"A\" IS NULL AND \"b\" = 'it''s'");

        let mut out = Vec::new();
        let mut batched = Batched::new(Engine::Mssql);
        for _ in 0..BATCH_STATEMENTS + 1 {
            batched.put(&mut out, "SELECT 1").unwrap();
        }
        batched.close(&mut out).unwrap();
        batched.close(&mut out).unwrap();
        let text = String::from_utf8(out).unwrap();
        assert_eq!(text.matches("GO\n").count(), 2);
        assert!(text.ends_with("SELECT 1;\nGO\n"));
    }

    #[tokio::test]
    async fn cascading_deletes_are_named_and_can_be_left_out_of_the_script() {
        let kid = "CREATE TABLE kid (id INTEGER PRIMARY KEY, a INTEGER, b TEXT, \
            FOREIGN KEY (a, b) REFERENCES t (a, b) ON DELETE CASCADE)";
        let (_source_dir, mut source) = seeded(&SOURCE).await;
        let (_target_dir, mut target) = seeded(&[TARGET[0], TARGET[1], kid]).await;
        let req = DataDiffRequest {
            skip_deletes: true,
            ..request("t")
        };
        let (summary, script) = diffed(source.as_mut(), target.as_mut(), &req)
            .await
            .unwrap();
        assert_eq!(summary.cascades, ["kid"]);
        assert!(summary.deletes_skipped);
        assert_eq!(counts(&summary), (10, 2, 3, 2));
        let kept = SCRIPT.lines().filter(|l| !l.starts_with("DELETE "));
        let kept: String = kept.map(|l| format!("{l}\n")).collect();
        assert_eq!(script, kept);

        let (all, _) = diffed(source.as_mut(), target.as_mut(), &request("t"))
            .await
            .unwrap();
        assert!(!all.deletes_skipped);
        let (_plain_dir, mut plain) = seeded(&TARGET).await;
        let (alone, _) = diffed(source.as_mut(), plain.as_mut(), &request("t"))
            .await
            .unwrap();
        assert!(alone.cascades.is_empty());
    }

    #[tokio::test]
    async fn a_target_without_a_key_is_refused_in_its_own_phase() {
        let (_dir, mut target) = seeded(&["CREATE TABLE t (a INTEGER, b TEXT)"]).await;
        let cancel = AtomicBool::new(false);
        let found = data_diff_target(target.as_mut(), &request("t"), &cancel).await;
        let message = found.err().map(|e| e.message);
        assert_eq!(
            message.as_deref(),
            Some("t has no primary key, so its rows can't be matched")
        );
    }

    #[tokio::test]
    async fn a_script_past_its_cap_is_dropped_but_the_counts_stand() {
        let (_source_dir, mut source) = seeded(&SOURCE).await;
        let (_target_dir, mut target) = seeded(&TARGET).await;
        let cancel = AtomicBool::new(false);
        let capped = Limits {
            script_bytes: 10,
            ..LIMITS
        };
        let summary = diff_rows(
            source.as_mut(),
            target.as_mut(),
            &request("t"),
            Some(Vec::<u8>::new()),
            &cancel,
            |_| {},
            capped,
        )
        .await
        .unwrap();
        assert!(summary.script_too_large);
        assert_eq!(summary.script_bytes, None);
        assert_eq!(counts(&summary), (10, 2, 3, 2));
        assert_eq!(summary.sample.len(), 7);
    }

    #[tokio::test]
    async fn generated_columns_are_named_apart_from_types_that_cannot_compare() {
        let table = "CREATE TABLE g (id INTEGER PRIMARY KEY, a INTEGER, \
            d INTEGER GENERATED ALWAYS AS (a * 2) VIRTUAL, raw BLOB)";
        let (_source_dir, mut source) =
            seeded(&[table, "INSERT INTO g (id, a) VALUES (1, 1)"]).await;
        let (_target_dir, mut target) =
            seeded(&[table, "INSERT INTO g (id, a) VALUES (1, 2)"]).await;
        let (summary, script) = diffed(source.as_mut(), target.as_mut(), &request("g"))
            .await
            .unwrap();
        assert_eq!(summary.generated_columns, ["d"]);
        assert_eq!(summary.skipped_columns, ["raw"]);
        assert_eq!(summary.columns, ["a"]);
        assert_eq!(script, "UPDATE \"g\" SET \"a\" = 1 WHERE \"id\" = 1;\n");
    }

    #[test]
    fn postgres_money_is_read_and_set_as_numeric() {
        let table = TableRef {
            schema: "public".into(),
            table: "t".into(),
            qualify: true,
        };
        let columns = details(vec![
            detail("id", "integer", None),
            detail("cost", "money", None),
        ]);
        let names = ["id".to_owned(), "cost".to_owned()];
        assert_eq!(
            read_sql(
                Engine::Postgres,
                &table,
                &names,
                money_in(Engine::Postgres, &columns),
                &["\"id\"".to_owned()]
            ),
            "SELECT \"id\", CAST(\"cost\" AS numeric) AS \"cost\" FROM \"public\".\"t\" ORDER BY \"id\""
        );
        let engines = (Engine::Postgres, Engine::Postgres);
        let plan = Plan::new(engines, &request("t"), &columns, &columns).unwrap();
        let cost = &plan.compared[0];
        assert!(cost.money);
        assert_eq!(
            assignment(Engine::Postgres, cost, &Value::Text("12.34".into())),
            "\"cost\" = CAST(CAST('12.34' AS numeric) AS money)"
        );
        assert_eq!(
            assignment(Engine::Postgres, cost, &Value::Null),
            "\"cost\" = NULL"
        );
    }
}
