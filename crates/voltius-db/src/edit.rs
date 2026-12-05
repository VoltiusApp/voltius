use crate::export::{is_money, string_literal};
use crate::sql::{quote_ident, quote_qualified};
use crate::{DbError, DbErrorKind, Engine, TableRef};
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditTarget {
    pub schema: String,
    pub table: String,
    pub primary_key: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeKind {
    Insert,
    Update,
    Delete,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ValueKind {
    Int,
    Float,
    Text,
}

/// Column name to its value as text, `None` for NULL.
pub type RowValues = BTreeMap<String, Option<String>>;

#[derive(Debug, Clone, Deserialize)]
pub struct RowChange {
    pub kind: ChangeKind,
    #[serde(default)]
    pub key: RowValues,
    #[serde(default)]
    pub values: RowValues,
    #[serde(default)]
    pub original: RowValues,
    /// The loaded row's value kinds, which an untyped SQLite column keeps.
    #[serde(default)]
    pub kinds: BTreeMap<String, ValueKind>,
}

pub(crate) type ColumnTypes = HashMap<String, String>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Render {
    Bind,
    Display,
}

#[derive(Debug, PartialEq)]
pub(crate) struct Built {
    pub sql: String,
    pub params: Vec<Option<String>>,
}

fn is_mysql(engine: Engine) -> bool {
    matches!(engine, Engine::Mysql | Engine::Mariadb)
}

/// Values of these types don't survive a text round trip, so no check compares them.
pub(crate) fn comparable(engine: Engine, type_name: &str) -> bool {
    let ty = type_name.trim().to_ascii_lowercase();
    match engine {
        Engine::Sqlite => {
            ty.contains("int") || !["real", "floa", "doub"].iter().any(|f| ty.contains(f))
        }
        Engine::Mssql => !matches!(
            ty.as_str(),
            "float"
                | "real"
                | "xml"
                | "text"
                | "ntext"
                | "image"
                | "sql_variant"
                | "geography"
                | "geometry"
                | "hierarchyid"
        ),
        Engine::Postgres | Engine::Mysql | Engine::Mariadb => !matches!(
            ty.as_str(),
            "float" | "double" | "real" | "double precision"
        ),
    }
}

pub(crate) fn is_text(engine: Engine, type_name: &str) -> bool {
    let ty = type_name.trim().to_ascii_lowercase();
    match engine {
        Engine::Mysql | Engine::Mariadb => matches!(
            ty.as_str(),
            "char" | "varchar" | "tinytext" | "text" | "mediumtext" | "longtext" | "enum" | "set"
        ),
        Engine::Mssql => matches!(ty.as_str(), "char" | "varchar" | "nchar" | "nvarchar"),
        Engine::Postgres => matches!(
            ty.as_str(),
            "text" | "character varying" | "varchar" | "character" | "char" | "bpchar" | "citext"
        ),
        Engine::Sqlite => ["char", "clob", "text"].iter().any(|t| ty.contains(t)),
    }
}

pub(crate) fn column_types_sql(engine: Engine) -> &'static str {
    match engine {
        Engine::Postgres => {
            "SELECT a.attname, format_type(a.atttypid, -1) FROM pg_catalog.pg_attribute a \
             JOIN pg_catalog.pg_class c ON c.oid = a.attrelid \
             JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
             WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped"
        }
        Engine::Mysql | Engine::Mariadb => {
            "SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS \
             WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?"
        }
        Engine::Mssql => {
            "SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS \
             WHERE TABLE_SCHEMA = @P1 AND TABLE_NAME = @P2"
        }
        Engine::Sqlite => "SELECT name, type FROM pragma_table_xinfo(?2, ?1)",
    }
}

/// The schema an unqualified table name resolves to on this session, NULL when none does.
pub(crate) fn schema_lookup(engine: Engine, table: &str) -> (&'static str, Vec<Option<String>>) {
    match engine {
        Engine::Postgres => (
            "SELECT n.nspname FROM pg_catalog.pg_class c \
             JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
             WHERE c.oid = to_regclass($1)",
            vec![Some(quote_ident(engine, table))],
        ),
        Engine::Mssql => (
            "SELECT OBJECT_SCHEMA_NAME(OBJECT_ID(@P1))",
            vec![Some(quote_ident(engine, table))],
        ),
        Engine::Mysql | Engine::Mariadb => ("SELECT DATABASE()", Vec::new()),
        Engine::Sqlite => ("SELECT 'main'", Vec::new()),
    }
}

pub(crate) fn invalid(message: String) -> DbError {
    DbError::new(DbErrorKind::Other, message)
}

pub(crate) fn column_type<'t>(types: &'t ColumnTypes, column: &str) -> Result<&'t str, DbError> {
    let ty = types.get(column);
    let ty = ty.ok_or_else(|| invalid(format!("Column {column} is not in the table")))?;
    Ok(ty.as_str())
}

