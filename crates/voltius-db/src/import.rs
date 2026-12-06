use crate::{DbError, DbErrorKind, Engine, Session, TableRef};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::atomic::AtomicBool;

const SAMPLE_BYTES: u64 = 64 * 1024;
const PREVIEW_ROWS: usize = 20;
const UTF8_BOM: [u8; 3] = [0xEF, 0xBB, 0xBF];
const MAX_BATCH_ROWS: usize = 500;

const WINDOWS_1252_HIGH: [char; 32] = [
    '\u{20AC}', '\u{0081}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}', '\u{2021}',
    '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\u{008D}', '\u{017D}', '\u{008F}',
    '\u{0090}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}', '\u{2022}', '\u{2013}', '\u{2014}',
    '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}', '\u{0153}', '\u{009D}', '\u{017E}', '\u{0178}',
];

type Row = Vec<Option<String>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Delimiter {
    #[default]
    Auto,
    Comma,
    Semicolon,
    Tab,
    Pipe,
}

impl Delimiter {
    const CANDIDATES: [Delimiter; 4] = [
        Delimiter::Comma,
        Delimiter::Semicolon,
        Delimiter::Tab,
        Delimiter::Pipe,
    ];

    fn byte(self) -> u8 {
        match self {
            Delimiter::Auto | Delimiter::Comma => b',',
            Delimiter::Semicolon => b';',
            Delimiter::Tab => b'\t',
            Delimiter::Pipe => b'|',
        }
    }

