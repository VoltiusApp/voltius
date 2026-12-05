use crate::copy::types::{kind, Kind};
use crate::copy::values::split_zone;
use crate::value::hex;
use crate::{Engine, Value};
use chrono::{NaiveDate, NaiveTime, Timelike};
use std::fmt::Write as _;
use std::io::{self, Write};
use zip::write::{SimpleFileOptions, StreamWriter};
use zip::{CompressionMethod, ZipWriter};

const MAX_COLUMNS: usize = 16_384;
const SHEET_ROWS: u64 = 1_048_576;
const SHEET_BYTES: u64 = 3 << 30;
const CELL_UNITS: usize = 32_767;
const MIN_WIDTH: usize = 8;
const MAX_WIDTH: usize = 60;
const XML_DECL: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#;
const MAIN_NS: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_REL_NS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const INLINE: &str = r#" t="inlineStr""#;
const HEADER_INLINE: &str = r#" s="1" t="inlineStr""#;

const STYLES: &str = concat!(
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
    r#"<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">"#,
    r#"<numFmts count="3">"#,
    r#"<numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>"#,
    r#"<numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/>"#,
    r#"<numFmt numFmtId="166" formatCode="hh:mm:ss"/>"#,
    r#"</numFmts>"#,
    r#"<fonts count="2">"#,
    r#"<font><sz val="11"/><name val="Calibri"/></font>"#,
    r#"<font><b/><sz val="11"/><name val="Calibri"/></font>"#,
    r#"</fonts>"#,
    r#"<fills count="2"><fill><patternFill patternType="none"/></fill>"#,
    r#"<fill><patternFill patternType="gray125"/></fill></fills>"#,
    r#"<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>"#,
    r#"<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>"#,
    r#"<cellXfs count="5">"#,
    r#"<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>"#,
    r#"<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>"#,
    r#"<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>"#,
    r#"<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>"#,
    r#"<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>"#,
    r#"</cellXfs>"#,
    r#"<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>"#,
    r#"</styleSheet>"#,
);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CellKind {
    General,
    Date,
    DateTime,
    Time,
    Decimal,
}

pub(crate) fn cell_kind(engine: Engine, type_name: &str) -> CellKind {
    match kind(engine, type_name) {
        Kind::Date => CellKind::Date,
        Kind::Timestamp { .. } => CellKind::DateTime,
        Kind::Time { .. } => CellKind::Time,
        Kind::Decimal { .. } => CellKind::Decimal,
        _ => CellKind::General,
    }
}

pub(crate) struct XlsxDone<W> {
    pub out: W,
    pub cut_cells: u64,
}

struct OpenSheet {
    last_row: u64,
    bytes: u64,
}

pub(crate) struct XlsxWriter<W: Write> {
    zip: ZipWriter<StreamWriter<W>>,
    columns: Vec<String>,
    kinds: Vec<CellKind>,
    widths: Option<Vec<usize>>,
    sheets: usize,
    filter_rows: Vec<u64>,
    open: Option<OpenSheet>,
    max_rows: u64,
    max_bytes: u64,
    cut_cells: u64,
    buf: String,
}

fn file_options() -> SimpleFileOptions {
    SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .large_file(false)
}

impl<W: Write> XlsxWriter<W> {
    pub(crate) fn new(out: W) -> Self {
        Self::build(out, SHEET_ROWS, SHEET_BYTES)
    }

    #[cfg(test)]
    fn with_limits(out: W, rows_per_sheet: u64, bytes_per_sheet: u64) -> Self {
        Self::build(out, rows_per_sheet, bytes_per_sheet)
    }

    fn build(out: W, max_rows: u64, max_bytes: u64) -> Self {
        Self {
            zip: ZipWriter::new_stream(out),
            columns: Vec::new(),
            kinds: Vec::new(),
            widths: None,
            sheets: 0,
            filter_rows: Vec::new(),
            open: None,
            max_rows,
            max_bytes,
            cut_cells: 0,
            buf: String::new(),
        }
    }

