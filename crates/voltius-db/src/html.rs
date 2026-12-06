use crate::export::cell_text;
use crate::xlsx::CellKind;
use crate::Value;

pub(crate) const HTML_END: &str = "</tbody></table></body></html>\n";

const STYLE: &str = concat!(
    "body { font: 13px system-ui, sans-serif }",
    " table { border-collapse: collapse }",
    " th, td { border: 1px solid #ddd; padding: 4px 8px; white-space: pre-wrap;",
    " overflow-wrap: anywhere;",
    " vertical-align: top; text-align: left }",
    " th { position: sticky; top: 0; background: #f4f4f5 }",
    " th.n { text-align: right }",
    " td.n { text-align: right; font-variant-numeric: tabular-nums }",
    " td.null { color: #888; font-style: italic }",
    " @media (prefers-color-scheme: dark) {",
    " body { background: #18181b; color: #e4e4e7 }",
    " th, td { border-color: #3f3f46 }",
    " th { background: #27272a }",
    " td.null { color: #71717a } }",
);

fn escape_into(text: &str, out: &mut String) {
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
}

fn cell(tag: &str, class: Option<&str>, text: &str, out: &mut String) {
    out.push('<');
    out.push_str(tag);
    if let Some(class) = class {
        out.push_str(" class=\"");
        out.push_str(class);
        out.push('"');
    }
    out.push('>');
    escape_into(text, out);
    out.push_str("</");
    out.push_str(tag);
    out.push('>');
}

fn number_class(numeric: &[bool], col: usize) -> Option<&'static str> {
    numeric.get(col).copied().unwrap_or(false).then_some("n")
}

pub(crate) fn numeric_columns(kinds: &[CellKind], rows: &[Vec<Value>]) -> Vec<bool> {
    let first = |col: usize| {
        let mut values = rows.iter().filter_map(|row| row.get(col));
        values.find(|v| !matches!(v, Value::Null))
    };
    kinds
        .iter()
        .enumerate()
        .map(|(col, kind)| {
            *kind == CellKind::Decimal
                || matches!(first(col), Some(Value::Int(_) | Value::Float(_)))
        })
        .collect()
}

pub(crate) fn html_head(title: &str, columns: &[String], numeric: &[bool]) -> String {
    let mut out = String::from(
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>",
    );
    escape_into(title, &mut out);
    out.push_str("</title><style>");
    out.push_str(STYLE);
    out.push_str("</style></head><body><table><thead><tr>");
    for (col, name) in columns.iter().enumerate() {
        cell("th", number_class(numeric, col), name, &mut out);
    }
    out.push_str("</tr></thead><tbody>\n");
    out
}

pub(crate) fn html_row(row: &[Value], numeric: &[bool]) -> String {
    let mut out = String::from("<tr>");
    for (col, value) in row.iter().enumerate() {
        match value {
            Value::Null => cell("td", Some("null"), "NULL", &mut out),
            value => cell(
                "td",
                number_class(numeric, col),
                &cell_text(value),
                &mut out,
            ),
        }
    }
    out.push_str("</tr>\n");
    out
}