// Triggers add their own counts to the done tokens; @@ROWCOUNT is this statement's.
fn counted(engine: Engine, sql: String) -> String {
    match engine {
        Engine::Mssql => format!("{sql}; SELECT @@ROWCOUNT"),
        _ => sql,
    }
}

pub(crate) fn delete_all(engine: Engine, table: &TableRef) -> String {
    counted(engine, format!("DELETE FROM {}", table.quoted(engine)))
}

static NO_KINDS: BTreeMap<String, ValueKind> = BTreeMap::new();

pub(crate) struct Builder<'a> {
    engine: Engine,
    types: &'a ColumnTypes,
    kinds: &'a BTreeMap<String, ValueKind>,
    render: Render,
    pub(crate) params: Vec<Option<String>>,
}

impl<'a> Builder<'a> {
    pub(crate) fn new(engine: Engine, types: &'a ColumnTypes, render: Render) -> Self {
        Self::with_kinds(engine, types, &NO_KINDS, render)
    }

    fn with_kinds(
        engine: Engine,
        types: &'a ColumnTypes,
        kinds: &'a BTreeMap<String, ValueKind>,
        render: Render,
    ) -> Self {
        Self {
            engine,
            types,
            kinds,
            render,
            params: Vec::new(),
        }
    }

    pub(crate) fn ident(&self, name: &str) -> String {
        quote_ident(self.engine, name)
    }

    pub(crate) fn table(&self, target: &EditTarget) -> String {
        quote_qualified(self.engine, &target.schema, &target.table)
    }

    pub(crate) fn type_of(&self, column: &str) -> Result<&str, DbError> {
        column_type(self.types, column)
    }

