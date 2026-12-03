use crate::{Column, ResultSink};
use chrono::NaiveDateTime;
use serde::Serialize;
use std::fmt::Write;

const PREVIEW_BYTES: usize = 64;
const JS_SAFE_INT: i64 = (1 << 53) - 1;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "t", content = "v", rename_all = "snake_case")]
pub enum Value {
    Null,
    Bool(bool),
    Int(i64),
    Float(f64),
    Text(String),
    Bytes { len: usize, hex: String },
}

impl Value {
    pub fn int(v: i64) -> Self {
        if (-JS_SAFE_INT..=JS_SAFE_INT).contains(&v) {
            Value::Int(v)
        } else {
            Value::Text(v.to_string())
        }
    }

    pub fn bytes(data: &[u8]) -> Self {
        let mut hex = String::with_capacity(PREVIEW_BYTES * 2);
        for b in data.iter().take(PREVIEW_BYTES) {
            let _ = write!(hex, "{b:02x}");
        }
        Value::Bytes {
            len: data.len(),
            hex,
        }
    }

    pub(crate) fn text(&self) -> String {
        match self {
            Value::Null => String::new(),
            Value::Bool(b) => b.to_string(),
            Value::Int(i) => i.to_string(),
            Value::Float(f) => f.to_string(),
            Value::Text(s) => s.clone(),
            Value::Bytes { hex, .. } => hex.clone(),
        }
    }

    pub(crate) fn truthy(&self) -> bool {
        match self {
            Value::Bool(b) => *b,
            Value::Int(i) => *i != 0,
            Value::Text(s) => matches!(s.to_ascii_lowercase().as_str(), "yes" | "true" | "t" | "1"),
            _ => false,
        }
    }

    pub(crate) fn json(self) -> serde_json::Value {
        match self {
            Value::Null => serde_json::Value::Null,
            Value::Bool(b) => b.into(),
            Value::Int(i) => i.into(),
            Value::Float(f) => f.into(),
            Value::Text(s) => s.into(),
            Value::Bytes { hex, .. } => format!("\\x{hex}").into(),
        }
    }
}

pub(crate) fn iso_datetime(dt: NaiveDateTime) -> String {
    dt.format("%Y-%m-%dT%H:%M:%S%.f").to_string()
}

#[derive(Debug, Default)]
pub struct Collected {
    pub results: Vec<(Vec<Column>, Vec<Vec<Value>>)>,
}

impl ResultSink for Collected {
    fn begin_result(&mut self, columns: Vec<Column>) {
        self.results.push((columns, Vec::new()));
    }

    fn rows(&mut self, rows: Vec<Vec<Value>>) {
        if let Some((_, all)) = self.results.last_mut() {
            all.extend(rows);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ints_beyond_js_precision_become_text() {
        assert_eq!(Value::int(JS_SAFE_INT), Value::Int(JS_SAFE_INT));
        assert_eq!(Value::int(-JS_SAFE_INT), Value::Int(-JS_SAFE_INT));
        let big = Value::Text("9007199254740992".into());
        assert_eq!(Value::int(JS_SAFE_INT + 1), big);
        let min = Value::Text(i64::MIN.to_string());
        assert_eq!(Value::int(i64::MIN), min);
    }

    #[test]
    fn bytes_keep_length_and_preview_only() {
        let Value::Bytes { len, hex } = Value::bytes(&[0xab; 100]) else {
            panic!("not bytes");
        };
        assert_eq!(len, 100);
        assert_eq!(hex.len(), PREVIEW_BYTES * 2);
        assert!(hex.starts_with("abab"));
    }

    #[test]
    fn serializes_adjacently_tagged() {
        let json = serde_json::to_value(Value::bytes(&[1, 2])).unwrap();
        let expected = serde_json::json!({"t": "bytes", "v": {"len": 2, "hex": "0102"}});
        assert_eq!(json, expected);
        let null = serde_json::to_value(Value::Null).unwrap();
        assert_eq!(null, serde_json::json!({"t": "null"}));
    }
}