    fn resolve(self, sample: &[u8]) -> Delimiter {
        if self != Delimiter::Auto {
            return self;
        }
        let line = first_line(sample);
        let mut best = (Delimiter::Comma, 0);
        for candidate in Self::CANDIDATES {
            let count = count_outside_quotes(line, candidate.byte());
            if count > best.1 {
                best = (candidate, count);
            }
        }
        best.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NullMarker {
    #[default]
    Empty,
    BackslashN,
    NullWord,
    None,
}

impl NullMarker {
    fn bytes(self) -> Option<&'static [u8]> {
        match self {
            NullMarker::Empty => Some(b""),
            NullMarker::BackslashN => Some(b"\\N"),
            NullMarker::NullWord => Some(b"NULL"),
            NullMarker::None => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CsvFormat {
    pub delimiter: Delimiter,
    pub header: bool,
    pub null: NullMarker,
}

impl Default for CsvFormat {
    fn default() -> Self {
        Self {
            delimiter: Delimiter::Auto,
            header: true,
            null: NullMarker::Empty,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvPreview {
    pub columns: Vec<String>,
    pub rows: Vec<Row>,
    pub delimiter: Delimiter,
    pub encoding: String,
    pub size: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Encoding {
    Utf8,
    Windows1252,
}

impl Encoding {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Encoding::Utf8 => "UTF-8",
            Encoding::Windows1252 => "Windows-1252",
        }
    }

    fn detect(sample: &[u8], truncated: bool) -> Encoding {
        match std::str::from_utf8(sample) {
            Ok(_) => Encoding::Utf8,
            Err(e) if truncated && e.error_len().is_none() => Encoding::Utf8,
            Err(_) => Encoding::Windows1252,
        }
    }

    pub(crate) fn decode(self, bytes: &[u8]) -> String {
        match self {
            Encoding::Utf8 => String::from_utf8_lossy(bytes).into_owned(),
            Encoding::Windows1252 => bytes
                .iter()
                .map(|&b| match b {
                    0x80..=0x9F => WINDOWS_1252_HIGH[(b - 0x80) as usize],
                    _ => b as char,
                })
                .collect(),
        }
    }
}

fn first_line(sample: &[u8]) -> &[u8] {
    let mut in_quotes = false;
    for (i, &b) in sample.iter().enumerate() {
        match b {
            b'"' => in_quotes = !in_quotes,
            b'\n' if !in_quotes => return &sample[..i],
            _ => {}
        }
    }
    sample
}

fn count_outside_quotes(line: &[u8], needle: u8) -> usize {
    let mut in_quotes = false;
    let mut count = 0;
    for &b in line {
        if b == b'"' {
            in_quotes = !in_quotes;
        } else if b == needle && !in_quotes {
            count += 1;
        }
    }
    count
}

pub(crate) fn read_error(e: impl std::fmt::Display) -> DbError {
    DbError::new(DbErrorKind::Other, format!("Cannot read the file: {e}"))
}

pub struct CsvRows {
    reader: csv::Reader<BufReader<File>>,
    encoding: Encoding,
    delimiter: Delimiter,
    null: NullMarker,
    columns: Vec<String>,
    width: usize,
    pending: Option<csv::ByteRecord>,
    row: u64,
    bom_len: u64,
    bytes: u64,
    size: u64,
}

impl CsvRows {
    pub fn open(path: &Path, format: &CsvFormat) -> Result<CsvRows, DbError> {
        let mut file = File::open(path).map_err(read_error)?;
        let size = file.metadata().map_err(read_error)?.len();
        let mut sample = Vec::new();
        (&mut file)
            .take(SAMPLE_BYTES)
            .read_to_end(&mut sample)
            .map_err(read_error)?;
        let bom_len = if sample.starts_with(&UTF8_BOM) {
            UTF8_BOM.len() as u64
        } else {
            0
        };
        let encoding = Encoding::detect(&sample, size > SAMPLE_BYTES);
        let delimiter = format.delimiter.resolve(&sample[bom_len as usize..]);
        file.seek(SeekFrom::Start(bom_len)).map_err(read_error)?;
        let reader = csv::ReaderBuilder::new()
            .has_headers(false)
            .flexible(true)
            .delimiter(delimiter.byte())
            .from_reader(BufReader::new(file));
        let mut rows = CsvRows {
            reader,
            encoding,
            delimiter,
            null: format.null,
            columns: Vec::new(),
            width: 0,
            pending: None,
            row: 1,
            bom_len,
            bytes: bom_len,
            size,
        };
        rows.read_head(format.header)?;
        Ok(rows)
    }

    fn read_head(&mut self, header: bool) -> Result<(), DbError> {
        let Some(first) = self.read_record()? else {
            return Ok(());
        };
        self.width = first.len();
        if header {
            self.columns = first.iter().map(|f| self.encoding.decode(f)).collect();
        } else {
            self.columns = (1..=self.width).map(|i| format!("Column {i}")).collect();
            self.pending = Some(first);
        }
        Ok(())
    }

    fn read_record(&mut self) -> Result<Option<csv::ByteRecord>, DbError> {
        let mut record = csv::ByteRecord::new();
        let more = self
            .reader
            .read_byte_record(&mut record)
            .map_err(read_error)?;
        if more {
            self.bytes = self.bom_len + self.reader.position().byte();
            Ok(Some(record))
        } else {
            self.bytes = self.size;
            Ok(None)
        }
    }

    fn cell(&self, field: &[u8]) -> Option<String> {
        if self.null.bytes() == Some(field) {
            None
        } else {
            Some(self.encoding.decode(field))
        }
    }

    pub fn next_batch(&mut self, max: usize) -> Result<Option<Vec<Row>>, DbError> {
        let max = max.max(1);
        let mut batch = Vec::new();
        while batch.len() < max {
            let record = match self.pending.take() {
                Some(record) => record,
                None => match self.read_record()? {
                    Some(record) => record,
                    None => break,
                },
            };
            let row = (0..self.width)
                .map(|i| record.get(i).and_then(|f| self.cell(f)))
                .collect();
            batch.push(row);
        }
        self.row += batch.len() as u64;
        Ok((!batch.is_empty()).then_some(batch))
    }

    pub fn row(&self) -> u64 {
        self.row
    }

    pub fn columns(&self) -> &[String] {
        &self.columns
    }

    pub fn bytes_read(&self) -> u64 {
        self.bytes
    }

    pub fn size(&self) -> u64 {
        self.size
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportColumn {
    pub source: usize,
    pub target: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportRequest {
    pub table: TableRef,
    pub columns: Vec<ImportColumn>,
    pub replace: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgress {
    pub rows: u64,
    pub bytes: u64,
    pub size: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub rows: u64,
    pub replaced: Option<u64>,
    pub elapsed_ms: u64,
}

pub(crate) fn batch_rows(engine: Engine, columns: usize) -> usize {
    let params = match engine {
        Engine::Postgres | Engine::Mysql | Engine::Mariadb => 65_000,
        Engine::Mssql => 2_000,
        Engine::Sqlite => 32_000,
    };
    (params / columns.max(1)).clamp(1, MAX_BATCH_ROWS)
}

/// `what` names the run: "Import", "Copy".
pub(crate) fn cancelled(what: &str) -> DbError {
    let message = format!("{what} cancelled; nothing was written");
    DbError::new(DbErrorKind::Cancelled, message)
}

pub(crate) fn grouped(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, c) in digits.char_indices() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

pub(crate) fn failed_rows(e: DbError, what: &str, first: u64, last: u64) -> DbError {
    let rows = if first == last {
        format!("row {}", grouped(first))
    } else {
        format!("rows {}–{}", grouped(first), grouped(last))
    };
    DbError {
        message: format!("{what} failed on {rows}: {}", e.message),
        ..e
    }
}

pub async fn import_table(
    session: &mut dyn Session,
    req: &ImportRequest,
    path: &Path,
    format: &CsvFormat,
    cancel: &AtomicBool,
    mut progress: impl FnMut(ImportProgress) + Send,
) -> Result<ImportSummary, DbError> {
    let mut rows = CsvRows::open(path, format)?;
    session
        .import_rows(req, &mut rows, cancel, &mut progress)
        .await
}

pub fn inspect(path: &Path, format: &CsvFormat) -> Result<CsvPreview, DbError> {
    let mut rows = CsvRows::open(path, format)?;
    let preview = rows.next_batch(PREVIEW_ROWS)?.unwrap_or_default();
    Ok(CsvPreview {
        columns: rows.columns,
        rows: preview,
        delimiter: rows.delimiter,
        encoding: rows.encoding.name().to_string(),
        size: rows.size,
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::{Collected, ExecOptions, Transport, Value};
    use std::io::Write;
    use std::sync::atomic::Ordering;
    use tempfile::{NamedTempFile, TempDir};

    pub(crate) fn file(bytes: &[u8]) -> NamedTempFile {
        let mut f = NamedTempFile::new().unwrap();
        f.write_all(bytes).unwrap();
        f.flush().unwrap();
        f
    }

    fn preview(bytes: &[u8], format: CsvFormat) -> CsvPreview {
        inspect(file(bytes).path(), &format).unwrap()
    }

    fn s(v: &str) -> Option<String> {
        Some(v.to_string())
    }

    #[test]
    fn detects_semicolon_delimiter() {
        let p = preview(b"a;b\n1;2\n", CsvFormat::default());
        assert_eq!(p.delimiter, Delimiter::Semicolon);
        assert_eq!(p.columns, ["a", "b"]);
        assert_eq!(p.rows, vec![vec![s("1"), s("2")]]);
    }

    #[test]
    fn quoted_fields_keep_delimiters_quotes_and_newlines() {
        let p = preview(
            b"a,b\n\"x,1\",\"he said \"\"hi\"\"\nbye\"\n",
            CsvFormat::default(),
        );
        assert_eq!(p.rows, vec![vec![s("x,1"), s("he said \"hi\"\nbye")]]);
    }

    #[test]
    fn strips_utf8_bom_from_first_header() {
        let mut bytes = UTF8_BOM.to_vec();
        bytes.extend_from_slice("id,name\n1,é\n".as_bytes());
        let p = preview(&bytes, CsvFormat::default());
        assert_eq!(p.columns[0], "id");
        assert_eq!(p.encoding, "UTF-8");
        assert_eq!(p.rows[0][1], s("é"));
    }

    #[test]
    fn reads_windows_1252() {
        let p = preview(b"name\n\xe9t\xe9\n", CsvFormat::default());
        assert_eq!(p.encoding, "Windows-1252");
        assert_eq!(p.rows[0][0], s("été"));
    }

    #[test]
    fn windows_1252_maps_the_c1_range() {
        let p = preview(b"v\n\x80\x93\n", CsvFormat::default());
        assert_eq!(p.rows[0][0], s("\u{20AC}\u{201C}"));
    }

    #[test]
    fn utf8_sequence_cut_at_the_sample_boundary_stays_utf8() {
        let mut bytes = b"v\n".to_vec();
        bytes.resize(SAMPLE_BYTES as usize - 1, b'a');
        bytes.extend_from_slice("é\n".as_bytes());
        let p = preview(&bytes, CsvFormat::default());
        assert_eq!(p.encoding, "UTF-8");
    }

    #[test]
    fn null_markers() {
        let data = b"a,b\n,\\N\nNULL,x\n";
        let empty = preview(data, CsvFormat::default());
        assert_eq!(
            empty.rows,
            vec![vec![None, s("\\N")], vec![s("NULL"), s("x")]]
        );
        let backslash = preview(
            data,
            CsvFormat {
                null: NullMarker::BackslashN,
                ..CsvFormat::default()
            },
        );
        assert_eq!(
            backslash.rows,
            vec![vec![s(""), None], vec![s("NULL"), s("x")]]
        );
        let word = preview(
            data,
            CsvFormat {
                null: NullMarker::NullWord,
                ..CsvFormat::default()
            },
        );
        assert_eq!(word.rows[1], vec![None, s("x")]);
        let none = preview(
            data,
            CsvFormat {
                null: NullMarker::None,
                ..CsvFormat::default()
            },
        );
        assert_eq!(
            none.rows,
            vec![vec![s(""), s("\\N")], vec![s("NULL"), s("x")]]
        );
    }

    #[test]
    fn ragged_rows_are_padded_and_cut() {
        let p = preview(b"a,b,c\n1\n1,2,3,4\n", CsvFormat::default());
        assert_eq!(
            p.rows,
            vec![vec![s("1"), None, None], vec![s("1"), s("2"), s("3")]]
        );
    }

    #[test]
    fn no_header_names_columns_by_position() {
        let p = preview(
            b"1,2\n3,4\n",
            CsvFormat {
                header: false,
                ..CsvFormat::default()
            },
        );
        assert_eq!(p.columns, ["Column 1", "Column 2"]);
        assert_eq!(p.rows.len(), 2);
        assert_eq!(p.rows[0], vec![s("1"), s("2")]);
    }

    #[test]
    fn batches_stream_with_row_numbers() {
        let mut data = String::from("n\n");
        for i in 0..1234 {
            data.push_str(&format!("{i}\n"));
        }
        let f = file(data.as_bytes());
        let mut rows = CsvRows::open(f.path(), &CsvFormat::default()).unwrap();
        assert_eq!(rows.next_batch(500).unwrap().unwrap().len(), 500);
        assert_eq!(rows.next_batch(500).unwrap().unwrap().len(), 500);
        assert_eq!(rows.row(), 1001);
        assert_eq!(rows.next_batch(500).unwrap().unwrap().len(), 234);
        assert!(rows.next_batch(500).unwrap().is_none());
        assert_eq!(rows.bytes_read(), rows.size());
    }

    #[test]
    fn a_multi_line_record_counts_as_one_row() {
        let f = file(b"id,note\n1,\"two\nlines\"\n2,x\n");
        let mut rows = CsvRows::open(f.path(), &CsvFormat::default()).unwrap();
        assert_eq!(rows.next_batch(1).unwrap().unwrap().len(), 1);
        assert_eq!(rows.row(), 2);
        assert_eq!(
            rows.next_batch(1).unwrap().unwrap()[0],
            vec![s("2"), s("x")]
        );
        assert_eq!(rows.row(), 3);
    }

    const TABLE: &str = "CREATE TABLE t (id INTEGER PRIMARY KEY CHECK (id > 0), name TEXT)";

    pub(crate) async fn database(dir: &TempDir, read_only: bool) -> Box<dyn Session> {
        let path = Some(dir.path().join("import.db"));
        let opts = crate::sqlite::test_options(path, read_only);
        crate::connect(opts, Transport::Tcp).await.unwrap()
    }

    pub(crate) async fn seeded(seed: &[&str]) -> (TempDir, Box<dyn Session>) {
        let dir = tempfile::tempdir().unwrap();
        let mut session = database(&dir, false).await;
        for sql in seed {
            run(session.as_mut(), sql).await;
        }
        (dir, session)
    }

    pub(crate) async fn restored(session: &mut dyn Session, script: String) {
        let script = crate::RestoreScript::new(session.engine(), script).unwrap();
        let opts = crate::RestoreOptions {
            transaction: true,
            stop_on_error: true,
        };
        let cancel = AtomicBool::new(false);
        let mut ignore = |_: crate::RestoreProgress| {};
        let done = session.restore_script(&script, &opts, &cancel, &mut ignore);
        done.await.unwrap();
    }

    pub(crate) async fn table(dir: &TempDir, seed: &[i64]) -> Box<dyn Session> {
        let mut session = database(dir, false).await;
        run(session.as_mut(), TABLE).await;
        for id in seed {
            let insert = format!("INSERT INTO t (id, name) VALUES ({id}, 'seed')");
            run(session.as_mut(), &insert).await;
        }
        session
    }

    pub(crate) async fn run(session: &mut dyn Session, sql: &str) -> Vec<Vec<Value>> {
        let mut sink = Collected::default();
        let opts = ExecOptions::rows(10, 10);
        session.execute(sql, &opts, &mut sink).await.unwrap();
        sink.into_first_rows()
    }

    async fn count(session: &mut dyn Session) -> Value {
        run(session, "SELECT count(*) FROM t")
            .await
            .remove(0)
            .remove(0)
    }

    fn numbered(n: i64, bad: Option<i64>) -> NamedTempFile {
        let mut data = String::from("id,name\n");
        for i in 1..=n {
            let id = if Some(i) == bad { -1 } else { i };
            data.push_str(&format!("{id},name {i}\n"));
        }
        file(data.as_bytes())
    }

    fn request(replace: bool) -> ImportRequest {
        let column = |source: usize, target: &str| ImportColumn {
            source,
            target: target.into(),
        };
        ImportRequest {
            table: TableRef {
                schema: "main".into(),
                table: "t".into(),
                qualify: false,
            },
            columns: vec![column(0, "id"), column(1, "name")],
            replace,
        }
    }

    async fn import_with(
        session: &mut dyn Session,
        req: &ImportRequest,
        f: &NamedTempFile,
        cancel: &AtomicBool,
        progress: impl FnMut(ImportProgress) + Send,
    ) -> Result<ImportSummary, DbError> {
        let format = CsvFormat::default();
        import_table(session, req, f.path(), &format, cancel, progress).await
    }

    async fn import(
        session: &mut dyn Session,
        req: &ImportRequest,
        f: &NamedTempFile,
    ) -> Result<ImportSummary, DbError> {
        import_with(session, req, f, &AtomicBool::new(false), |_| {}).await
    }

    async fn refused_before_reading(session: &mut dyn Session, req: &ImportRequest) -> DbError {
        let f = numbered(10, None);
        let mut rows = CsvRows::open(f.path(), &CsvFormat::default()).unwrap();
        let cancel = AtomicBool::new(false);
        let mut ignore = |_: ImportProgress| {};
        let refused = session.import_rows(req, &mut rows, &cancel, &mut ignore);
        let err = refused.await.unwrap_err();
        assert_eq!(rows.row(), 1);
        err
    }

    #[test]
    fn batches_stay_under_each_engines_parameter_limit() {
        assert_eq!(batch_rows(Engine::Postgres, 2), 500);
        assert_eq!(batch_rows(Engine::Postgres, 1_000), 65);
        assert_eq!(batch_rows(Engine::Mssql, 10), 200);
        assert_eq!(batch_rows(Engine::Sqlite, 100), 320);
        assert_eq!(batch_rows(Engine::Mssql, 5_000), 1);
    }

    #[test]
    fn row_ranges_use_thousands_separators() {
        let e = DbError::new(DbErrorKind::Syntax, "boom");
        let named = failed_rows(e.clone(), "Import", 1_001, 1_500);
        assert_eq!(named.message, "Import failed on rows 1,001–1,500: boom");
        assert_eq!(named.kind, DbErrorKind::Syntax);
        let one = failed_rows(e, "Copy", 7, 7);
        assert_eq!(one.message, "Copy failed on row 7: boom");
        assert_eq!(grouped(1_234_567), "1,234,567");
        assert_eq!(grouped(999), "999");
    }

    #[tokio::test]
    async fn imports_all_rows_in_batches() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = table(&dir, &[]).await;
        let f = numbered(1_234, None);
        let cancel = AtomicBool::new(false);
        let mut seen = Vec::new();
        let req = request(false);
        let summary = import_with(session.as_mut(), &req, &f, &cancel, |p| seen.push(p))
            .await
            .unwrap();
        assert_eq!((summary.rows, summary.replaced), (1_234, None));
        assert_eq!(count(session.as_mut()).await, Value::Int(1_234));
        assert!(seen.len() >= 3, "{seen:?}");
        let last = seen.last().unwrap();
        assert_eq!((last.rows, last.bytes), (1_234, last.size));
        let name = run(session.as_mut(), "SELECT name FROM t WHERE id = 1234").await;
        assert_eq!(name, [[Value::Text("name 1234".into())]]);
    }

    #[tokio::test]
    async fn failure_rolls_back_and_names_rows() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = table(&dir, &[5_001, 5_002]).await;
        let failing = numbered(1_000, Some(700));
        let err = import(session.as_mut(), &request(false), &failing).await;
        let err = err.unwrap_err();
        let named = "Import failed on rows 501–1,000: ";
        assert!(err.message.starts_with(named), "{}", err.message);
        assert_eq!(count(session.as_mut()).await, Value::Int(2));
        run(session.as_mut(), "SELECT 1").await;
    }

    #[tokio::test]
    async fn cancel_rolls_back() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = table(&dir, &[5_001]).await;
        let f = numbered(1_234, None);
        let cancel = AtomicBool::new(false);
        let req = request(false);
        let stop = |_: ImportProgress| cancel.store(true, Ordering::SeqCst);
        let err = import_with(session.as_mut(), &req, &f, &cancel, stop)
            .await
            .unwrap_err();
        assert_eq!(err.kind, DbErrorKind::Cancelled);
        assert_eq!(err.message, "Import cancelled; nothing was written");
        assert_eq!(count(session.as_mut()).await, Value::Int(1));
    }

    #[tokio::test]
    async fn replace_deletes_first_in_same_transaction() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = table(&dir, &[1, 2, 3]).await;
        let failing = numbered(2, Some(2));
        assert!(import(session.as_mut(), &request(true), &failing)
            .await
            .is_err());
        assert_eq!(count(session.as_mut()).await, Value::Int(3));
        let good = numbered(2, None);
        let summary = import(session.as_mut(), &request(true), &good)
            .await
            .unwrap();
        assert_eq!((summary.rows, summary.replaced), (2, Some(3)));
        assert_eq!(count(session.as_mut()).await, Value::Int(2));
    }

    #[tokio::test]
    async fn replace_with_no_rows_refuses_and_keeps_the_table() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = table(&dir, &[1, 2, 3]).await;
        let empty = numbered(0, None);
        let err = import(session.as_mut(), &request(true), &empty)
            .await
            .unwrap_err();
        assert_eq!(err.message, "The file has no rows: nothing was replaced");
        assert_eq!(count(session.as_mut()).await, Value::Int(3));
        let appended = import(session.as_mut(), &request(false), &empty)
            .await
            .unwrap();
        assert_eq!((appended.rows, appended.replaced), (0, None));
    }

    #[tokio::test]
    async fn read_only_session_refuses() {
        let dir = tempfile::tempdir().unwrap();
        table(&dir, &[]).await.close().await;
        let mut session = database(&dir, true).await;
        let err = refused_before_reading(session.as_mut(), &request(false)).await;
        assert_eq!(err.kind, DbErrorKind::ReadOnly);
    }

    #[tokio::test]
    async fn unknown_target_column_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = table(&dir, &[]).await;
        let mut req = request(false);
        req.columns[1].target = "nope".into();
        let err = refused_before_reading(session.as_mut(), &req).await;
        assert_eq!(err.message, "Column nope is not in the table");
        assert_eq!(count(session.as_mut()).await, Value::Int(0));
    }
}