    // An untyped SQLite column stores what it's given, so a number has to arrive as one.
    fn sqlite_cast(&self, column: &str, value: Option<&str>) -> Option<&'static str> {
        let value = value?;
        match self.kinds.get(column)? {
            ValueKind::Int if value.parse::<i64>().is_ok() => Some("INTEGER"),
            ValueKind::Float if value.parse::<f64>().is_ok() => Some("REAL"),
            _ => None,
        }
    }

    fn slot(&mut self, value: Option<&str>) -> String {
        match self.render {
            Render::Display => {
                value.map_or_else(|| "NULL".to_owned(), |v| string_literal(self.engine, v))
            }
            Render::Bind => {
                self.params.push(value.map(str::to_owned));
                let n = self.params.len();
                match self.engine {
                    Engine::Postgres => format!("${n}"),
                    Engine::Mssql => format!("@P{n}"),
                    Engine::Mysql | Engine::Mariadb | Engine::Sqlite => "?".to_owned(),
                }
            }
        }
    }

    pub(crate) fn text(&mut self, value: &str) -> String {
        self.slot(Some(value))
    }

    pub(crate) fn value(&mut self, column: &str, value: Option<&str>) -> Result<String, DbError> {
        let ty = self.type_of(column)?.to_owned();
        let slot = self.slot(value);
        let money = is_money(self.engine, &ty);
        let cast = match self.engine {
            Engine::Postgres if money => Some("numeric"),
            Engine::Postgres => Some(ty.as_str()),
            Engine::Mysql | Engine::Mariadb if ty.eq_ignore_ascii_case("json") => Some("JSON"),
            Engine::Sqlite if ty.trim().is_empty() => self.sqlite_cast(column, value),
            _ => None,
        };
        let cast = match cast {
            Some(cast) => format!("CAST({slot} AS {cast})"),
            None => slot,
        };
        Ok(if money {
            format!("CAST({cast} AS money)")
        } else {
            cast
        })
    }

    pub(crate) fn assign(
        &mut self,
        column: &str,
        value: &Option<String>,
    ) -> Result<String, DbError> {
        let value = self.value(column, value.as_deref())?;
        Ok(format!("{} = {value}", self.ident(column)))
    }

    // PostgreSQL compares text forms: json, xml and point have no equality operator.
    // MySQL and SQL Server compare text by bytes, past case, accents and trailing spaces.
    fn unchanged(&mut self, column: &str, original: &Option<String>) -> Result<String, DbError> {
        let col = self.ident(column);
        let text = is_text(self.engine, self.type_of(column)?);
        let v = self.value(column, original.as_deref())?;
        Ok(match self.engine {
            Engine::Postgres => {
                format!("CAST({col} AS text) IS NOT DISTINCT FROM CAST({v} AS text)")
            }
            Engine::Mysql | Engine::Mariadb if text => {
                format!("BINARY CONVERT({col} USING utf8mb4) <=> BINARY CONVERT({v} USING utf8mb4)")
            }
            Engine::Mysql | Engine::Mariadb => format!("{col} <=> {v}"),
            Engine::Mssql if text => format!(
                "(({col} + N'|') COLLATE Latin1_General_BIN2 = ({v} + N'|') \
                 OR ({col} IS NULL AND {v} IS NULL))"
            ),
            Engine::Mssql => format!("({col} = {v} OR ({col} IS NULL AND {v} IS NULL))"),
            Engine::Sqlite => format!("{col} IS {v} COLLATE BINARY"),
        })
    }

    fn filter(&mut self, target: &EditTarget, change: &RowChange) -> Result<String, DbError> {
        let mut parts = Vec::new();
        for column in &target.primary_key {
            let key = change.key.get(column);
            let key = key.ok_or_else(|| invalid(format!("Missing key column {column}")))?;
            parts.push(self.assign(column, key)?);
        }
        for (column, original) in &change.original {
            if target.primary_key.contains(column) {
                continue;
            }
            if comparable(self.engine, self.type_of(column)?) {
                parts.push(self.unchanged(column, original)?);
            }
        }
        Ok(parts.join(" AND "))
    }

    fn statement(&mut self, target: &EditTarget, change: &RowChange) -> Result<String, DbError> {
        let table = self.table(target);
        let values = &change.values;
        let sql = match change.kind {
            ChangeKind::Insert if values.is_empty() && is_mysql(self.engine) => {
                format!("INSERT INTO {table} () VALUES ()")
            }
            ChangeKind::Insert if values.is_empty() => {
                format!("INSERT INTO {table} DEFAULT VALUES")
            }
            ChangeKind::Insert => {
                let columns: Vec<&String> = values.keys().collect();
                self.insert(&table, &columns, [values.values()], false, Self::text_cell)?
            }
            ChangeKind::Update if values.is_empty() => {
                return Err(invalid("An update must change a column".to_owned()))
            }
            ChangeKind::Update => {
                let sets = values.iter().map(|(c, v)| self.assign(c, v));
                let sets = sets.collect::<Result<Vec<_>, _>>()?.join(", ");
                let filter = self.filter(target, change)?;
                format!("UPDATE {table} SET {sets} WHERE {filter}")
            }
            ChangeKind::Delete => {
                format!("DELETE FROM {table} WHERE {}", self.filter(target, change)?)
            }
        };
        Ok(match self.render {
            Render::Bind => counted(self.engine, sql),
            Render::Display => sql,
        })
    }

    pub(crate) fn engine(&self) -> Engine {
        self.engine
    }

    /// `cell` writes one value of a row into the statement.
    pub(crate) fn insert<C, R>(
        &mut self,
        table: &str,
        columns: &[C],
        rows: impl IntoIterator<Item = R>,
        overriding: bool,
        mut cell: impl FnMut(&mut Self, &str, R::Item) -> Result<String, DbError>,
    ) -> Result<String, DbError>
    where
        C: AsRef<str>,
        R: IntoIterator,
    {
        let names: Vec<String> = columns.iter().map(|c| self.ident(c.as_ref())).collect();
        let mut tuples = Vec::new();
        for row in rows {
            let mut bound = Vec::new();
            for (column, value) in columns.iter().zip(row) {
                bound.push(cell(self, column.as_ref(), value)?);
            }
            tuples.push(format!("({})", bound.join(", ")));
        }
        Ok(format!(
            "INSERT INTO {table} ({}) {} {}",
            names.join(", "),
            values_keyword(overriding),
            tuples.join(", ")
        ))
    }

    fn text_cell(&mut self, column: &str, value: &Option<String>) -> Result<String, DbError> {
        self.value(column, value.as_deref())
    }

    pub(crate) fn built(self, sql: String) -> Built {
        Built {
            sql,
            params: self.params,
        }
    }
}

