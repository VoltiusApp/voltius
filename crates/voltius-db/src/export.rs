use crate::describe::TableDetails;
use crate::edit::values_keyword;
use crate::html::{html_head, html_row, numeric_columns, HTML_END};
use crate::sql::{quote_ident, quote_qualified};
use crate::value::hex;
use crate::xlsx::{cell_kind, CellKind, XlsxWriter};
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
    Xlsx,
    Html,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportDone {
    pub rows: u64,
    pub cut_cells: u64,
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

pub(crate) fn cell_text(value: &Value) -> String {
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

enum Sink<W: Write> {
    Text(W),
    Xlsx(Box<XlsxWriter<W>>),
}

struct Output<W: Write> {
    sink: Sink<W>,
    failed: Option<io::Error>,
    stop: Option<Canceller>,
}

impl<W: Write> Output<W> {
    fn put(&mut self, write: impl FnOnce(&mut Sink<W>) -> io::Result<()>) {
        if self.failed.is_some() {
            return;
        }
        if let Err(e) = write(&mut self.sink) {
            self.failed = Some(e);
            if let Some(stop) = self.stop.take() {
                tokio::spawn(async move { stop.cancel().await });
            }
        }
    }

    fn text(&mut self, text: &str) {
        self.put(|sink| match sink {
            Sink::Text(out) => out.write_all(text.as_bytes()),
            Sink::Xlsx(_) => Ok(()),
        });
    }

    fn xlsx(&mut self, write: impl FnOnce(&mut XlsxWriter<W>) -> io::Result<()>) {
        self.put(|sink| match sink {
            Sink::Xlsx(xlsx) => write(xlsx),
            Sink::Text(_) => Ok(()),
        });
    }

    fn finish(self) -> io::Result<u64> {
        if let Some(e) = self.failed {
            return Err(e);
        }
        match self.sink {
            Sink::Text(mut out) => out.flush().map(|()| 0),
            Sink::Xlsx(xlsx) => {
                let mut done = xlsx.finish()?;
                done.out.flush()?;
                Ok(done.cut_cells)
            }
        }
    }
}

pub struct ExportWriter<W: Write, P> {
    out: Output<W>,
    format: ExportFormat,
    engine: Engine,
    target: String,
    title: String,
    columns: Vec<String>,
    kinds: Vec<CellKind>,
    numeric: Option<Vec<bool>>,
    insert: String,
    rows: u64,
    progress: P,
    overriding: bool,
    grouped: bool,
    money: Vec<String>,
    cast: Vec<bool>,
    open_rows: usize,
    open_bytes: usize,
}

impl<W: Write + Send, P: FnMut(u64) + Send> ExportWriter<W, P> {
    pub fn new(out: W, format: ExportFormat, engine: Engine, target: String, progress: P) -> Self {
        let sink = match format {
            ExportFormat::Xlsx => Sink::Xlsx(Box::new(XlsxWriter::new(out))),
            _ => Sink::Text(out),
        };
        Self {
            out: Output {
                sink,
                failed: None,
                stop: None,
            },
            format,
            engine,
            target,
            title: String::new(),
            columns: Vec::new(),
            kinds: Vec::new(),
            numeric: None,
            insert: String::new(),
            rows: 0,
            progress,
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
        match &self.out.sink {
            Sink::Text(out) => out,
            Sink::Xlsx(_) => unreachable!("only text exports read their writer back"),
        }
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
        self.out.text(&text);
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
            self.out.text(end);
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
            ExportFormat::Html => html_row(row, self.numeric.as_deref().unwrap_or_default()),
            ExportFormat::Xlsx => String::new(),
        }
    }

    fn open_page(&mut self, rows: &[Vec<Value>]) {
        if self.format != ExportFormat::Html || self.numeric.is_some() {
            return;
        }
        let numeric = numeric_columns(&self.kinds, rows);
        let head = html_head(&self.title, &self.columns, &numeric);
        self.numeric = Some(numeric);
        self.out.text(&head);
    }

    pub fn finish(mut self) -> io::Result<ExportDone> {
        self.close_insert();
        if self.format == ExportFormat::Html {
            self.open_page(&[]);
            self.out.text(HTML_END);
        }
        let cut_cells = self.out.finish()?;
        Ok(ExportDone {
            rows: self.rows,
            cut_cells,
        })
    }
}

impl<W: Write + Send, P: FnMut(u64) + Send> ResultSink for ExportWriter<W, P> {
    fn begin_result(&mut self, columns: Vec<Column>) {
        self.close_insert();
        let engine = self.engine;
        self.kinds = columns
            .iter()
            .map(|c| cell_kind(engine, &c.type_name))
            .collect();
        self.columns = columns.into_iter().map(|c| c.name).collect();
        self.numeric = None;
        self.cast = self
            .columns
            .iter()
            .map(|c| self.money.contains(c))
            .collect();
        match self.format {
            ExportFormat::Csv => {
                let header: Vec<String> = self.columns.iter().map(|c| csv_field(c)).collect();
                self.out.text(&format!("{}\r\n", header.join(",")));
            }
            ExportFormat::Sql => {
                let names: Vec<String> = self
                    .columns
                    .iter()
                    .map(|c| quote_ident(self.engine, c))
                    .collect();
                self.insert = format!(
                    "INSERT INTO {} ({}) {}",
                    self.target,
                    names.join(", "),
                    values_keyword(self.overriding)
                );
            }
            ExportFormat::Xlsx => {
                let (columns, kinds) = (&self.columns, self.kinds.clone());
                self.out.xlsx(|xlsx| xlsx.begin(columns, kinds));
            }
            ExportFormat::Ndjson | ExportFormat::Html => {}
        }
    }

    fn rows(&mut self, rows: Vec<Vec<Value>>) {
        if !rows.is_empty() {
            self.open_page(&rows);
        }
        if self.format == ExportFormat::Xlsx {
            self.out.xlsx(|xlsx| xlsx.rows(&rows));
        } else {
            for row in &rows {
                if self.grouped && self.format == ExportFormat::Sql {
                    self.grouped_row(row);
                } else {
                    let line = self.line(row);
                    self.out.text(&line);
                }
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
) -> Result<ExportDone, DbError> {
    let mut all = Selection::default();
    if session.engine() == Engine::Postgres {
        if let Ok(details) = session.describe_table(table).await {
            all = money_selection(&details).unwrap_or_default();
        }
    }
    export_rows(session, table, &all, format, out, progress).await
}

pub fn export_values<W: Write + Send>(
    out: W,
    format: ExportFormat,
    engine: Engine,
    title: &str,
    columns: Vec<Column>,
    rows: Vec<Vec<Value>>,
) -> Result<ExportDone, DbError> {
    let target = quote_ident(engine, title);
    let mut writer = ExportWriter::new(out, format, engine, target, |_| {});
    writer.title = title.to_owned();
    writer.begin_result(columns);
    writer.rows(rows);
    writer.finish().map_err(write_failed)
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
) -> Result<ExportDone, DbError> {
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
    writer.title = table.table.clone();
    writer.out.stop = Some(session.canceller());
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
    use crate::session::Gate;
    use std::io::Read;
    use std::time::Duration;

    fn column(name: &str) -> Column {
        Column {
            name: name.into(),
            type_name: String::new(),
        }
    }

    fn columns() -> Vec<Column> {
        vec![column("id"), column("note, \"x\""), column("raw")]
    }

    fn written(
        format: ExportFormat,
        engine: Engine,
        title: &str,
        columns: Vec<Column>,
        batches: Vec<Vec<Vec<Value>>>,
    ) -> (Vec<u8>, Vec<u64>, ExportDone) {
        let mut seen = Vec::new();
        let mut out = Vec::new();
        let mut writer =
            ExportWriter::new(&mut out, format, engine, "\"t\"".into(), |n| seen.push(n));
        writer.title = title.into();
        writer.begin_result(columns);
        for batch in batches {
            writer.rows(batch);
        }
        let done = writer.finish().unwrap();
        assert_eq!(done.rows, seen.last().copied().unwrap_or(0));
        (out, seen, done)
    }

    fn export(format: ExportFormat, engine: Engine, rows: Vec<Vec<Value>>) -> (String, Vec<u64>) {
        let batches = rows.into_iter().map(|row| vec![row]).collect();
        let (out, seen, _) = written(format, engine, "t", columns(), batches);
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

    struct FailsAfter(usize);

    impl Write for FailsAfter {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            if buf.len() > self.0 {
                return Err(io::Error::other("disk full"));
            }
            self.0 -= buf.len();
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn a_failed_write_cancels_the_query_and_errors() {
        for format in [ExportFormat::Ndjson, ExportFormat::Xlsx] {
            let gate = Gate::default();
            let (engine, target) = (Engine::Sqlite, String::new());
            let mut writer = ExportWriter::new(FailsAfter(4), format, engine, target, |_| {});
            writer.out.stop = Some(Canceller::closing(gate.clone()));
            writer.begin_result(vec![column("id")]);
            writer.rows(vec![vec![Value::Int(1)]]);
            let failed = writer.finish().unwrap_err().to_string();
            assert!(failed.contains("disk full"), "{format:?}: {failed}");
            let closed = async {
                while !gate.is_closed() {
                    tokio::task::yield_now().await;
                }
            };
            let waited = tokio::time::timeout(Duration::from_secs(5), closed).await;
            assert!(waited.is_ok(), "{format:?} left the query running");
        }
    }

    #[test]
    fn html_escapes_everything() {
        let cell = Value::Text("<script>alert('x')</script> & \"q\"".into());
        let batches = vec![vec![vec![cell]]];
        let format = ExportFormat::Html;
        let (out, _, _) = written(
            format,
            Engine::Postgres,
            "t<1>",
            vec![column("a<b")],
            batches,
        );
        let html = String::from_utf8(out).unwrap();
        assert!(html.contains("<th>a&lt;b</th>"), "{html}");
        let text = "&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; &quot;q&quot;";
        assert!(html.contains(text), "{html}");
        assert!(html.contains("<title>t&lt;1&gt;</title>"));
        assert!(!html.contains("<script>"));
        assert!(html.starts_with("<!DOCTYPE html>"));
        assert!(html.ends_with("</tbody></table></body></html>\n"));
    }

    #[test]
    fn html_marks_nulls_and_numbers() {
        let batches = vec![vec![vec![Value::Int(1), Value::Null]]];
        let columns = vec![column("n"), column("gone")];
        let (out, _, _) = written(ExportFormat::Html, Engine::Postgres, "t", columns, batches);
        let html = String::from_utf8(out).unwrap();
        assert!(
            html.contains("<th class=\"n\">n</th><th>gone</th>"),
            "{html}"
        );
        assert!(html.contains("<tr><td class=\"n\">1</td><td class=\"null\">NULL</td></tr>"));
    }

    #[test]
    fn html_page_closes_without_rows() {
        let (out, _, _) = written(ExportFormat::Html, Engine::Postgres, "t", columns(), vec![]);
        let html = String::from_utf8(out).unwrap();
        assert!(html.contains("<th>id</th>"));
        assert!(
            html.ends_with("<tbody>\n</tbody></table></body></html>\n"),
            "{html}"
        );
    }

    #[test]
    fn xlsx_through_export_writer_reports_progress_and_rows() {
        let row = |n: i64| vec![Value::Int(n), Value::Text("x".into()), Value::Null];
        let batches = (0..3_i64)
            .map(|b| vec![row(b * 2), row(b * 2 + 1)])
            .collect();
        let format = ExportFormat::Xlsx;
        let (out, progress, done) = written(format, Engine::Postgres, "t", columns(), batches);
        assert_eq!(progress, [2, 4, 6]);
        assert_eq!(
            done,
            ExportDone {
                rows: 6,
                cut_cells: 0
            }
        );
        let mut archive = zip::ZipArchive::new(io::Cursor::new(out)).unwrap();
        let mut sheet = String::new();
        let mut part = archive.by_name("xl/worksheets/sheet1.xml").unwrap();
        part.read_to_string(&mut sheet).unwrap();
        assert_eq!(sheet.matches("<row ").count(), 7);
    }

    #[test]
    fn export_values_matches_streamed_table_output() {
        let (streamed, _) = export(ExportFormat::Csv, Engine::Postgres, sample());
        let mut out = Vec::new();
        let (format, engine) = (ExportFormat::Csv, Engine::Postgres);
        let done = export_values(&mut out, format, engine, "t", columns(), sample()).unwrap();
        assert_eq!(done.rows, 3);
        assert_eq!(String::from_utf8(out).unwrap(), streamed);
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