    pub(crate) fn begin(&mut self, columns: &[String], kinds: Vec<CellKind>) -> io::Result<()> {
        if columns.len() > MAX_COLUMNS {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Excel sheets hold at most 16,384 columns",
            ));
        }
        self.columns = columns.to_vec();
        self.kinds = kinds;
        Ok(())
    }

    pub(crate) fn rows(&mut self, rows: &[Vec<Value>]) -> io::Result<()> {
        if rows.is_empty() {
            return Ok(());
        }
        if self.widths.is_none() {
            self.widths = Some(self.measure(rows));
        }
        for row in rows {
            self.row(row)?;
        }
        Ok(())
    }

    pub(crate) fn finish(mut self) -> io::Result<XlsxDone<W>> {
        if self.sheets == 0 {
            self.open_sheet()?;
        }
        self.close_sheet()?;
        self.package_parts()?;
        let stream = self.zip.finish().map_err(io::Error::other)?;
        Ok(XlsxDone {
            out: stream.into_inner(),
            cut_cells: self.cut_cells,
        })
    }

    fn measure(&self, rows: &[Vec<Value>]) -> Vec<usize> {
        let mut widths: Vec<usize> = self.columns.iter().map(|c| c.chars().count()).collect();
        for row in rows {
            for (width, value) in widths.iter_mut().zip(row) {
                *width = (*width).max(display_len(value));
            }
        }
        widths
            .into_iter()
            .map(|w| w.clamp(MIN_WIDTH, MAX_WIDTH))
            .collect()
    }

    fn row(&mut self, values: &[Value]) -> io::Result<()> {
        let full = self
            .open
            .as_ref()
            .is_none_or(|s| s.last_row + 1 > self.max_rows || s.bytes >= self.max_bytes);
        if full {
            self.close_sheet()?;
            self.open_sheet()?;
        }
        let row_no = self.open.as_ref().map_or(1, |s| s.last_row) + 1;
        self.buf.clear();
        let _ = write!(self.buf, "<row r=\"{row_no}\">");
        for (col, value) in values.iter().enumerate() {
            let kind = self.kinds.get(col).copied().unwrap_or(CellKind::General);
            if cell_xml(col, row_no, value, kind, &mut self.buf) {
                self.cut_cells += 1;
            }
        }
        self.buf.push_str("</row>");
        if let Some(sheet) = self.open.as_mut() {
            sheet.last_row = row_no;
        }
        self.flush_buf()
    }

    fn open_sheet(&mut self) -> io::Result<()> {
        if self.widths.is_none() {
            self.widths = Some(self.measure(&[]));
        }
        self.sheets += 1;
        self.zip
            .start_file(
                format!("xl/worksheets/sheet{}.xml", self.sheets),
                file_options(),
            )
            .map_err(io::Error::other)?;
        self.buf.clear();
        self.buf.push_str(XML_DECL);
        let _ = write!(
            self.buf,
            "<worksheet xmlns=\"{MAIN_NS}\"><sheetViews><sheetView workbookViewId=\"0\">\
             <pane ySplit=\"1\" topLeftCell=\"A2\" activePane=\"bottomLeft\" state=\"frozen\"/></sheetView></sheetViews>"
        );
        if let Some(widths) = self.widths.as_ref().filter(|w| !w.is_empty()) {
            self.buf.push_str("<cols>");
            for (i, width) in widths.iter().enumerate() {
                let n = i + 1;
                let _ = write!(
                    self.buf,
                    "<col min=\"{n}\" max=\"{n}\" width=\"{width}\" customWidth=\"1\"/>"
                );
            }
            self.buf.push_str("</cols>");
        }
        self.buf.push_str("<sheetData><row r=\"1\">");
        for (col, name) in self.columns.iter().enumerate() {
            if inline_cell(col, 1, HEADER_INLINE, name, &mut self.buf) {
                self.cut_cells += 1;
            }
        }
        self.buf.push_str("</row>");
        self.open = Some(OpenSheet {
            last_row: 1,
            bytes: 0,
        });
        self.flush_buf()
    }

    fn close_sheet(&mut self) -> io::Result<()> {
        let Some(sheet) = self.open.as_ref() else {
            return Ok(());
        };
        let last_row = sheet.last_row;
        self.buf.clear();
        self.buf.push_str("</sheetData><autoFilter ref=\"A1:");
        push_column_name(self.columns.len().saturating_sub(1), &mut self.buf);
        let _ = write!(self.buf, "{last_row}\"/></worksheet>");
        self.flush_buf()?;
        self.filter_rows.push(last_row);
        self.open = None;
        Ok(())
    }

    fn flush_buf(&mut self) -> io::Result<()> {
        self.zip.write_all(self.buf.as_bytes())?;
        if let Some(sheet) = self.open.as_mut() {
            sheet.bytes += self.buf.len() as u64;
        }
        self.buf.clear();
        Ok(())
    }

    fn part(&mut self, name: &str, body: &str) -> io::Result<()> {
        self.zip
            .start_file(name, file_options())
            .map_err(io::Error::other)?;
        self.zip.write_all(body.as_bytes())
    }

    fn package_parts(&mut self) -> io::Result<()> {
        let mut types = format!(
            "{XML_DECL}<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">\
             <Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
             <Default Extension=\"xml\" ContentType=\"application/xml\"/>\
             <Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>\
             <Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/>"
        );
        let mut workbook =
            format!("{XML_DECL}<workbook xmlns=\"{MAIN_NS}\" xmlns:r=\"{REL_NS}\"><sheets>");
        let mut rels = format!("{XML_DECL}<Relationships xmlns=\"{PACKAGE_REL_NS}\">");
        for n in 1..=self.sheets {
            let _ = write!(
                types,
                "<Override PartName=\"/xl/worksheets/sheet{n}.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>"
            );
            let _ = write!(
                workbook,
                "<sheet name=\"Sheet{n}\" sheetId=\"{n}\" r:id=\"rId{n}\"/>"
            );
            let _ = write!(
                rels,
                "<Relationship Id=\"rId{n}\" Type=\"{REL_NS}/worksheet\" Target=\"worksheets/sheet{n}.xml\"/>"
            );
        }
        types.push_str("</Types>");
        let mut last_col = String::new();
        push_column_name(self.columns.len().saturating_sub(1), &mut last_col);
        workbook.push_str("</sheets><definedNames>");
        for (i, last_row) in self.filter_rows.iter().enumerate() {
            let _ = write!(
                workbook,
                "<definedName name=\"_xlnm._FilterDatabase\" localSheetId=\"{i}\" hidden=\"1\">'Sheet{n}'!$A$1:${last_col}${last_row}</definedName>",
                n = i + 1
            );
        }
        workbook.push_str("</definedNames></workbook>");
        let _ = write!(
            rels,
            "<Relationship Id=\"rId{}\" Type=\"{REL_NS}/styles\" Target=\"styles.xml\"/></Relationships>",
            self.sheets + 1
        );
        let root_rels = format!(
            "{XML_DECL}<Relationships xmlns=\"{PACKAGE_REL_NS}\">\
             <Relationship Id=\"rId1\" Type=\"{REL_NS}/officeDocument\" Target=\"xl/workbook.xml\"/>\
             </Relationships>"
        );
        self.part("xl/workbook.xml", &workbook)?;
        self.part("xl/_rels/workbook.xml.rels", &rels)?;
        self.part("xl/styles.xml", STYLES)?;
        self.part("_rels/.rels", &root_rels)?;
        self.part("[Content_Types].xml", &types)
    }
}