/// How a bound text value reaches its column.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Slot {
    /// Through the column's own conversion, as `Builder::value` writes it.
    Plain,
    /// Hex the engine decodes into bytes.
    Hex,
    Cast(&'static str),
}

impl Builder<'_> {
    pub(crate) fn bound(
        &mut self,
        column: &str,
        text: Option<&str>,
        slot: Slot,
    ) -> Result<String, DbError> {
        let hex = match slot {
            Slot::Plain => return self.value(column, text),
            Slot::Cast(ty) => return Ok(format!("CAST({} AS {ty})", self.slot(text))),
            Slot::Hex => self.slot(text),
        };
        Ok(match self.engine {
            Engine::Postgres => format!("CAST({hex} AS bytea)"),
            Engine::Mysql | Engine::Mariadb => format!("UNHEX({hex})"),
            Engine::Mssql => format!("CONVERT(varbinary(max), {hex}, 2)"),
            Engine::Sqlite => format!("unhex({hex})"),
        })
    }
}

/// PostgreSQL takes a value for an identity column that always generates only by override.
pub(crate) fn values_keyword(overriding: bool) -> &'static str {
    if overriding {
        "OVERRIDING SYSTEM VALUE VALUES"
    } else {
        "VALUES"
    }
}

pub(crate) fn insert_rows(
    engine: Engine,
    table: &TableRef,
    columns: &[String],
    rows: &[Vec<Option<String>>],
    types: &ColumnTypes,
) -> Result<Built, DbError> {
    let mut builder = Builder::new(engine, types, Render::Bind);
    let table = table.quoted(engine);
    let sql = builder.insert(&table, columns, rows, false, Builder::text_cell)?;
    Ok(builder.built(sql))
}

pub(crate) fn statements(
    engine: Engine,
    target: &EditTarget,
    changes: &[RowChange],
    types: &ColumnTypes,
    render: Render,
) -> Result<Vec<Built>, DbError> {
    if target.primary_key.is_empty() {
        return Err(invalid("Editing needs the table's primary key".to_owned()));
    }
    for column in &target.primary_key {
        let ty = types.get(column).map_or("", String::as_str);
        if !comparable(engine, ty) {
            let message = format!("Key column {column} has type {ty}, which can't be matched");
            return Err(invalid(message));
        }
    }
    let build = |change: &RowChange| {
        let mut builder = Builder::with_kinds(engine, types, &change.kinds, render);
        let sql = builder.statement(target, change)?;
        Ok(builder.built(sql))
    };
    changes.iter().map(build).collect()
}

