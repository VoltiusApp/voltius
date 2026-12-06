use crate::edit::{
    comparable, invalid, is_text, Builder, Built, ColumnTypes, EditTarget, Render, RowValues,
};
use crate::sql::check_condition;
use crate::{Column, DbError, Engine, TableRef, Value};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RowsRequest {
    pub table: TableRef,
    pub primary_key: Vec<String>,
    pub sort: Option<SortKey>,
    /// The last loaded row's key, as `RowsChunk::after` gave it; `None` pages by `offset`.
    pub after: Option<Vec<Option<String>>>,
    pub offset: u64,
    pub limit: usize,
    #[serde(default)]
    pub filter: RowFilter,
}

#[derive(Default, Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct RowFilter {
    pub conditions: Vec<Condition>,
    pub where_text: String,
}

impl RowFilter {
    pub fn is_empty(&self) -> bool {
        self.conditions.is_empty() && self.where_text.trim().is_empty()
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Condition {
    Column {
        column: String,
        op: FilterOp,
        values: Vec<String>,
    },
    Search {
        text: String,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FilterOp {
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    Between,
    In,
    NotIn,
    Contains,
    NotContains,
    StartsWith,
    EndsWith,
    IsNull,
    IsNotNull,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SortKey {
    pub column: String,
    pub descending: bool,
}

#[derive(Debug, Serialize)]
pub struct RowsChunk {
    pub columns: Vec<Column>,
    pub rows: Vec<Vec<Value>>,
    pub more: bool,
    pub after: Option<Vec<Option<String>>>,
}

/// Pages by key: in primary-key order (or a sort on the only key column), on keys that survive a text round trip.
pub(crate) fn keyset(engine: Engine, req: &RowsRequest, types: &ColumnTypes) -> bool {
    let key = &req.primary_key;
    let ordered = match &req.sort {
        None => true,
        Some(sort) => key.len() == 1 && sort.column == key[0],
    };
    let typed = |column: &String| {
        types.get(column).is_some_and(|ty| {
            let ty = ty.trim().to_ascii_lowercase();
            let untyped = engine == Engine::Sqlite && ty.is_empty();
            // MySQL orders ENUM and SET by their index but compares them to text by spelling.
            let indexed = is_mysql(engine) && matches!(ty.as_str(), "enum" | "set");
            comparable(engine, &ty) && !untyped && !indexed
        })
    };
    !key.is_empty() && ordered && key.iter().all(typed)
}

fn known(types: &ColumnTypes, column: &str) -> Result<(), DbError> {
    if types.contains_key(column) {
        Ok(())
    } else {
        Err(invalid(format!("Column {column} is not in the table")))
    }
}

fn is_mysql(engine: Engine) -> bool {
    matches!(engine, Engine::Mysql | Engine::Mariadb)
}

const MAX_LISTED: usize = 1000;
const MSSQL_MAX_PARAMS: usize = 2100;

fn as_text(engine: Engine, expr: &str) -> String {
    let ty = match engine {
        Engine::Postgres => "text",
        Engine::Sqlite => "TEXT",
        Engine::Mysql | Engine::Mariadb => "CHAR",
        Engine::Mssql => "nvarchar(max)",
    };
    format!("CAST({expr} AS {ty})")
}

fn text_expr(engine: Engine, col: &str, ty: &str) -> String {
    match engine {
        _ if is_text(engine, ty) => col.to_owned(),
        Engine::Mssql
            if matches!(
                ty,
                "date" | "datetime" | "datetime2" | "smalldatetime" | "datetimeoffset" | "time"
            ) =>
        {
            format!("CONVERT(nvarchar(max), {col}, 121)")
        }
        Engine::Mssql if matches!(ty, "float" | "real") => {
            format!("CONVERT(nvarchar(max), {col}, 3)")
        }
        _ => as_text(engine, col),
    }
}

pub(crate) fn searchable(engine: Engine, ty: &str) -> bool {
    let binary = matches!(ty, "bytea" | "binary" | "varbinary" | "image") || ty.ends_with("blob");
    let opaque = engine == Engine::Mssql
        && matches!(
            ty,
            "geography" | "geometry" | "hierarchyid" | "sql_variant" | "timestamp" | "rowversion"
        );
    !binary && !opaque
}

fn unordered(engine: Engine, ty: &str) -> bool {
    match engine {
        Engine::Postgres => matches!(
            ty,
            "json" | "xml" | "point" | "line" | "lseg" | "box" | "path" | "polygon" | "circle"
        ),
        Engine::Mssql => matches!(
            ty,
            "xml"
                | "text"
                | "ntext"
                | "image"
                | "sql_variant"
                | "geography"
                | "geometry"
                | "hierarchyid"
        ),
        Engine::Mysql | Engine::Mariadb | Engine::Sqlite => false,
    }
}

fn type_key(b: &Builder<'_>, column: &str) -> Result<String, DbError> {
    Ok(b.type_of(column)?.trim().to_ascii_lowercase())
}

fn like_pattern(op: FilterOp, value: &str) -> String {
    let mut escaped = String::with_capacity(value.len());
    for c in value.chars() {
        if matches!(c, '!' | '%' | '_' | '[') {
            escaped.push('!');
        }
        escaped.push(c);
    }
    match op {
        FilterOp::StartsWith => format!("{escaped}%"),
        FilterOp::EndsWith => format!("%{escaped}"),
        _ => format!("%{escaped}%"),
    }
}

fn like(b: &mut Builder<'_>, engine: Engine, expr: &str, pattern: &str, negated: bool) -> String {
    let slot = b.text(pattern);
    let not = if negated { " NOT" } else { "" };
    match engine {
        Engine::Postgres => format!("{expr}{not} ILIKE {slot} ESCAPE '!'"),
        _ => format!("LOWER({expr}){not} LIKE LOWER({slot}) ESCAPE '!'"),
    }
}

fn check_values(column: &str, op: FilterOp, values: &[String]) -> Result<(), DbError> {
    let n = values.len();
    let fits = match op {
        FilterOp::In | FilterOp::NotIn if n > MAX_LISTED => {
            let message = format!("The filter on {column} lists more than 1,000 values");
            return Err(invalid(message));
        }
        FilterOp::In | FilterOp::NotIn => n > 0,
        FilterOp::Between => n == 2,
        FilterOp::IsNull | FilterOp::IsNotNull => n == 0,
        _ => n == 1,
    };
    if fits {
        Ok(())
    } else {
        let message = format!("The filter on {column} has the wrong number of values ({n})");
        Err(invalid(message))
    }
}

fn column_condition(
    b: &mut Builder<'_>,
    engine: Engine,
    column: &str,
    op: FilterOp,
    values: &[String],
) -> Result<String, DbError> {
    let ty = type_key(b, column)?;
    check_values(column, op, values)?;
    let col = b.ident(column);
    let symbol = match op {
        FilterOp::IsNull => return Ok(format!("{col} IS NULL")),
        FilterOp::IsNotNull => return Ok(format!("{col} IS NOT NULL")),
        FilterOp::Contains | FilterOp::NotContains | FilterOp::StartsWith | FilterOp::EndsWith => {
            if !searchable(engine, &ty) {
                let message = format!("Column {column} can't be searched as text");
                return Err(invalid(message));
            }
            let expr = text_expr(engine, &col, &ty);
            let pattern = like_pattern(op, &values[0]);
            return Ok(like(
                b,
                engine,
                &expr,
                &pattern,
                op == FilterOp::NotContains,
            ));
        }
        FilterOp::Eq => "=",
        FilterOp::Ne => "<>",
        FilterOp::Lt => "<",
        FilterOp::Le => "<=",
        FilterOp::Gt => ">",
        FilterOp::Ge => ">=",
        FilterOp::Between => "BETWEEN",
        FilterOp::In => "IN",
        FilterOp::NotIn => "NOT IN",
    };
    let text_form = unordered(engine, &ty);
    let lhs = if text_form {
        text_expr(engine, &col, &ty)
    } else {
        col
    };
    let mut slots = Vec::with_capacity(values.len());
    for value in values {
        slots.push(if text_form {
            b.text(value)
        } else {
            compare_slot(b, engine, column, Some(value.as_str()))?
        });
    }
    Ok(match op {
        FilterOp::Between => format!("{lhs} {symbol} {} AND {}", slots[0], slots[1]),
        FilterOp::In | FilterOp::NotIn => format!("{lhs} {symbol} ({})", slots.join(", ")),
        _ => format!("{lhs} {symbol} {}", slots[0]),
    })
}

fn search(
    b: &mut Builder<'_>,
    engine: Engine,
    types: &ColumnTypes,
    text: &str,
) -> Result<String, DbError> {
    if text.trim().is_empty() {
        return Err(invalid("The search text is empty".to_owned()));
    }
    let mut columns: Vec<(&String, String)> = types
        .iter()
        .map(|(column, ty)| (column, ty.trim().to_ascii_lowercase()))
        .filter(|(_, ty)| searchable(engine, ty))
        .collect();
    if columns.is_empty() {
        return Err(invalid(
            "No column of this table can be searched as text".to_owned(),
        ));
    }
    columns.sort();
    let pattern = like_pattern(FilterOp::Contains, text);
    let matches: Vec<String> = columns
        .iter()
        .map(|(column, ty)| {
            let expr = text_expr(engine, &b.ident(column), ty);
            like(b, engine, &expr, &pattern, false)
        })
        .collect();
    Ok(format!("({})", matches.join(" OR ")))
}

pub(crate) fn filter_sql(
    b: &mut Builder<'_>,
    engine: Engine,
    filter: &RowFilter,
    types: &ColumnTypes,
) -> Result<Option<String>, DbError> {
    let mut parts = Vec::new();
    for condition in &filter.conditions {
        parts.push(match condition {
            Condition::Column { column, op, values } => {
                column_condition(b, engine, column, *op, values)?
            }
            Condition::Search { text } => search(b, engine, types, text)?,
        });
    }
    let where_text = filter.where_text.trim();
    if !where_text.is_empty() {
        check_condition(engine, where_text)?;
        parts.push(format!("({where_text})"));
    }
    Ok((!parts.is_empty()).then(|| parts.join(" AND ")))
}

fn finish(engine: Engine, sql: String, params: Vec<Option<String>>) -> Result<Built, DbError> {
    if engine == Engine::Mssql && params.len() > MSSQL_MAX_PARAMS {
        let n = params.len();
        let message = format!("SQL Server takes at most 2,100 values in a query; this one has {n}");
        return Err(invalid(message));
    }
    Ok(Built { sql, params })
}

/// A bound value compared the way the column sorts: SQL Server's nvarchar parameter would sort
/// varchar columns by Unicode rules, and MySQL compares numbers to text as doubles.
fn compare_slot(
    b: &mut Builder<'_>,
    engine: Engine,
    column: &str,
    value: Option<&str>,
) -> Result<String, DbError> {
    let slot = b.value(column, value)?;
    let ty = type_key(b, column)?;
    let integer = matches!(
        ty.as_str(),
        "tinyint" | "smallint" | "mediumint" | "int" | "integer" | "bigint"
    );
    Ok(match engine {
        Engine::Mssql if matches!(ty.as_str(), "char" | "varchar") => {
            format!("CAST({slot} AS varchar(8000))")
        }
        _ if is_mysql(engine) && integer => format!("CAST({slot} AS DECIMAL(65,0))"),
        _ if is_mysql(engine) && ty == "bit" => format!("CAST({slot} AS UNSIGNED)"),
        _ if is_mysql(engine) && matches!(ty.as_str(), "decimal" | "numeric") => {
            format!("CAST({slot} AS DECIMAL(65,30))")
        }
        _ => slot,
    })
}

fn after_key(
    b: &mut Builder<'_>,
    engine: Engine,
    key: &[String],
    after: &[Option<String>],
    op: &str,
) -> Result<String, DbError> {
    if after.len() != key.len() {
        return Err(invalid(
            "The key to page after doesn't match the primary key".to_owned(),
        ));
    }
    if engine == Engine::Mssql {
        let mut alternatives = Vec::new();
        for i in 0..key.len() {
            let mut parts = Vec::new();
            for (column, value) in key.iter().zip(after).take(i) {
                let slot = compare_slot(b, engine, column, value.as_deref())?;
                parts.push(format!("{} = {slot}", b.ident(column)));
            }
            let slot = compare_slot(b, engine, &key[i], after[i].as_deref())?;
            parts.push(format!("{} {op} {slot}", b.ident(&key[i])));
            alternatives.push(match parts.len() {
                1 => parts.remove(0),
                _ => format!("({})", parts.join(" AND ")),
            });
        }
        return Ok(alternatives.join(" OR "));
    }
    let columns: Vec<String> = key.iter().map(|c| b.ident(c)).collect();
    let mut slots = Vec::new();
    for (column, value) in key.iter().zip(after) {
        slots.push(compare_slot(b, engine, column, value.as_deref())?);
    }
    Ok(format!(
        "({}) {op} ({})",
        columns.join(", "),
        slots.join(", ")
    ))
}

fn page(engine: Engine, ordered: bool, offset: u64, limit: usize) -> String {
    match engine {
        Engine::Mssql => {
            let order = if ordered {
                ""
            } else {
                " ORDER BY (SELECT NULL)"
            };
            format!("{order} OFFSET {offset} ROWS FETCH NEXT {limit} ROWS ONLY")
        }
        _ if offset == 0 => format!(" LIMIT {limit}"),
        _ => format!(" LIMIT {limit} OFFSET {offset}"),
    }
}

fn select(
    engine: Engine,
    req: &RowsRequest,
    types: &ColumnTypes,
    render: Render,
) -> Result<Built, DbError> {
    let mut b = Builder::new(engine, types, render);
    for column in &req.primary_key {
        known(types, column)?;
    }
    if let Some(sort) = &req.sort {
        known(types, &sort.column)?;
    }
    let mut conditions: Vec<String> = filter_sql(&mut b, engine, &req.filter, types)?
        .into_iter()
        .collect();
    let direction = |descending: bool| if descending { " DESC" } else { "" };
    let by_key = keyset(engine, req, types);
    let mut order: Vec<String> = Vec::new();
    let mut offset = req.offset;
    if by_key {
        let descending = req.sort.as_ref().is_some_and(|s| s.descending);
        let dir = direction(descending);
        order.extend(
            req.primary_key
                .iter()
                .map(|c| format!("{}{dir}", b.ident(c))),
        );
        if let Some(after) = &req.after {
            let op = if descending { "<" } else { ">" };
            let key = after_key(&mut b, engine, &req.primary_key, after, op)?;
            let grouped = engine == Engine::Mssql && !conditions.is_empty();
            conditions.push(if grouped { format!("({key})") } else { key });
            offset = 0;
        }
    } else {
        if let Some(sort) = &req.sort {
            order.push(format!(
                "{}{}",
                b.ident(&sort.column),
                direction(sort.descending)
            ));
        }
        let tiebreak = req
            .primary_key
            .iter()
            .filter(|c| req.sort.as_ref().is_none_or(|s| &s.column != *c));
        order.extend(tiebreak.map(|c| b.ident(c)));
    }
    let mut sql = format!("SELECT * FROM {}", req.table.quoted(engine));
    if !conditions.is_empty() {
        sql.push_str(&format!(" WHERE {}", conditions.join(" AND ")));
    }
    if !order.is_empty() {
        sql.push_str(&format!(" ORDER BY {}", order.join(", ")));
    }
    sql.push_str(&page(engine, !order.is_empty(), offset, req.limit));
    finish(engine, sql, b.params)
}

pub(crate) fn rows_sql(
    engine: Engine,
    req: &RowsRequest,
    types: &ColumnTypes,
) -> Result<Built, DbError> {
    select(engine, req, types, Render::Bind)
}

pub(crate) fn query_text(
    engine: Engine,
    req: &RowsRequest,
    types: &ColumnTypes,
) -> Result<String, DbError> {
    let first = RowsRequest {
        after: None,
        offset: 0,
        ..req.clone()
    };
    Ok(select(engine, &first, types, Render::Display)?.sql)
}

// Schema, table and estimate expressions, then a source that ends in a WHERE clause.
fn estimate_parts(engine: Engine) -> Option<[&'static str; 4]> {
    match engine {
        Engine::Postgres => Some([
            "n.nspname",
            "c.relname",
            "c.reltuples::bigint",
            "FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
             WHERE c.relkind IN ('r', 'm', 'p')",
        ]),
        Engine::Mysql | Engine::Mariadb => Some([
            "TABLE_SCHEMA",
            "TABLE_NAME",
            "TABLE_ROWS",
            "FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE = 'BASE TABLE'",
        ]),
        Engine::Mssql => Some([
            "s.name",
            "o.name",
            "(SELECT SUM(p.rows) FROM sys.partitions p \
             WHERE p.object_id = o.object_id AND p.index_id IN (0, 1))",
            "FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id WHERE o.type = 'U'",
        ]),
        Engine::Sqlite => None,
    }
}

pub(crate) fn estimate_sql(
    engine: Engine,
    table: &TableRef,
) -> Option<(String, Vec<Option<String>>)> {
    let [schema, name, estimate, source] = estimate_parts(engine)?;
    let (first, second) = match engine {
        Engine::Postgres => ("$1", "$2"),
        Engine::Mssql => ("@P1", "@P2"),
        Engine::Mysql | Engine::Mariadb | Engine::Sqlite => ("?", "?"),
    };
    let sql = format!("SELECT {estimate} {source} AND {schema} = {first} AND {name} = {second}");
    Some((
        sql,
        vec![Some(table.schema.clone()), Some(table.table.clone())],
    ))
}

pub(crate) fn all_estimates_sql(engine: Engine, scope: &str) -> Option<String> {
    let [schema, name, estimate, source] = estimate_parts(engine)?;
    Some(format!(
        "SELECT {schema}, {name}, {estimate} {source} AND {scope}"
    ))
}

pub(crate) fn count_sql(
    engine: Engine,
    table: &TableRef,
    filter: &RowFilter,
    types: &ColumnTypes,
) -> Result<Built, DbError> {
    let mut b = Builder::new(engine, types, Render::Bind);
    let count = if engine == Engine::Mssql {
        "COUNT_BIG(*)"
    } else {
        "COUNT(*)"
    };
    let mut sql = format!("SELECT {count} FROM {}", table.quoted(engine));
    if let Some(condition) = filter_sql(&mut b, engine, filter, types)? {
        sql.push_str(&format!(" WHERE {condition}"));
    }
    finish(engine, sql, b.params)
}

pub(crate) fn values_sql(
    engine: Engine,
    target: &EditTarget,
    column: &str,
    keys: &[RowValues],
    types: &ColumnTypes,
) -> Result<Built, DbError> {
    let mut b = Builder::new(engine, types, Render::Bind);
    known(types, column)?;
    if target.primary_key.is_empty() {
        return Err(invalid(
            "Looking up a value needs the table's primary key".to_owned(),
        ));
    }
    let mut matches = Vec::new();
    for key in keys {
        let mut parts = Vec::new();
        for pk in &target.primary_key {
            let value = key
                .get(pk)
                .ok_or_else(|| invalid(format!("Missing key column {pk}")))?;
            parts.push(b.assign(pk, value)?);
        }
        matches.push(format!("({})", parts.join(" AND ")));
    }
    let mut selected: Vec<String> = target.primary_key.iter().map(|c| b.ident(c)).collect();
    selected.push(b.ident(column));
    let sql = format!(
        "SELECT {} FROM {} WHERE {}",
        selected.join(", "),
        b.table(target),
        matches.join(" OR ")
    );
    finish(engine, sql, b.params)
}

#[cfg(test)]
mod tests {
    use super::*;
    use Engine::*;

    fn types(pairs: &[(&str, &str)]) -> ColumnTypes {
        pairs
            .iter()
            .map(|(c, t)| ((*c).to_owned(), (*t).to_owned()))
            .collect()
    }

    fn table(schema: &str, name: &str) -> TableRef {
        TableRef {
            schema: schema.into(),
            table: name.into(),
            qualify: true,
        }
    }

    fn request(engine_table: TableRef, key: &[&str]) -> RowsRequest {
        RowsRequest {
            table: engine_table,
            primary_key: key.iter().map(|c| (*c).to_owned()).collect(),
            sort: None,
            after: None,
            offset: 0,
            limit: 500,
            filter: RowFilter::default(),
        }
    }

    fn cond(column: &str, op: FilterOp, values: &[&str]) -> Condition {
        Condition::Column {
            column: column.into(),
            op,
            values: values.iter().map(|v| (*v).to_owned()).collect(),
        }
    }

    fn filter(conditions: Vec<Condition>, where_text: &str) -> RowFilter {
        RowFilter {
            conditions,
            where_text: where_text.into(),
        }
    }

    fn condition(
        engine: Engine,
        ty: &ColumnTypes,
        conditions: Vec<Condition>,
    ) -> Result<Built, DbError> {
        let mut b = Builder::new(engine, ty, Render::Bind);
        let sql = filter_sql(&mut b, engine, &filter(conditions, ""), ty)?.unwrap_or_default();
        Ok(Built {
            sql,
            params: b.params,
        })
    }

    fn params(values: &[&str]) -> Vec<Option<String>> {
        values.iter().map(|v| Some((*v).to_owned())).collect()
    }

    fn sort(column: &str, descending: bool) -> Option<SortKey> {
        Some(SortKey {
            column: column.into(),
            descending,
        })
    }

    fn after(values: &[&str]) -> Option<Vec<Option<String>>> {
        Some(params(values))
    }

    fn sql(engine: Engine, req: &RowsRequest, types: &ColumnTypes) -> Built {
        rows_sql(engine, req, types).unwrap()
    }

    #[test]
    fn postgres_keyset_casts_and_compares_rows() {
        let ty = types(&[
            ("id", "integer"),
            ("at", "timestamp without time zone"),
            ("name", "text"),
        ]);
        let mut req = request(table("public", "t"), &["id", "at"]);
        assert_eq!(
            sql(Postgres, &req, &ty).sql,
            "SELECT * FROM \"public\".\"t\" ORDER BY \"id\", \"at\" LIMIT 500"
        );
        req.after = after(&["7", "2026-01-01T00:00:00"]);
        req.offset = 500;
        let built = sql(Postgres, &req, &ty);
        assert_eq!(
            built.sql,
            "SELECT * FROM \"public\".\"t\" WHERE (\"id\", \"at\") > (CAST($1 AS integer), \
             CAST($2 AS timestamp without time zone)) ORDER BY \"id\", \"at\" LIMIT 500"
        );
        assert_eq!(built.params, params(&["7", "2026-01-01T00:00:00"]));
    }

    #[test]
    fn mysql_and_sqlite_compare_rows() {
        let ty = types(&[("a", "int"), ("b", "varchar")]);
        let mut req = request(table("shop", "t"), &["a", "b"]);
        req.after = after(&["1", "x"]);
        assert_eq!(
            sql(Mysql, &req, &ty).sql,
            "SELECT * FROM `shop`.`t` WHERE (`a`, `b`) > (CAST(? AS DECIMAL(65,0)), ?) ORDER BY `a`, `b` LIMIT 500"
        );
        let lite = types(&[("a", "INTEGER"), ("b", "TEXT")]);
        let req = RowsRequest {
            table: TableRef {
                qualify: false,
                ..table("main", "t")
            },
            ..req
        };
        assert_eq!(
            sql(Sqlite, &req, &lite).sql,
            "SELECT * FROM \"t\" WHERE (\"a\", \"b\") > (?, ?) ORDER BY \"a\", \"b\" LIMIT 500"
        );
    }

    #[test]
    fn key_values_compare_the_way_their_columns_sort() {
        let ms = types(&[("a", "varchar"), ("b", "nvarchar")]);
        let mut req = request(table("dbo", "t"), &["a", "b"]);
        req.after = after(&["a-c", "x"]);
        assert_eq!(
            sql(Mssql, &req, &ms).sql,
            "SELECT * FROM [dbo].[t] WHERE [a] > CAST(@P1 AS varchar(8000)) OR \
             ([a] = CAST(@P2 AS varchar(8000)) AND [b] > @P3) ORDER BY [a], [b] OFFSET 0 ROWS FETCH NEXT 500 ROWS ONLY"
        );
        let my = types(&[("big", "bigint"), ("price", "decimal")]);
        let mut req = request(table("shop", "t"), &["big", "price"]);
        req.after = after(&["9007199254740993", "1.50"]);
        assert_eq!(
            sql(Mysql, &req, &my).sql,
            "SELECT * FROM `shop`.`t` WHERE (`big`, `price`) > (CAST(? AS DECIMAL(65,0)), CAST(? AS DECIMAL(65,30))) \
             ORDER BY `big`, `price` LIMIT 500"
        );
    }

    #[test]
    fn mysql_enum_and_set_keys_page_by_offset() {
        let req = request(table("shop", "t"), &["state"]);
        assert!(!keyset(Mariadb, &req, &types(&[("state", "enum")])));
        assert!(!keyset(Mysql, &req, &types(&[("state", "set")])));
        assert!(keyset(Mysql, &req, &types(&[("state", "varchar")])));
    }

    #[test]
    fn mssql_keyset_expands_the_comparison() {
        let ty = types(&[("a", "int"), ("b", "nvarchar")]);
        let mut req = request(table("dbo", "t"), &["a", "b"]);
        req.after = after(&["1", "x"]);
        let built = sql(Mssql, &req, &ty);
        assert_eq!(
            built.sql,
            "SELECT * FROM [dbo].[t] WHERE [a] > @P1 OR ([a] = @P2 AND [b] > @P3) \
             ORDER BY [a], [b] OFFSET 0 ROWS FETCH NEXT 500 ROWS ONLY"
        );
        assert_eq!(built.params, params(&["1", "1", "x"]));
    }

    #[test]
    fn single_key_sort_descending_stays_keyset() {
        let ty = types(&[("id", "bigint")]);
        let mut req = request(table("public", "t"), &["id"]);
        req.sort = sort("id", true);
        req.after = after(&["900"]);
        req.offset = 500;
        assert!(keyset(Postgres, &req, &ty));
        assert_eq!(
            sql(Postgres, &req, &ty).sql,
            "SELECT * FROM \"public\".\"t\" WHERE (\"id\") < (CAST($1 AS bigint)) ORDER BY \"id\" DESC LIMIT 500"
        );
    }

    #[test]
    fn other_sort_pages_by_offset_with_key_tiebreak() {
        let ty = types(&[("id", "integer"), ("name", "text")]);
        let mut req = request(table("public", "t"), &["id"]);
        req.sort = sort("name", true);
        req.offset = 1000;
        assert!(!keyset(Postgres, &req, &ty));
        let built = sql(Postgres, &req, &ty);
        assert_eq!(
            built.sql,
            "SELECT * FROM \"public\".\"t\" ORDER BY \"name\" DESC, \"id\" LIMIT 500 OFFSET 1000"
        );
        assert!(built.params.is_empty());
    }

    #[test]
    fn keys_that_lose_precision_or_have_no_type_page_by_offset() {
        let mut req = request(table("public", "t"), &["f"]);
        assert!(!keyset(
            Postgres,
            &req,
            &types(&[("f", "double precision")])
        ));
        req.table.schema = "main".into();
        assert!(!keyset(Sqlite, &req, &types(&[("f", "")])));
        req.after = after(&["1.5"]);
        req.offset = 500;
        assert_eq!(
            sql(Sqlite, &req, &types(&[("f", "")])).sql,
            "SELECT * FROM \"main\".\"t\" ORDER BY \"f\" LIMIT 500 OFFSET 500"
        );
    }

    #[test]
    fn keyless_tables_page_by_offset() {
        let ty = types(&[("a", "int")]);
        let mut req = request(table("dbo", "t"), &[]);
        req.offset = 500;
        assert_eq!(
            sql(Mssql, &req, &ty).sql,
            "SELECT * FROM [dbo].[t] ORDER BY (SELECT NULL) OFFSET 500 ROWS FETCH NEXT 500 ROWS ONLY"
        );
        assert_eq!(
            sql(Mysql, &req, &ty).sql,
            "SELECT * FROM `dbo`.`t` LIMIT 500 OFFSET 500"
        );
        req.sort = sort("a", false);
        assert_eq!(
            sql(Mssql, &req, &ty).sql,
            "SELECT * FROM [dbo].[t] ORDER BY [a] OFFSET 500 ROWS FETCH NEXT 500 ROWS ONLY"
        );
    }

    #[test]
    fn quotes_odd_names() {
        let mut req = request(table("public", "Order Lines"), &["Order Id"]);
        req.after = after(&["3"]);
        let ty = types(&[("Order Id", "integer")]);
        assert!(sql(Postgres, &req, &ty)
            .sql
            .starts_with("SELECT * FROM \"public\".\"Order Lines\" WHERE (\"Order Id\") > "));
        let mut my = request(table("shop", "my`tbl"), &["k`ey"]);
        my.after = after(&["3"]);
        let my_ty = types(&[("k`ey", "int")]);
        assert!(sql(Mysql, &my, &my_ty)
            .sql
            .starts_with("SELECT * FROM `shop`.`my``tbl` WHERE (`k``ey`) > "));
        let ms = request(table("dbo", "x]y"), &[]);
        assert!(sql(Mssql, &ms, &ty)
            .sql
            .starts_with("SELECT * FROM [dbo].[x]]y] "));
    }

    #[test]
    fn refuses_unknown_columns() {
        let ty = types(&[("id", "integer")]);
        let mut req = request(table("public", "t"), &["id"]);
        req.sort = sort("nope", false);
        assert!(rows_sql(Postgres, &req, &ty).is_err());
        let keyed = request(table("public", "t"), &["missing"]);
        assert!(rows_sql(Postgres, &keyed, &ty).is_err());
        let mut short = request(table("public", "t"), &["id"]);
        short.after = Some(Vec::new());
        assert!(rows_sql(Postgres, &short, &ty).is_err());
    }

    #[test]
    fn counts_and_estimates_per_engine() {
        let t = table("dbo", "t");
        let none = RowFilter::default();
        let count = |engine| count_sql(engine, &t, &none, &types(&[])).unwrap();
        assert_eq!(count(Mssql).sql, "SELECT COUNT_BIG(*) FROM [dbo].[t]");
        assert_eq!(count(Postgres).sql, "SELECT COUNT(*) FROM \"dbo\".\"t\"");
        assert!(count(Postgres).params.is_empty());
        let names = vec![Some("dbo".to_owned()), Some("t".to_owned())];
        let (sql, params) = estimate_sql(Mssql, &t).unwrap();
        assert!(sql.ends_with("AND s.name = @P1 AND o.name = @P2"), "{sql}");
        assert_eq!(params, names);
        let (sql, params) = estimate_sql(Postgres, &t).unwrap();
        assert!(
            sql.ends_with("AND n.nspname = $1 AND c.relname = $2"),
            "{sql}"
        );
        assert_eq!(params, names);
        assert!(estimate_sql(Sqlite, &t).is_none());
    }

    #[test]
    fn values_sql_matches_each_key() {
        let ty = types(&[("id", "integer"), ("line", "text"), ("note", "text")]);
        let target = EditTarget {
            schema: "public".into(),
            table: "t".into(),
            primary_key: vec!["id".into(), "line".into()],
        };
        let key = |id: &str, line: &str| {
            RowValues::from([
                ("id".to_owned(), Some(id.to_owned())),
                ("line".to_owned(), Some(line.to_owned())),
            ])
        };
        let built = values_sql(
            Postgres,
            &target,
            "note",
            &[key("1", "a"), key("2", "b")],
            &ty,
        )
        .unwrap();
        assert_eq!(
            built.sql,
            "SELECT \"id\", \"line\", \"note\" FROM \"public\".\"t\" WHERE \
             (\"id\" = CAST($1 AS integer) AND \"line\" = CAST($2 AS text)) OR \
             (\"id\" = CAST($3 AS integer) AND \"line\" = CAST($4 AS text))"
        );
        assert_eq!(built.params.len(), 4);
        assert!(values_sql(Postgres, &target, "nope", &[key("1", "a")], &ty).is_err());
    }

    #[test]
    fn filters_bind_values_and_and_with_the_keyset() {
        let ty = types(&[("id", "integer"), ("status", "text"), ("amount", "numeric")]);
        let mut req = request(table("public", "t"), &["id"]);
        req.after = after(&["10"]);
        req.filter = filter(vec![cond("status", FilterOp::Eq, &["paid"])], "");
        let built = sql(Postgres, &req, &ty);
        assert_eq!(
            built.sql,
            "SELECT * FROM \"public\".\"t\" WHERE \"status\" = CAST($1 AS text) \
             AND (\"id\") > (CAST($2 AS integer)) ORDER BY \"id\" LIMIT 500"
        );
        assert_eq!(built.params, params(&["paid", "10"]));
        req.filter.where_text = "  amount > 5 ".into();
        assert_eq!(
            sql(Postgres, &req, &ty).sql,
            "SELECT * FROM \"public\".\"t\" WHERE \"status\" = CAST($1 AS text) \
             AND (amount > 5) AND (\"id\") > (CAST($2 AS integer)) ORDER BY \"id\" LIMIT 500"
        );
        let ms = types(&[("a", "int"), ("b", "nvarchar"), ("status", "nvarchar")]);
        let mut req = request(table("dbo", "t"), &["a", "b"]);
        req.after = after(&["1", "x"]);
        req.filter = filter(vec![cond("status", FilterOp::Ne, &["void"])], "");
        let built = sql(Mssql, &req, &ms);
        assert_eq!(
            built.sql,
            "SELECT * FROM [dbo].[t] WHERE [status] <> @P1 AND ([a] > @P2 OR ([a] = @P3 AND [b] > @P4)) \
             ORDER BY [a], [b] OFFSET 0 ROWS FETCH NEXT 500 ROWS ONLY"
        );
        assert_eq!(built.params, params(&["void", "1", "1", "x"]));
    }

    #[test]
    fn contains_escapes_like_wildcards_per_engine() {
        let wild = "50%_a![b";
        let pg = condition(
            Postgres,
            &types(&[("note", "text")]),
            vec![cond("note", FilterOp::Contains, &[wild])],
        )
        .unwrap();
        assert_eq!(pg.sql, "\"note\" ILIKE $1 ESCAPE '!'");
        assert_eq!(pg.params, params(&["%50!%!_a!!![b%"]));
        let my = condition(
            Mysql,
            &types(&[("note", "text")]),
            vec![cond("note", FilterOp::NotContains, &[wild])],
        )
        .unwrap();
        assert_eq!(my.sql, "LOWER(`note`) NOT LIKE LOWER(?) ESCAPE '!'");
        let ms = condition(
            Mssql,
            &types(&[("n", "int")]),
            vec![
                cond("n", FilterOp::StartsWith, &["4_"]),
                cond("n", FilterOp::EndsWith, &["2"]),
            ],
        )
        .unwrap();
        assert_eq!(
            ms.sql,
            "LOWER(CAST([n] AS nvarchar(max))) LIKE LOWER(@P1) ESCAPE '!' \
             AND LOWER(CAST([n] AS nvarchar(max))) LIKE LOWER(@P2) ESCAPE '!'"
        );
        assert_eq!(ms.params, params(&["4!_%", "%2"]));
        let lite = condition(
            Sqlite,
            &types(&[("n", "INTEGER")]),
            vec![cond("n", FilterOp::Contains, &["7"])],
        )
        .unwrap();
        assert_eq!(
            lite.sql,
            "LOWER(CAST(\"n\" AS TEXT)) LIKE LOWER(?) ESCAPE '!'"
        );
        let shown = condition(
            Mssql,
            &types(&[("at", "datetime2"), ("f", "float")]),
            vec![
                cond("at", FilterOp::Contains, &["2026"]),
                cond("f", FilterOp::Contains, &["1.5"]),
            ],
        )
        .unwrap();
        assert_eq!(
            shown.sql,
            "LOWER(CONVERT(nvarchar(max), [at], 121)) LIKE LOWER(@P1) ESCAPE '!' \
             AND LOWER(CONVERT(nvarchar(max), [f], 3)) LIKE LOWER(@P2) ESCAPE '!'"
        );
        let binary = types(&[("raw", "varbinary")]);
        let refused = condition(
            Mssql,
            &binary,
            vec![cond("raw", FilterOp::Contains, &["a"])],
        );
        assert!(refused.is_err());
    }

    #[test]
    fn only_unordered_types_compare_text_forms() {
        let pg = types(&[
            ("doc", "json"),
            ("data", "jsonb"),
            ("n", "integer"),
            ("price", "double precision"),
        ]);
        let got = condition(
            Postgres,
            &pg,
            vec![
                cond("doc", FilterOp::Eq, &["{\"a\": 1}"]),
                cond("data", FilterOp::Eq, &["{\"a\": 1}"]),
                cond("n", FilterOp::Between, &["1", "9"]),
                cond("n", FilterOp::NotIn, &["3", "4"]),
                cond("price", FilterOp::Gt, &["9"]),
                cond("doc", FilterOp::IsNull, &[]),
            ],
        )
        .unwrap();
        assert_eq!(
            got.sql,
            "CAST(\"doc\" AS text) = $1 \
             AND \"data\" = CAST($2 AS jsonb) \
             AND \"n\" BETWEEN CAST($3 AS integer) AND CAST($4 AS integer) \
             AND \"n\" NOT IN (CAST($5 AS integer), CAST($6 AS integer)) \
             AND \"price\" > CAST($7 AS double precision) \
             AND \"doc\" IS NULL"
        );
        assert_eq!(
            got.params,
            params(&["{\"a\": 1}", "{\"a\": 1}", "1", "9", "3", "4", "9"])
        );
        let ms = condition(
            Mssql,
            &types(&[("f", "float"), ("x", "xml"), ("code", "varchar")]),
            vec![
                cond("f", FilterOp::Gt, &["9"]),
                cond("x", FilterOp::Eq, &["<a/>"]),
                cond("code", FilterOp::Eq, &["A1"]),
            ],
        )
        .unwrap();
        assert_eq!(
            ms.sql,
            "[f] > @P1 AND CAST([x] AS nvarchar(max)) = @P2 \
             AND [code] = CAST(@P3 AS varchar(8000))"
        );
    }

    #[test]
    fn mysql_compares_integers_exactly() {
        let ty = types(&[("big", "bigint"), ("p", "point")]);
        let got = condition(
            Mysql,
            &ty,
            vec![
                cond("big", FilterOp::Eq, &["9007199254740993"]),
                cond("p", FilterOp::IsNotNull, &[]),
            ],
        )
        .unwrap();
        assert_eq!(
            got.sql,
            "`big` = CAST(? AS DECIMAL(65,0)) AND `p` IS NOT NULL"
        );
        let point = condition(Mysql, &ty, vec![cond("p", FilterOp::Eq, &["x"])]).unwrap();
        assert_eq!(point.sql, "`p` = ?");
    }

    #[test]
    fn mysql_compares_bits_as_numbers() {
        let ty = types(&[("flag", "bit")]);
        let got = condition(Mysql, &ty, vec![cond("flag", FilterOp::Eq, &["1"])]).unwrap();
        assert_eq!(got.sql, "`flag` = CAST(? AS UNSIGNED)");
        assert_eq!(got.params, params(&["1"]));
        let ms = condition(Mssql, &ty, vec![cond("flag", FilterOp::Eq, &["1"])]).unwrap();
        assert_eq!(ms.sql, "[flag] = @P1");
    }

    #[test]
    fn operator_value_counts_are_checked() {
        let ty = types(&[("n", "int")]);
        let refused = |op, values: &[&str]| condition(Mysql, &ty, vec![cond("n", op, values)]);
        assert!(refused(FilterOp::Between, &["1"]).is_err());
        assert!(refused(FilterOp::In, &[]).is_err());
        assert!(refused(FilterOp::IsNull, &["1"]).is_err());
        assert!(refused(FilterOp::Eq, &[]).is_err());
        assert!(refused(FilterOp::Gt, &["1", "2"]).is_err());
        let many: Vec<String> = (0..1001).map(|n| n.to_string()).collect();
        let many: Vec<&str> = many.iter().map(String::as_str).collect();
        let err = refused(FilterOp::NotIn, &many[..]).unwrap_err();
        assert!(err.message.contains("lists more than 1,000 values"));
        assert_eq!(
            refused(FilterOp::In, &many[..1000]).unwrap().params.len(),
            1000
        );
        assert!(condition(Mysql, &ty, vec![cond("ghost", FilterOp::Eq, &["1"])]).is_err());
        let lists = || -> Vec<Condition> {
            (0..3)
                .map(|_| cond("n", FilterOp::In, &many[..1000]))
                .collect()
        };
        let t = table("dbo", "t");
        let err = count_sql(Mssql, &t, &filter(lists(), ""), &ty).unwrap_err();
        assert!(err.message.contains("2,100"), "{}", err.message);
        assert_eq!(
            count_sql(Postgres, &t, &filter(lists(), ""), &ty)
                .unwrap()
                .params
                .len(),
            3000
        );
    }

    #[test]
    fn search_skips_columns_that_cannot_be_text() {
        let ty = types(&[
            ("name", "nvarchar"),
            ("shape", "geography"),
            ("blob", "varbinary"),
            ("n", "int"),
        ]);
        let search = || Condition::Search { text: "x%".into() };
        let got = condition(Mssql, &ty, vec![search()]).unwrap();
        assert_eq!(
            got.sql,
            "(LOWER(CAST([n] AS nvarchar(max))) LIKE LOWER(@P1) ESCAPE '!' \
             OR LOWER([name]) LIKE LOWER(@P2) ESCAPE '!')"
        );
        assert_eq!(got.params, params(&["%x!%%", "%x!%%"]));
        let blank = Condition::Search { text: "  ".into() };
        assert!(condition(Mssql, &ty, vec![blank]).is_err());
        let binary = types(&[("blob", "varbinary")]);
        let err = condition(Mssql, &binary, vec![search()]).unwrap_err();
        assert_eq!(
            err.message,
            "No column of this table can be searched as text"
        );
    }

    #[test]
    fn count_and_query_text_share_the_filter() {
        let ty = types(&[("id", "int"), ("name", "varchar")]);
        let mut req = request(table("shop", "t"), &["id"]);
        req.filter = filter(vec![cond("name", FilterOp::Eq, &["O'Brien"])], "id > 2");
        let count = count_sql(Mysql, &req.table, &req.filter, &ty).unwrap();
        assert_eq!(
            count.sql,
            "SELECT COUNT(*) FROM `shop`.`t` WHERE `name` = ? AND (id > 2)"
        );
        assert_eq!(count.params, params(&["O'Brien"]));
        assert_eq!(
            sql(Mysql, &req, &ty).sql,
            "SELECT * FROM `shop`.`t` WHERE `name` = ? AND (id > 2) ORDER BY `id` LIMIT 500"
        );
        req.after = after(&["7"]);
        req.offset = 500;
        assert_eq!(
            query_text(Mysql, &req, &ty).unwrap(),
            "SELECT * FROM `shop`.`t` WHERE `name` = 'O''Brien' AND (id > 2) ORDER BY `id` LIMIT 500"
        );
    }

    #[test]
    fn serde_shapes() {
        let column: Condition =
            serde_json::from_str(r#"{"kind":"column","column":"a","op":"notIn","values":["1"]}"#)
                .unwrap();
        assert_eq!(column, cond("a", FilterOp::NotIn, &["1"]));
        let search: Condition = serde_json::from_str(r#"{"kind":"search","text":"x"}"#).unwrap();
        assert_eq!(search, Condition::Search { text: "x".into() });
        let req: RowsRequest = serde_json::from_str(
            r#"{"table":{"schema":"public","table":"t","qualify":true},"primaryKey":[],
                "sort":null,"after":null,"offset":0,"limit":10}"#,
        )
        .unwrap();
        assert!(req.filter.is_empty());
        let parsed: RowFilter =
            serde_json::from_str(r#"{"conditions":[],"whereText":"a = 1"}"#).unwrap();
        assert_eq!(parsed, filter(Vec::new(), "a = 1"));
        assert!(!parsed.is_empty() && filter(Vec::new(), "  ").is_empty());
    }
}