#[cfg(test)]
fn column_name(index: usize) -> String {
    let mut name = String::new();
    push_column_name(index, &mut name);
    name
}

fn push_column_name(mut index: usize, out: &mut String) {
    let mut letters = [0u8; 4];
    let mut n = 0;
    loop {
        letters[n] = b'A' + (index % 26) as u8;
        n += 1;
        if index < 26 {
            break;
        }
        index = index / 26 - 1;
    }
    out.extend(letters[..n].iter().rev().map(|b| char::from(*b)));
}

fn display_len(value: &Value) -> usize {
    match value {
        Value::Null => 0,
        Value::Bool(_) => 5,
        Value::Int(i) => i.to_string().len(),
        Value::Float(f) => f.to_string().len(),
        Value::Text(text) | Value::TextPreview { text, .. } => text.chars().count(),
        Value::Bytes { data, .. } => 2 + data.len() * 2,
    }
}

fn open_cell(col: usize, row: u64, attrs: &str, out: &mut String) {
    out.push_str("<c r=\"");
    push_column_name(col, out);
    let _ = write!(out, "{row}\"{attrs}>");
}

fn clip(text: &str) -> (&str, bool) {
    if text.len() <= CELL_UNITS {
        return (text, false);
    }
    let mut units = 0;
    for (i, c) in text.char_indices() {
        units += c.len_utf16();
        if units > CELL_UNITS {
            return (&text[..i], true);
        }
    }
    (text, false)
}

fn is_escape_literal(rest: &[u8]) -> bool {
    rest.len() >= 7
        && rest[1] == b'x'
        && rest[2..6].iter().all(u8::is_ascii_hexdigit)
        && rest[6] == b'_'
}