/// Names a change's row for a conflict, by its primary key.
pub(crate) fn row_label(target: &EditTarget, change: &RowChange) -> String {
    let values = match change.kind {
        ChangeKind::Insert => &change.values,
        ChangeKind::Update | ChangeKind::Delete => &change.key,
    };
    let parts: Vec<String> = target
        .primary_key
        .iter()
        .filter_map(|c| {
            values
                .get(c)
                .map(|v| format!("{c} = {}", v.as_deref().unwrap_or("NULL")))
        })
        .collect();
    parts.join(", ")
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use Engine::*;

    fn row(pairs: &[(&str, Option<&str>)]) -> RowValues {
        let owned = pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), v.map(str::to_owned)));
        owned.collect()
    }

    pub(crate) fn types(pairs: &[(&str, &str)]) -> ColumnTypes {
        let owned = pairs
            .iter()
            .map(|(c, t)| ((*c).to_owned(), (*t).to_owned()));
        owned.collect()
    }

    fn target() -> EditTarget {
        EditTarget {
            schema: "app".into(),
            table: "users".into(),
            primary_key: vec!["id".into()],
        }
    }

    fn change(
        kind: ChangeKind,
        key: RowValues,
        values: RowValues,
        original: RowValues,
    ) -> RowChange {
        RowChange {
            kind,
            key,
            values,
            original,
            kinds: BTreeMap::new(),
        }
    }

    fn update() -> RowChange {
        change(
            ChangeKind::Update,
            row(&[("id", Some("3"))]),
            row(&[("name", Some("O'Brien")), ("note", None)]),
            row(&[("name", Some("Ann")), ("note", Some("x"))]),
        )
    }

    fn insert() -> RowChange {
        let values = row(&[("id", Some("4")), ("name", None)]);
        change(
            ChangeKind::Insert,
            RowValues::new(),
            values,
            RowValues::new(),
        )
    }

    fn delete() -> RowChange {
        let original = row(&[("id", Some("3")), ("name", Some("Ann")), ("note", None)]);
        change(
            ChangeKind::Delete,
            row(&[("id", Some("3"))]),
            RowValues::new(),
            original,
        )
    }

    fn pg_types() -> ColumnTypes {
        types(&[("id", "integer"), ("name", "text"), ("note", "jsonb")])
    }

    fn my_types() -> ColumnTypes {
        types(&[("id", "int"), ("name", "varchar"), ("note", "json")])
    }

    fn ms_types() -> ColumnTypes {
        types(&[("id", "int"), ("name", "nvarchar"), ("note", "datetime2")])
    }

    fn lite_types() -> ColumnTypes {
        types(&[("id", "INTEGER"), ("name", "TEXT"), ("note", "")])
    }

    fn built(engine: Engine, change: RowChange, types: &ColumnTypes) -> Built {
        let built = statements(engine, &target(), &[change], types, Render::Bind);
        built.unwrap().remove(0)
    }

    fn shown(engine: Engine, change: RowChange, types: &ColumnTypes) -> String {
        let built = statements(engine, &target(), &[change], types, Render::Display);
        built.unwrap().remove(0).sql
    }

    #[test]
    fn postgres_casts_bound_text_and_compares_text_forms() {
        let got = built(Postgres, update(), &pg_types());
        assert_eq!(
            got.sql,
            "UPDATE \"app\".\"users\" SET \"name\" = CAST($1 AS text), \"note\" = CAST($2 AS jsonb) \
             WHERE \"id\" = CAST($3 AS integer) \
             AND CAST(\"name\" AS text) IS NOT DISTINCT FROM CAST(CAST($4 AS text) AS text) \
             AND CAST(\"note\" AS text) IS NOT DISTINCT FROM CAST(CAST($5 AS jsonb) AS text)"
        );
        let expected = [Some("O'Brien"), None, Some("3"), Some("Ann"), Some("x")];
        assert_eq!(got.params, expected.map(|v| v.map(str::to_owned)));
    }

    #[test]
    fn postgres_money_goes_through_numeric_whatever_lc_monetary_says() {
        let money = types(&[("id", "integer"), ("name", "money"), ("note", "jsonb")]);
        let got = built(Postgres, update(), &money);
        assert!(
            got.sql.starts_with(
                "UPDATE \"app\".\"users\" SET \"name\" = CAST(CAST($1 AS numeric) AS money), "
            ),
            "{}",
            got.sql
        );
        assert!(got
            .sql
            .contains("CAST(\"name\" AS text) IS NOT DISTINCT FROM CAST(CAST(CAST($4 AS numeric) AS money) AS text)"));
        let shown = shown(Postgres, update(), &money);
        assert!(
            shown.contains("\"name\" = CAST(CAST('O''Brien' AS numeric) AS money)"),
            "{shown}"
        );
    }

    #[test]
    fn mysql_compares_text_by_bytes_and_casts_json() {
        let got = built(Mysql, update(), &my_types());
        assert_eq!(
            got.sql,
            "UPDATE `app`.`users` SET `name` = ?, `note` = CAST(? AS JSON) WHERE `id` = ? \
             AND BINARY CONVERT(`name` USING utf8mb4) <=> BINARY CONVERT(? USING utf8mb4) \
             AND `note` <=> CAST(? AS JSON)"
        );
        assert_eq!(got.params.len(), 5);
    }

    #[test]
    fn mssql_compares_text_binary_and_reads_its_own_row_count() {
        let got = built(Mssql, update(), &ms_types());
        assert_eq!(
            got.sql,
            "UPDATE [app].[users] SET [name] = @P1, [note] = @P2 WHERE [id] = @P3 \
             AND (([name] + N'|') COLLATE Latin1_General_BIN2 = (@P4 + N'|') \
             OR ([name] IS NULL AND @P4 IS NULL)) \
             AND ([note] = @P5 OR ([note] IS NULL AND @P5 IS NULL)); SELECT @@ROWCOUNT"
        );
        assert_eq!(got.params.len(), 5);
        assert!(!shown(Mssql, update(), &ms_types()).contains("@@ROWCOUNT"));
    }

    #[test]
    fn sqlite_compares_binary_and_keeps_untyped_numbers_numeric() {
        let got = built(Sqlite, update(), &lite_types());
        assert_eq!(
            got.sql,
            "UPDATE \"app\".\"users\" SET \"name\" = ?, \"note\" = ? WHERE \"id\" = ? \
             AND \"name\" IS ? COLLATE BINARY AND \"note\" IS ? COLLATE BINARY"
        );
        let untyped = types(&[("id", ""), ("name", "")]);
        let mut numeric = change(
            ChangeKind::Update,
            row(&[("id", Some("7"))]),
            row(&[("name", Some("2.5"))]),
            row(&[("name", Some("1.5"))]),
        );
        numeric.kinds = [("id", ValueKind::Int), ("name", ValueKind::Float)]
            .map(|(c, k)| (c.to_owned(), k))
            .into();
        let got = built(Sqlite, numeric.clone(), &untyped);
        assert_eq!(
            got.sql,
            "UPDATE \"app\".\"users\" SET \"name\" = CAST(? AS REAL) \
             WHERE \"id\" = CAST(? AS INTEGER) AND \"name\" IS CAST(? AS REAL) COLLATE BINARY"
        );
        numeric.values = row(&[("name", Some("n/a"))]);
        let text = built(Sqlite, numeric, &untyped).sql;
        assert!(
            text.starts_with("UPDATE \"app\".\"users\" SET \"name\" = ? WHERE"),
            "{text}"
        );
    }

    #[test]
    fn deletes_check_every_comparable_column() {
        let ms = built(Mssql, delete(), &ms_types());
        assert_eq!(
            ms.sql,
            "DELETE FROM [app].[users] WHERE [id] = @P1 \
             AND (([name] + N'|') COLLATE Latin1_General_BIN2 = (@P2 + N'|') \
             OR ([name] IS NULL AND @P2 IS NULL)) \
             AND ([note] = @P3 OR ([note] IS NULL AND @P3 IS NULL)); SELECT @@ROWCOUNT"
        );
        let imprecise = types(&[("id", "int"), ("name", "float"), ("note", "xml")]);
        let skipped = built(Mssql, delete(), &imprecise);
        assert_eq!(
            skipped.sql,
            "DELETE FROM [app].[users] WHERE [id] = @P1; SELECT @@ROWCOUNT"
        );
        let single = types(&[("id", "int"), ("name", "float"), ("note", "text")]);
        let my = built(Mysql, delete(), &single);
        assert_eq!(
            my.sql,
            "DELETE FROM `app`.`users` WHERE `id` = ? \
             AND BINARY CONVERT(`note` USING utf8mb4) <=> BINARY CONVERT(? USING utf8mb4)"
        );
    }

    #[test]
    fn insert_rows_binds_every_cell_with_casts() {
        let table = TableRef {
            schema: "app".into(),
            table: "users".into(),
            qualify: true,
        };
        let columns = ["id".to_owned(), "name".to_owned()];
        let rows = [
            vec![Some("1".to_owned()), Some("Ann".to_owned())],
            vec![Some("2".to_owned()), None],
        ];
        let pg = insert_rows(Postgres, &table, &columns, &rows, &pg_types()).unwrap();
        assert_eq!(
            pg.sql,
            "INSERT INTO \"app\".\"users\" (\"id\", \"name\") VALUES \
             (CAST($1 AS integer), CAST($2 AS text)), (CAST($3 AS integer), CAST($4 AS text))"
        );
        let params = [Some("1"), Some("Ann"), Some("2"), None];
        assert_eq!(pg.params, params.map(|v| v.map(str::to_owned)));
        let ms = insert_rows(Mssql, &table, &columns, &rows, &ms_types()).unwrap();
        assert_eq!(
            ms.sql,
            "INSERT INTO [app].[users] ([id], [name]) VALUES (@P1, @P2), (@P3, @P4)"
        );
        let my = insert_rows(Mysql, &table, &columns, &rows, &my_types()).unwrap();
        assert_eq!(
            my.sql,
            "INSERT INTO `app`.`users` (`id`, `name`) VALUES (?, ?), (?, ?)"
        );
        let unqualified = TableRef {
            qualify: false,
            ..table.clone()
        };
        let lite = insert_rows(Sqlite, &unqualified, &columns, &rows, &lite_types()).unwrap();
        assert_eq!(
            lite.sql,
            "INSERT INTO \"users\" (\"id\", \"name\") VALUES (?, ?), (?, ?)"
        );
        let unknown = ["nope".to_owned()];
        let err = insert_rows(Sqlite, &table, &unknown, &rows, &lite_types()).unwrap_err();
        assert_eq!(err.message, "Column nope is not in the table");
    }

    #[test]
    fn delete_all_counts_its_own_rows_on_mssql() {
        let table = TableRef {
            schema: "dbo".into(),
            table: "t".into(),
            qualify: true,
        };
        assert_eq!(
            delete_all(Mssql, &table),
            "DELETE FROM [dbo].[t]; SELECT @@ROWCOUNT"
        );
        assert_eq!(delete_all(Postgres, &table), "DELETE FROM \"dbo\".\"t\"");
    }

    #[test]
    fn inserts_per_engine() {
        let pg = built(Postgres, insert(), &pg_types());
        assert_eq!(
            pg.sql,
            "INSERT INTO \"app\".\"users\" (\"id\", \"name\") VALUES (CAST($1 AS integer), CAST($2 AS text))"
        );
        assert_eq!(pg.params, vec![Some("4".to_owned()), None]);
        let empty = RowChange {
            values: RowValues::new(),
            ..insert()
        };
        let my = built(Mariadb, empty.clone(), &my_types());
        assert_eq!(my.sql, "INSERT INTO `app`.`users` () VALUES ()");
        let lite = built(Sqlite, empty, &lite_types());
        assert_eq!(lite.sql, "INSERT INTO \"app\".\"users\" DEFAULT VALUES");
    }

    #[test]
    fn display_renders_escaped_literals_never_bound_slots() {
        assert_eq!(
            shown(
                Mysql,
                update(),
                &types(&[("id", "int"), ("name", "date"), ("note", "int")])
            ),
            "UPDATE `app`.`users` SET `name` = 'O''Brien', `note` = NULL WHERE `id` = '3' \
             AND `name` <=> 'Ann' AND `note` <=> 'x'"
        );
        assert!(shown(Mssql, update(), &ms_types()).contains("[name] = N'O''Brien'"));
    }

    #[test]
    fn refuses_unknown_columns_missing_keys_imprecise_keys_and_keyless_targets() {
        let types = pg_types();
        let mut unknown = update();
        unknown.values.insert("ghost".into(), None);
        assert!(statements(Postgres, &target(), &[unknown], &types, Render::Bind).is_err());
        let mut keyless = update();
        keyless.key.clear();
        assert!(statements(Postgres, &target(), &[keyless], &types, Render::Bind).is_err());
        let no_pk = EditTarget {
            primary_key: Vec::new(),
            ..target()
        };
        assert!(statements(Postgres, &no_pk, &[delete()], &types, Render::Bind).is_err());
        let float_key = super::tests::types(&[("id", "double precision"), ("name", "text")]);
        let err = statements(Postgres, &target(), &[delete()], &float_key, Render::Bind);
        assert!(err.unwrap_err().message.contains("can't be matched"));
    }

    #[test]
    fn comparability_follows_each_engines_types() {
        assert!(!comparable(Mysql, "float") && !comparable(Mariadb, "double"));
        assert!(!comparable(Postgres, "real") && comparable(Postgres, "numeric"));
        assert!(!comparable(Mssql, "geography") && comparable(Mssql, "nvarchar"));
        assert!(!comparable(Sqlite, "DOUBLE PRECISION") && comparable(Sqlite, "BIGINT"));
        assert!(comparable(Sqlite, ""));
    }

    #[test]
    fn labels_rows_by_primary_key() {
        assert_eq!(row_label(&target(), &update()), "id = 3");
        assert_eq!(row_label(&target(), &insert()), "id = 4");
    }
}
