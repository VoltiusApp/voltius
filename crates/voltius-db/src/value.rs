use crate::{Column, ResultSink};
use chrono::NaiveDateTime;
use serde::{Serialize, Serializer};
use std::fmt::Write;

const PREVIEW_BYTES: usize = 64;
const JS_SAFE_INT: i64 = (1 << 53) - 1;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "t", content = "v", rename_all = "snake_case")]
pub enum Value {
    Null,
    Bool(bool),
    Int(i64),
    #[serde(serialize_with = "float_wire")]
    Float(f64),
    Text(String),
    // A prefix of the value unless the run asked for whole values.
    Bytes {
        len: usize,
        #[serde(rename = "hex", serialize_with = "hex_preview")]
        data: Vec<u8>,
    },
}

pub(crate) fn hex(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len() * 2);
    for b in data {
        let _ = write!(out, "{b:02x}");
    }
    out
}

// JSON has no NaN or Infinity; null would lose the value.
fn float_name(f: f64) -> Option<&'static str> {
    if f.is_nan() {
        Some("NaN")
    } else if f.is_infinite() {
        Some(if f > 0.0 { "Infinity" } else { "-Infinity" })
    } else {
        None
    }
}

fn float_wire<S: Serializer>(f: &f64, s: S) -> Result<S::Ok, S::Error> {
    match float_name(*f) {
        Some(name) => s.serialize_str(name),
        None => s.serialize_f64(*f),
    }
}

fn hex_preview<S: Serializer>(data: &[u8], s: S) -> Result<S::Ok, S::Error> {
    s.serialize_str(&hex(&data[..data.len().min(PREVIEW_BYTES)]))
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
        Value::Bytes {
            len: data.len(),
            data: data.to_vec(),
        }
    }

    pub(crate) fn clip(&mut self) {
        if let Value::Bytes { data, .. } = self {
            data.truncate(PREVIEW_BYTES);
            data.shrink_to_fit();
        }
    }

    pub(crate) fn text(&self) -> String {
        match self {
            Value::Null => String::new(),
            Value::Bool(b) => b.to_string(),
            Value::Int(i) => i.to_string(),
            Value::Float(f) => float_name(*f).map_or_else(|| f.to_string(), str::to_owned),
            Value::Text(s) => s.clone(),
            Value::Bytes { data, .. } => hex(data),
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
            Value::Float(f) => float_name(f).map_or_else(|| f.into(), Into::into),
            Value::Text(s) => s.into(),
            Value::Bytes { data, .. } => format!("\\x{}", hex(&data)).into(),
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

impl Collected {
    pub fn into_first_rows(self) -> Vec<Vec<Value>> {
        let first = self.results.into_iter().next();
        first.map(|(_, rows)| rows).unwrap_or_default()
    }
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
    fn bytes_keep_length_and_serialize_a_preview() {
        let mut value = Value::bytes(&[0xab; 100]);
        let json = serde_json::to_value(&value).unwrap();
        assert_eq!(json["v"]["len"], 100);
        assert_eq!(json["v"]["hex"].as_str().unwrap().len(), PREVIEW_BYTES * 2);
        value.clip();
        let Value::Bytes { len, data } = value else {
            panic!("not bytes");
        };
        assert_eq!((len, data.len()), (100, PREVIEW_BYTES));
    }

    #[test]
    fn non_finite_floats_travel_as_their_names() {
        for (f, name) in [
            (f64::NAN, "NaN"),
            (f64::INFINITY, "Infinity"),
            (f64::NEG_INFINITY, "-Infinity"),
        ] {
            let json = serde_json::to_value(Value::Float(f)).unwrap();
            assert_eq!(json, serde_json::json!({"t": "float", "v": name}));
            assert_eq!(Value::Float(f).json(), serde_json::json!(name));
            assert_eq!(Value::Float(f).text(), name);
        }
        let finite = serde_json::to_value(Value::Float(1.5)).unwrap();
        assert_eq!(finite, serde_json::json!({"t": "float", "v": 1.5}));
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