fn escape_into(text: &str, out: &mut String) {
    let bytes = text.as_bytes();
    for (i, c) in text.char_indices() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\t' | '\n' => out.push(c),
            '_' if is_escape_literal(&bytes[i..]) => out.push_str("_x005F_"),
            c if (c as u32) < 0x20 || matches!(c, '\u{fffe}' | '\u{ffff}') => {
                let _ = write!(out, "_x{:04X}_", c as u32);
            }
            c => out.push(c),
        }
    }
}

fn inline_cell(col: usize, row: u64, attrs: &str, text: &str, out: &mut String) -> bool {
    let (text, cut) = clip(text);
    open_cell(col, row, attrs, out);
    let preserve = text.starts_with(char::is_whitespace)
        || text.ends_with(char::is_whitespace)
        || text.contains('\n');
    out.push_str(if preserve {
        "<is><t xml:space=\"preserve\">"
    } else {
        "<is><t>"
    });
    escape_into(text, out);
    out.push_str("</t></is></c>");
    cut
}

fn number_cell(
    col: usize,
    row: u64,
    attrs: &str,
    number: impl std::fmt::Display,
    out: &mut String,
) {
    open_cell(col, row, attrs, out);
    let _ = write!(out, "<v>{number}</v></c>");
}

fn style_attrs(kind: CellKind) -> &'static str {
    match kind {
        CellKind::Date => r#" s="2""#,
        CellKind::DateTime => r#" s="3""#,
        CellKind::Time => r#" s="4""#,
        CellKind::General | CellKind::Decimal => "",
    }
}

pub(crate) fn excel_serial(text: &str, kind: CellKind) -> Option<f64> {
    let text = text.trim();
    let day = text
        .get(..10)
        .and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok());
    let (body, _) = split_zone(text, if day.is_some() { 10 } else { 0 });
    let body = body.trim_end();
    let clock = match day {
        Some(_) => body[10..].trim_start_matches(['T', 't', ' ']),
        None => body,
    };
    let time = match clock {
        "" => None,
        clock => Some(NaiveTime::parse_from_str(clock, "%H:%M:%S%.f").ok()?),
    };
    let fraction = time.map_or(0.0, |t| {
        (f64::from(t.num_seconds_from_midnight()) + f64::from(t.nanosecond()) / 1e9) / 86_400.0
    });
    match (kind, day, time) {
        (CellKind::Time, None, Some(_)) => Some(fraction),
        (CellKind::Date | CellKind::DateTime, Some(day), _) => {
            let epoch = NaiveDate::from_ymd_opt(1899, 12, 30)?;
            let first_valid = NaiveDate::from_ymd_opt(1900, 3, 1)?;
            (day >= first_valid)
                .then(|| day.signed_duration_since(epoch).num_days() as f64 + fraction)
        }
        _ => None,
    }
}

pub(crate) fn excel_decimal(text: &str) -> Option<&str> {
    let body = text.strip_prefix(['+', '-']).unwrap_or(text);
    let (int, frac) = match body.split_once('.') {
        Some((int, frac)) if !frac.is_empty() => (int, frac),
        Some(_) => return None,
        None => (body, ""),
    };
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if !digits(int) || !(frac.is_empty() || digits(frac)) {
        return None;
    }
    let frac = frac.trim_end_matches('0');
    let significant = int
        .chars()
        .chain(frac.chars())
        .skip_while(|c| *c == '0')
        .count();
    (significant <= 15).then(|| text.strip_prefix('+').unwrap_or(text))
}

fn typed_cell(col: usize, row: u64, text: &str, kind: CellKind, out: &mut String) -> bool {
    let number = match kind {
        CellKind::General => return false,
        CellKind::Decimal => {
            let Some(decimal) = excel_decimal(text) else {
                return false;
            };
            number_cell(col, row, "", decimal, out);
            return true;
        }
        _ => excel_serial(text, kind),
    };
    let Some(serial) = number else {
        return false;
    };
    number_cell(col, row, style_attrs(kind), serial, out);
    true
}

