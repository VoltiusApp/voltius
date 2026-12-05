use crate::describe::TableDetails;
use crate::sql::{quote_ident, quote_qualified};
use crate::value::hex;
use crate::{
    Canceller, Column, DbError, DbErrorKind, Engine, ExecOptions, ResultSink, Session, Value,
};
use serde::{Deserialize, Serialize};
use std::fmt::Write as _;
use std::io::{self, Write};

pub(crate) const EXPORT_BATCH_ROWS: usize = 1000;
// SQL Server takes at most 1000 rows per VALUES list.
const INSERT_ROWS: usize = 500;
const INSERT_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExportFormat {
    Csv,
    Ndjson,
    Sql,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableRef {
    pub schema: String,
    pub table: String,
    #[serde(default)]
    pub qualify: bool,
}

impl TableRef {
    pub fn quoted(&self, engine: Engine) -> String {
        if self.qualify {
            quote_qualified(engine, &self.schema, &self.table)
        } else {
            quote_ident(engine, &self.table)
        }
    }
}

pub fn sql_literal(engine: Engine, value: &Value) -> String {
    match value {
        Value::Null => "NULL".into(),
        Value::Bool(b) => match engine {
            Engine::Postgres | Engine::Mysql | Engine::Mariadb => b.to_string().to_uppercase(),
            Engine::Mssql | Engine::Sqlite => u8::from(*b).to_string(),
        },
        Value::Int(i) => i.to_string(),
        Value::Float(f) if f.is_finite() => f.to_string(),
        Value::Float(_) => string_literal(engine, &value.text()),
        Value::Text(s) | Value::TextPreview { text: s, .. } => string_literal(engine, s),
        Value::Bytes { data, .. } => match engine {
            Engine::Postgres => format!("'\\x{}'::bytea", hex(data)),
            Engine::Mssql => format!("0x{}", hex(data)),
            Engine::Mysql | Engine::Mariadb | Engine::Sqlite => format!("X'{}'", hex(data)),
        },
    }
}

pub(crate) fn is_money(engine: Engine, type_name: &str) -> bool {
    engine == Engine::Postgres && type_name.trim().eq_ignore_ascii_case("money")
}

// PostgreSQL writes and parses money in lc_monetary's format, so it travels as numeric.
pub(crate) fn read_column(engine: Engine, name: &str, money: bool) -> String {
    let quoted = quote_ident(engine, name);
    if money {
        format!("CAST({quoted} AS numeric) AS {quoted}")
    } else {
        quoted
    }
}

pub(crate) fn typed_literal(engine: Engine, value: &Value, money: bool) -> String {
    let literal = sql_literal(engine, value);
    if money && !matches!(value, Value::Null) {
        format!("CAST(CAST({literal} AS numeric) AS money)")
    } else {
        literal
    }
}

pub(crate) fn string_literal(engine: Engine, s: &str) -> String {
    let quoted = s.replace('\'', "''");
    match engine {
        Engine::Mysql | Engine::Mariadb => format!("'{}'", quoted.replace('\\', "\\\\")),
        Engine::Mssql => format!("N'{quoted}'"),
        Engine::Postgres | Engine::Sqlite => format!("'{quoted}'"),
    }
}

fn cell_text(value: &Value) -> String {
    match value {
        Value::Bytes { data, .. } => format!("0x{}", hex(data)),
        other => other.text(),
    }
}

// Cells stay exact, formula-looking text included, so exports round-trip into databases.
fn csv_field(text: &str) -> String {
    if text.is_empty() || text.contains([',', '"', '\r', '\n']) {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text.to_owned()
    }
}

fn json_value(value: &Value) -> serde_json::Value {
    match value {
        Value::Bytes { .. } => cell_text(value).into(),
        other => other.clone().json(),
    }
}

pub struct ExportWriter<W, P> {
    out: W,
    format: ExportFormat,
    engine: Engine,
    target: String,
    columns: Vec<String>,
    insert: String,
    rows: u64,
    failed: Option<io::Error>,
    progress: P,
    stop: Option<Canceller>,
    overriding: bool,
    grouped: bool,
    money: Vec<String>,
    cast: Vec<bool>,
    open_rows: usize,
    open_bytes: usize,
}

impl<W: Write + Send, P: FnMut(u64) + Send> ExportWriter<W, P> {
    pub fn new(out: W, format: ExportFormat, engine: Engine, target: String, progress: P) -> Self {
        Self {
            out,
            format,
            engine,
            target,
            columns: Vec::new(),
            insert: String::new(),
            rows: 0,
            failed: None,
            progress,
            stop: None,
            overriding: false,
            grouped: false,
            money: Vec::new(),
            cast: Vec::new(),
            open_rows: 0,
            open_bytes: 0,
        }
    }

    pub(crate) fn selected(
        out: W,
        format: ExportFormat,
        engine: Engine,
        target: String,
        selection: &Selection,
        progress: P,
    ) -> Self {
        let mut writer = Self::new(out, format, engine, target, progress);
        writer.overriding = selection.overriding;
        writer.grouped = selection.grouped;
        writer.money = selection.money.clone();
        writer
    }

    pub(crate) fn out(&self) -> &W {
        &self.out
    }

    fn values(&self, row: &[Value]) -> String {
        let cast = |i: usize| self.cast.get(i).copied().unwrap_or(false);
        let values = row.iter().enumerate();
        let values: Vec<String> = values
            .map(|(i, v)| typed_literal(self.engine, v, cast(i)))
            .collect();
        values.join(", ")
    }

    fn grouped_row(&mut self, row: &[Value]) {
        let lead = if self.open_rows == 0 {
            format!("{}\n", self.insert)
        } else {
            ",\n".to_owned()
        };
        let text = format!("{lead}({})", self.values(row));
        self.open_rows += 1;
        self.open_bytes += text.len();
        self.write(&text);
        if self.open_rows >= INSERT_ROWS || self.open_bytes >= INSERT_BYTES {
            self.close_insert();
        }
    }

    // SQL Server restores batch by batch, so each grouped INSERT is its own cancellable batch.
    fn close_insert(&mut self) {
        if self.open_rows > 0 {
            let end = if self.engine == Engine::Mssql {
                ";\nGO\n"
            } else {
                ";\n"
            };
            self.write(end);
            self.open_rows = 0;
            self.open_bytes = 0;
        }
    }

    fn line(&self, row: &[Value]) -> String {
        match self.format {
            ExportFormat::Csv => {
                let cells: Vec<String> = row
                    .iter()
                    .map(|v| match v {
                        Value::Null => String::new(),
                        v => csv_field(&cell_text(v)),
                    })
                    .collect();
                format!("{}\r\n", cells.join(","))
            }
            ExportFormat::Ndjson => {
                let mut line = String::from("{");
                for (i, (name, value)) in self.columns.iter().zip(row).enumerate() {
                    let sep = if i > 0 { "," } else { "" };
                    let key = serde_json::Value::from(name.as_str());
                    let _ = write!(line, "{sep}{key}:{}", json_value(value));
                }
                line.push_str("}\n");
                line
            }
            ExportFormat::Sql => format!("{} ({});\n", self.insert, self.values(row)),
        }
    }

    fn write(&mut self, text: &str) {
        if self.failed.is_some() {
            return;
        }
        if let Err(e) = self.out.write_all(text.as_bytes()) {
            self.failed = Some(e);
            if let Some(stop) = self.stop.take() {
                tokio::spawn(async move { stop.cancel().await });
            }
        }
    }

    pub fn finish(mut self) -> io::Result<u64> {
        self.close_insert();
        match self.failed.take() {
            Some(e) => Err(e),
            None => self.out.flush().map(|()| self.rows),
        }
    }
}

impl<W: Write + Send, P: FnMut(u64) + Send> ResultSink for ExportWriter<W, P> {
    fn begin_result(&mut self, columns: Vec<Column>) {
        self.close_insert();
        self.columns = columns.into_iter().map(|c| c.name).collect();
        self.cast = self
            .columns
            .iter()
            .map(|c| self.money.contains(c))
            .collect();
        match self.format {
            ExportFormat::Csv => {
                let header: Vec<String> = self.columns.iter().map(|c| csv_field(c)).collect();
                self.write(&format!("{}\r\n", header.join(",")));
            }
            ExportFormat::Sql => {
                let names: Vec<String> = self
                    .columns
                    .iter()
                    .map(|c| quote_ident(self.engine, c))
                    .collect();
                let values = if self.overriding {
                    "OVERRIDING SYSTEM VALUE VALUES"
                } else {
                    "VALUES"
                };
                self.insert = format!(
                    "INSERT INTO {} ({}) {values}",
                    self.target,
                    names.join(", ")
                );
            }
            ExportFormat::Ndjson => {}
        }
    }

    fn rows(&mut self, rows: Vec<Vec<Value>>) {
        for row in &rows {
            if self.grouped && self.format == ExportFormat::Sql {
                self.grouped_row(row);
            } else {
                let line = self.line(row);
                self.write(&line);
            }
        }
        self.rows += rows.len() as u64;
        (self.progress)(self.rows);
    }
}

pub(crate) fn write_failed(e: io::Error) -> DbError {
    DbError::new(DbErrorKind::Other, format!("Cannot write the file: {e}"))
}

#[derive(Debug, Default)]
pub(crate) struct Selection {
    pub columns: Vec<String>,
    pub overriding: bool,
    pub target: Option<String>,
    pub grouped: bool,
    /// PostgreSQL money columns, read and written as numeric.
    pub money: Vec<String>,
}

pub async fn export_table<W: Write + Send, P: FnMut(u64) + Send>(
    session: &mut dyn Session,
    table: &TableRef,
    format: ExportFormat,
    out: W,
    progress: P,
) -> Result<u64, DbError> {
    let mut all = Selection::default();
    if session.engine() == Engine::Postgres {
        if let Ok(details) = session.describe_table(table).await {
            all = money_selection(&details).unwrap_or_default();
        }
    }
    export_rows(session, table, &all, format, out, progress).await
}

/// Every column by name, money ones read as numeric, when the table has any.
fn money_selection(details: &TableDetails) -> Option<Selection> {
    let names = |money: bool| {
        let columns = details.columns.iter();
        let columns = columns.filter(|c| !money || is_money(Engine::Postgres, &c.type_name));
        columns.map(|c| c.name.clone()).collect::<Vec<_>>()
    };
    let money = names(true);
    (!money.is_empty()).then(|| Selection {
        columns: names(false),
        money,
        ..Selection::default()
    })
}

pub(crate) async fn export_rows<W: Write + Send, P: FnMut(u64) + Send>(
    session: &mut dyn Session,
    table: &TableRef,
    selection: &Selection,
    format: ExportFormat,
    out: W,
    progress: P,
) -> Result<u64, DbError> {
    let engine = session.engine();
    let source = table.quoted(engine);
    let columns = if selection.columns.is_empty() {
        "*".to_owned()
    } else {
        let money = |c: &String| selection.money.contains(c);
        let read = selection.columns.iter();
        let read: Vec<String> = read.map(|c| read_column(engine, c, money(c))).collect();
        read.join(", ")
    };
    let sql = format!("SELECT {columns} FROM {source}");
    let target = selection.target.clone().unwrap_or(source);
    let mut writer = ExportWriter::selected(out, format, engine, target, selection, progress);
    writer.stop = Some(session.canceller());
    let opts = ExecOptions {
        whole_values: true,
        ..ExecOptions::rows(usize::MAX, EXPORT_BATCH_ROWS)
    };
    let ran = session.execute(&sql, &opts, &mut writer).await;
    let written = writer.finish().map_err(write_failed)?;
    ran.map(|_| written)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn export(format: ExportFormat, engine: Engine, rows: Vec<Vec<Value>>) -> (String, Vec<u64>) {
        let mut seen = Vec::new();
        let mut out = Vec::new();
        let mut writer =
            ExportWriter::new(&mut out, format, engine, "\"t\"".into(), |n| seen.push(n));
        let column = |name: &str| Column {
            name: name.into(),
            type_name: String::new(),
        };
        writer.begin_result(vec![column("id"), column("note, \"x\""), column("raw")]);
        for row in rows {
            writer.rows(vec![row]);
        }
        let written = writer.finish().unwrap();
        assert_eq!(written, seen.last().copied().unwrap_or(0));
        (String::from_utf8(out).unwrap(), seen)
    }

    fn sample() -> Vec<Vec<Value>> {
        vec![
            vec![
                Value::Int(1),
                Value::Text("a,b\n\"c\"".into()),
                Value::bytes(&[0xbe, 0xef]),
            ],
            vec![Value::Null, Value::Text(String::new()), Value::Null],
            vec![
                Value::Float(1.5),
                Value::Text("it's é\\".into()),
                Value::Bool(true),
            ],
        ]
    }

    #[test]
    fn csv_quotes_per_rfc_4180_and_tells_null_from_empty() {
        let (csv, progress) = export(ExportFormat::Csv, Engine::Postgres, sample());
        let expected = "id,\"note, \"\"x\"\"\",raw\r\n\
            1,\"a,b\n\"\"c\"\"\",0xbeef\r\n\
            ,\"\",\r\n\
            1.5,it's é\\,true\r\n";
        assert_eq!(csv, expected);
        assert_eq!(progress, [1, 2, 3]);
    }

    #[test]
    fn ndjson_keeps_column_order_and_types() {
        let (ndjson, _) = export(ExportFormat::Ndjson, Engine::Sqlite, sample());
        let lines: Vec<&str> = ndjson.lines().collect();
        assert_eq!(
            lines[0],
            r#"{"id":1,"note, \"x\"":"a,b\n\"c\"","raw":"0xbeef"}"#
        );
        assert_eq!(lines[1], r#"{"id":null,"note, \"x\"":"","raw":null}"#);
        assert_eq!(
            lines[2],
            r#"{"id":1.5,"note, \"x\"":"it's é\\","raw":true}"#
        );
    }

    #[test]
    fn ndjson_writes_non_finite_floats_as_their_names() {
        let row = vec![
            Value::Float(f64::NAN),
            Value::Float(f64::INFINITY),
            Value::Float(f64::NEG_INFINITY),
        ];
        let (ndjson, _) = export(ExportFormat::Ndjson, Engine::Postgres, vec![row]);
        let line = r#"{"id":"NaN","note, \"x\"":"Infinity","raw":"-Infinity"}"#;
        assert_eq!(ndjson, format!("{line}\n"));
    }

    #[test]
    fn sql_escapes_literals_per_engine() {
        let (pg, _) = export(ExportFormat::Sql, Engine::Postgres, sample());
        let first = r#"INSERT INTO "t" ("id", "note, ""x""", "raw") VALUES (1, 'a,b
"c"', '\xbeef'::bytea);"#;
        assert!(pg.starts_with(first), "{pg}");
        assert!(pg.ends_with("VALUES (1.5, 'it''s é\\', TRUE);\n"));
        let (mysql, _) = export(ExportFormat::Sql, Engine::Mysql, sample());
        assert!(mysql.contains("`raw`) VALUES (1, 'a,b\n\"c\"', X'beef');"));
        assert!(mysql.ends_with("VALUES (1.5, 'it''s é\\\\', TRUE);\n"));
        let (mssql, _) = export(ExportFormat::Sql, Engine::Mssql, sample());
        assert!(mssql.contains("VALUES (NULL, N'', NULL);"));
        assert!(mssql.ends_with("VALUES (1.5, N'it''s é\\', 1);\n"));
    }

    #[test]
    fn sql_can_override_generated_identity_values() {
        let mut out = Vec::new();
        let target = "\"t\"".to_owned();
        let mut writer = ExportWriter::new(
            &mut out,
            ExportFormat::Sql,
            Engine::Postgres,
            target,
            |_| {},
        );
        writer.overriding = true;
        writer.begin_result(vec![Column {
            name: "id".into(),
            type_name: String::new(),
        }]);
        writer.rows(vec![vec![Value::Int(1)]]);
        writer.finish().unwrap();
        let expected = "INSERT INTO \"t\" (\"id\") OVERRIDING SYSTEM VALUE VALUES (1);\n";
        assert_eq!(String::from_utf8(out).unwrap(), expected);
    }

    fn grouped(engine: Engine, rows: Vec<Vec<Value>>) -> String {
        let mut out = Vec::new();
        let mut writer = ExportWriter::new(&mut out, ExportFormat::Sql, engine, "t".into(), |_| {});
        writer.grouped = true;
        writer.begin_result(vec![Column {
            name: "v".into(),
            type_name: String::new(),
        }]);
        for chunk in rows.chunks(7) {
            writer.rows(chunk.to_vec());
        }
        writer.finish().unwrap();
        String::from_utf8(out).unwrap()
    }

    #[test]
    fn grouped_inserts_put_one_row_per_line_up_to_500_rows_or_1_mb() {
        let text = |s: &str| vec![Value::Text(s.into())];
        let sql = grouped(Engine::Postgres, vec![text("a\nb"), vec![Value::Null]]);
        assert_eq!(sql, "INSERT INTO t (\"v\") VALUES\n('a\nb'),\n(NULL);\n");
        let many: Vec<Vec<Value>> = (0..1001).map(|i| vec![Value::Int(i)]).collect();
        let sql = grouped(Engine::Mssql, many);
        let statements: Vec<&str> = sql.split_inclusive(";\nGO\n").collect();
        let rows = |s: &str| s.lines().count() - 2;
        assert_eq!(
            statements.iter().map(|s| rows(s)).collect::<Vec<_>>(),
            [500, 500, 1]
        );
        assert!(statements[1].starts_with("INSERT INTO t ([v]) VALUES\n(500),\n"));
        let wide = "x".repeat(600_000);
        let sql = grouped(Engine::Sqlite, vec![text(&wide), text(&wide), text("y")]);
        assert_eq!(sql.matches("INSERT INTO").count(), 2);
        assert!(sql.ends_with("VALUES\n('y');\n"));
    }

    #[test]
    fn a_failed_write_is_reported_once_the_rows_stop() {
        struct Full;
        impl Write for Full {
            fn write(&mut self, _: &[u8]) -> io::Result<usize> {
                Err(io::Error::other("disk full"))
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        let mut writer = ExportWriter::new(
            Full,
            ExportFormat::Ndjson,
            Engine::Sqlite,
            String::new(),
            |_| {},
        );
        writer.begin_result(Vec::new());
        writer.rows(vec![vec![Value::Int(1)]]);
        assert_eq!(writer.finish().unwrap_err().to_string(), "disk full");
    }

    #[test]
    fn whole_table_name_is_qualified_on_request() {
        let mut table = TableRef {
            schema: "audit".into(),
            table: "log".into(),
            qualify: false,
        };
        assert_eq!(table.quoted(Engine::Mssql), "[log]");
        table.qualify = true;
        assert_eq!(table.quoted(Engine::Postgres), "\"audit\".\"log\"");
    }

    #[test]
    fn postgres_money_is_read_and_written_as_numeric() {
        let selection = Selection {
            columns: vec!["id".into(), "cost".into()],
            money: vec!["cost".into()],
            ..Selection::default()
        };
        let mut out = Vec::new();
        let target = "\"t\"".to_owned();
        let (engine, format) = (Engine::Postgres, ExportFormat::Sql);
        let mut writer =
            ExportWriter::selected(&mut out, format, engine, target, &selection, |_| {});
        let column = |name: &str| Column {
            name: name.into(),
            type_name: String::new(),
        };
        writer.begin_result(vec![column("id"), column("cost")]);
        let cost = Value::Text("12.34".into());
        writer.rows(vec![
            vec![Value::Int(1), cost],
            vec![Value::Int(2), Value::Null],
        ]);
        writer.finish().unwrap();
        assert_eq!(
            String::from_utf8(out).unwrap(),
            "INSERT INTO \"t\" (\"id\", \"cost\") VALUES (1, CAST(CAST('12.34' AS numeric) AS money));\n\
             INSERT INTO \"t\" (\"id\", \"cost\") VALUES (2, NULL);\n"
        );
        assert_eq!(
            read_column(engine, "cost", true),
            "CAST(\"cost\" AS numeric) AS \"cost\""
        );
        assert!(is_money(engine, " MONEY") && !is_money(Engine::Mssql, "money"));
    }

    #[test]
    fn a_postgres_table_export_reads_money_as_numeric_only_when_it_has_some() {
        let column = |name: &str, ty: &str| crate::ColumnDetail {
            name: name.into(),
            type_name: ty.into(),
            nullable: true,
            default: None,
            primary_key: false,
            extra: None,
            comment: None,
            collation: None,
        };
        let details = |columns| TableDetails {
            columns,
            ..TableDetails::default()
        };
        let plain = details(vec![column("id", "integer")]);
        assert!(money_selection(&plain).is_none());
        let priced = details(vec![column("id", "integer"), column("cost", "money")]);
        let selection = money_selection(&priced).unwrap();
        assert_eq!(selection.columns, ["id", "cost"]);
        assert_eq!(selection.money, ["cost"]);
    }
}