pub(crate) fn cell_xml(
    col: usize,
    row: u64,
    value: &Value,
    kind: CellKind,
    out: &mut String,
) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => {
            open_cell(col, row, r#" t="b""#, out);
            out.push_str(if *b { "<v>1</v></c>" } else { "<v>0</v></c>" });
            false
        }
        Value::Int(i) => {
            let text = i.to_string();
            if excel_decimal(&text).is_some() {
                number_cell(col, row, "", &text, out);
                false
            } else {
                inline_cell(col, row, INLINE, &text, out)
            }
        }
        Value::Float(f) if f.is_finite() => {
            number_cell(col, row, "", format_args!("{f:?}"), out);
            false
        }
        Value::Float(f) => {
            let name = if f.is_nan() {
                "NaN"
            } else if *f > 0.0 {
                "Infinity"
            } else {
                "-Infinity"
            };
            inline_cell(col, row, INLINE, name, out)
        }
        Value::Text(text) => {
            !typed_cell(col, row, text, kind, out) && inline_cell(col, row, INLINE, text, out)
        }
        Value::TextPreview { text, .. } => inline_cell(col, row, INLINE, text, out),
        Value::Bytes { data, .. } => {
            inline_cell(col, row, INLINE, &format!("0x{}", hex(data)), out)
        }
    }
}

#[cfg(test)]
fn read(archive: &mut zip::ZipArchive<std::io::Cursor<Vec<u8>>>, name: &str) -> String {
    use std::io::Read as _;
    let mut text = String::new();
    archive
        .by_name(name)
        .unwrap()
        .read_to_string(&mut text)
        .unwrap();
    text
}

#[cfg(test)]
pub(crate) fn sheet_xml(bytes: &[u8], n: usize) -> String {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes.to_vec())).unwrap();
    read(&mut archive, &format!("xl/worksheets/sheet{n}.xml"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use zip::ZipArchive;

    type Archive = ZipArchive<Cursor<Vec<u8>>>;

    fn build(
        columns: &[&str],
        kinds: Option<Vec<CellKind>>,
        rows: &[Vec<Value>],
        limits: Option<(u64, u64)>,
    ) -> (Archive, u64) {
        let columns: Vec<String> = columns.iter().map(|c| c.to_string()).collect();
        let mut writer = match limits {
            Some((r, b)) => XlsxWriter::with_limits(Vec::new(), r, b),
            None => XlsxWriter::new(Vec::new()),
        };
        let kinds = kinds.unwrap_or_else(|| vec![CellKind::General; columns.len()]);
        writer.begin(&columns, kinds).unwrap();
        writer.rows(rows).unwrap();
        let done = writer.finish().unwrap();
        (
            ZipArchive::new(Cursor::new(done.out)).unwrap(),
            done.cut_cells,
        )
    }

    #[test]
    fn column_names() {
        assert_eq!(column_name(0), "A");
        assert_eq!(column_name(25), "Z");
        assert_eq!(column_name(26), "AA");
        assert_eq!(column_name(701), "ZZ");
        assert_eq!(column_name(702), "AAA");
        assert_eq!(column_name(16383), "XFD");
    }

    #[test]
    fn writes_a_workbook_excel_can_read() {
        let rows = vec![
            vec![
                Value::Int(1),
                Value::Text("a & <b>".into()),
                Value::Bool(true),
                Value::Float(1.5),
                Value::Bytes {
                    len: 2,
                    data: vec![0xde, 0xad],
                },
            ],
            vec![Value::Null; 5],
        ];
        let (mut archive, cut) = build(&["id", "name", "ok", "score", "raw"], None, &rows, None);
        assert_eq!(cut, 0);
        let mut names: Vec<String> = archive
            .file_names()
            .map(|name| name.unwrap().into_owned())
            .collect();
        names.sort();
        assert_eq!(
            names,
            [
                "[Content_Types].xml",
                "_rels/.rels",
                "xl/_rels/workbook.xml.rels",
                "xl/styles.xml",
                "xl/workbook.xml",
                "xl/worksheets/sheet1.xml",
            ]
        );
        let sheet = read(&mut archive, "xl/worksheets/sheet1.xml");
        assert!(sheet.contains("<c r=\"A2\"><v>1</v></c>"));
        assert!(sheet.contains("a &amp; &lt;b&gt;"));
        assert!(sheet.contains("t=\"b\"><v>1</v>"));
        assert!(sheet.contains("<v>1.5</v>"));
        assert!(sheet.contains("0xdead"));
        assert!(!sheet.contains("<c r=\"A3\""));
        assert!(sheet.contains("<pane ySplit=\"1\""));
        assert!(sheet.contains("<autoFilter ref=\"A1:E3\"/>"));
        assert!(sheet.contains("<c r=\"A1\" s=\"1\""));
    }

    #[test]
    fn escapes_what_xml_cannot_carry() {
        let rows = vec![vec![Value::Text("a\u{1}b _x0041_ ".into())]];
        let (mut archive, _) = build(&["t"], None, &rows, None);
        let sheet = read(&mut archive, "xl/worksheets/sheet1.xml");
        assert!(sheet.contains("a_x0001_b _x005F_x0041_ "));
        assert!(sheet.contains("xml:space=\"preserve\""));
    }

    #[test]
    fn cuts_overlong_text_and_counts() {
        let rows = vec![vec![
            Value::Text("é".repeat(40_000)),
            Value::Text("a".repeat(32_767)),
        ]];
        let (mut archive, cut) = build(&["a", "b"], None, &rows, None);
        assert_eq!(cut, 1);
        let sheet = read(&mut archive, "xl/worksheets/sheet1.xml");
        assert_eq!(sheet.matches('é').count(), 32_767);
    }

    #[test]
    fn rolls_over_to_a_new_sheet() {
        let rows: Vec<Vec<Value>> = (1..=3).map(|i| vec![Value::Int(i)]).collect();
        let (mut archive, _) = build(&["n"], None, &rows, Some((3, u64::MAX)));
        let first = read(&mut archive, "xl/worksheets/sheet1.xml");
        let second = read(&mut archive, "xl/worksheets/sheet2.xml");
        assert!(first.contains("<c r=\"A1\" s=\"1\""));
        assert!(first.contains("<c r=\"A2\"><v>1</v></c>"));
        assert!(first.contains("<c r=\"A3\"><v>2</v></c>"));
        assert!(first.contains("<autoFilter ref=\"A1:A3\"/>"));
        assert!(second.contains("<c r=\"A1\" s=\"1\""));
        assert!(second.contains("<c r=\"A2\"><v>3</v></c>"));
        assert!(second.contains("<autoFilter ref=\"A1:A2\"/>"));
        let workbook = read(&mut archive, "xl/workbook.xml");
        assert!(workbook.contains("name=\"Sheet1\""));
        assert!(workbook.contains("name=\"Sheet2\""));
        assert!(workbook.contains(
            "<definedName name=\"_xlnm._FilterDatabase\" localSheetId=\"0\" hidden=\"1\">'Sheet1'!$A$1:$A$3</definedName>"
        ));
        assert!(workbook.contains(
            "<definedName name=\"_xlnm._FilterDatabase\" localSheetId=\"1\" hidden=\"1\">'Sheet2'!$A$1:$A$2</definedName>"
        ));
        let types = read(&mut archive, "[Content_Types].xml");
        assert!(types.contains("/xl/worksheets/sheet1.xml"));
        assert!(types.contains("/xl/worksheets/sheet2.xml"));
    }

    #[test]
    fn rolls_over_when_a_sheet_reaches_the_byte_limit() {
        let rows: Vec<Vec<Value>> = (1..=2).map(|i| vec![Value::Int(i)]).collect();
        let (mut archive, _) = build(&["n"], None, &rows, Some((u64::MAX, 1)));
        let first = read(&mut archive, "xl/worksheets/sheet1.xml");
        let second = read(&mut archive, "xl/worksheets/sheet2.xml");
        assert!(first.contains("<c r=\"A2\"><v>1</v></c>"));
        assert!(second.contains("<c r=\"A1\" s=\"1\""));
        assert!(second.contains("<c r=\"A2\"><v>2</v></c>"));
        assert!(!second.contains("<v>1</v>"));
    }

    #[test]
    fn integers_beyond_fifteen_digits_stay_exact_as_text() {
        let cell = |i: i64| {
            let mut out = String::new();
            cell_xml(0, 2, &Value::Int(i), CellKind::General, &mut out);
            out
        };
        assert_eq!(
            cell(999_999_999_999_999),
            "<c r=\"A2\"><v>999999999999999</v></c>"
        );
        assert_eq!(cell(-42), "<c r=\"A2\"><v>-42</v></c>");
        for i in [4_111_111_111_111_111, i64::MIN] {
            let out = cell(i);
            assert!(out.contains("t=\"inlineStr\""), "{out}");
            assert!(out.contains(&format!("<t>{i}</t>")), "{out}");
        }
    }

    #[test]
    fn refuses_too_many_columns() {
        let columns: Vec<String> = (0..16_385).map(|i| i.to_string()).collect();
        let mut writer = XlsxWriter::new(Vec::new());
        let err = writer.begin(&columns, Vec::new()).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
    }

    #[test]
    fn empty_result_is_a_valid_workbook() {
        let (mut archive, _) = build(&["a", "b"], None, &[], None);
        let sheet = read(&mut archive, "xl/worksheets/sheet1.xml");
        assert!(sheet.contains("<c r=\"A1\" s=\"1\""));
        assert!(sheet.contains("<c r=\"B1\" s=\"1\""));
        assert!(sheet.contains("<autoFilter ref=\"A1:B1\"/>"));
    }

    #[test]
    fn serial_dates() {
        use CellKind::*;
        assert_eq!(excel_serial("1900-03-01", Date), Some(61.0));
        assert_eq!(excel_serial("2024-02-29", Date), Some(45351.0));
        assert_eq!(excel_serial("2024-02-29T12:00:00", DateTime), Some(45351.5));
        assert_eq!(
            excel_serial("2024-02-29 06:00:00+02:00", DateTime),
            Some(45351.25)
        );
        assert_eq!(
            excel_serial("2024-02-29 06:00:00 +02:00", DateTime),
            Some(45351.25)
        );
        assert_eq!(excel_serial("18:00:00", Time), Some(0.75));
        assert_eq!(excel_serial("1899-12-31", Date), None);
        assert_eq!(excel_serial("not a date", Date), None);
        assert_eq!(excel_serial("2024-02-29", Time), None);
    }

    #[test]
    fn decimals_within_fifteen_digits() {
        assert_eq!(excel_decimal("123.4500"), Some("123.4500"));
        assert_eq!(excel_decimal("+7"), Some("7"));
        assert_eq!(excel_decimal("-0.5"), Some("-0.5"));
        assert_eq!(
            excel_decimal("0.000000000000001"),
            Some("0.000000000000001")
        );
        assert_eq!(excel_decimal("1234567890123456"), None);
        assert_eq!(excel_decimal("1e5"), None);
        assert_eq!(excel_decimal("NaN"), None);
        assert_eq!(excel_decimal("1."), None);
    }

    #[test]
    fn typed_cells() {
        let rows = [vec![
            Value::Text("2024-02-29".into()),
            Value::Text("99999999999999999".into()),
        ]];
        let kinds = Some(vec![CellKind::Date, CellKind::Decimal]);
        let (mut archive, _) = build(&["d", "n"], kinds, &rows, None);
        let sheet = read(&mut archive, "xl/worksheets/sheet1.xml");
        assert!(sheet.contains("<c r=\"A2\" s=\"2\"><v>45351</v></c>"));
        assert!(sheet.contains("<c r=\"B2\" t=\"inlineStr\"><is><t>99999999999999999</t></is></c>"));
    }

    #[test]
    fn float_forms() {
        let mut out = String::new();
        cell_xml(0, 2, &Value::Float(1e300), CellKind::General, &mut out);
        cell_xml(1, 2, &Value::Float(1.5), CellKind::General, &mut out);
        assert!(out.contains("<v>1e300</v>"));
        assert!(out.contains("<v>1.5</v>"));
    }

    #[test]
    fn cell_kinds_follow_wire_names() {
        use CellKind::*;
        let cases = [
            (Engine::Postgres, "date", Date),
            (Engine::Postgres, "timestamptz", DateTime),
            (Engine::Postgres, "timetz", Time),
            (Engine::Postgres, "numeric", Decimal),
            (Engine::Mysql, "newdecimal", Decimal),
            (Engine::Mysql, "newdate", Date),
            (Engine::Mariadb, "datetime2", DateTime),
            (Engine::Mysql, "time2", Time),
            (Engine::Mssql, "Daten", Date),
            (Engine::Mssql, "Timen", Time),
            (Engine::Mssql, "DatetimeOffsetn", DateTime),
            (Engine::Mssql, "Numericn", Decimal),
            (Engine::Sqlite, "DATETIME", DateTime),
            (Engine::Sqlite, "DECIMAL(10,2)", Decimal),
            (Engine::Sqlite, "INTEGER", General),
        ];
        for (engine, name, expected) in cases {
            assert_eq!(cell_kind(engine, name), expected, "{engine:?} {name}");
        }
    }
}
