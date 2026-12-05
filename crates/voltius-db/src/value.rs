use crate::{Column, ResultSink};
use chrono::{NaiveDateTime, SubsecRound, Timelike};
use serde::de::{self, Unexpected};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::fmt::Write;

const PREVIEW_BYTES: usize = 64;
pub(crate) const TEXT_PREVIEW_BYTES: usize = 1024;
const JS_SAFE_INT: i64 = (1 << 53) - 1;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", content = "v", rename_all = "snake_case")]
pub enum Value {
    Null,
    Bool(bool),
    Int(i64),
    #[serde(serialize_with = "float_wire", deserialize_with = "float_from_wire")]
    Float(f64),
    Text(String),
    // A prefix of the value unless the run asked for whole values.
    Bytes {
        len: usize,
        #[serde(
            rename = "hex",
            serialize_with = "hex_preview",
            deserialize_with = "bytes_from_hex"
        )]
        data: Vec<u8>,
    },
    /// The first bytes of a longer text, cut on a char boundary; `len` is the whole value's byte length.
    TextPreview {
        len: usize,
        text: String,
    },
}

pub(crate) fn hex(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len() * 2);
    for b in data {
        let _ = write!(out, "{b:02x}");
    }
    out
}

pub(crate) fn opt_text(value: &Value) -> Option<String> {
    match value {
        Value::Null => None,
        v => Some(v.text()),
    }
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

fn float_from_wire<'de, D: Deserializer<'de>>(d: D) -> Result<f64, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Wire {
        Number(f64),
        Name(String),
    }
    match Wire::deserialize(d)? {
        Wire::Number(f) => Ok(f),
        Wire::Name(name) => [f64::NAN, f64::INFINITY, f64::NEG_INFINITY]
            .into_iter()
            .find(|&f| float_name(f) == Some(name.as_str()))
            .ok_or_else(|| {
                <D::Error as de::Error>::invalid_value(Unexpected::Str(&name), &"a number")
            }),
    }
}

fn bytes_from_hex<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
    let text = String::deserialize(d)?;
    let invalid = || <D::Error as de::Error>::invalid_value(Unexpected::Str(&text), &"hex");
    (0..text.len())
        .step_by(2)
        .map(|i| {
            let pair = text
                .get(i..i + 2)
                .filter(|p| p.bytes().all(|b| b.is_ascii_hexdigit()));
            u8::from_str_radix(pair.ok_or_else(invalid)?, 16).map_err(|_| invalid())
        })
        .collect()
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

    pub(crate) fn clip(&mut self, text_limit: Option<usize>) {
        match self {
            Value::Bytes { data, .. } => {
                data.truncate(PREVIEW_BYTES);
                data.shrink_to_fit();
            }
            Value::Text(text) => {
                let Some(limit) = text_limit.filter(|&limit| text.len() > limit) else {
                    return;
                };
                let mut cut = limit;
                while !text.is_char_boundary(cut) {
                    cut -= 1;
                }
                let len = text.len();
                *self = Value::TextPreview {
                    len,
                    text: text[..cut].to_owned(),
                };
            }
            _ => {}
        }
    }

    pub(crate) fn text(&self) -> String {
        match self {
            Value::Null => String::new(),
            Value::Bool(b) => b.to_string(),
            Value::Int(i) => i.to_string(),
            Value::Float(f) => float_name(*f).map_or_else(|| f.to_string(), str::to_owned),
            Value::Text(s) | Value::TextPreview { text: s, .. } => s.clone(),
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
            Value::Text(s) | Value::TextPreview { text: s, .. } => s.into(),
            Value::Bytes { data, .. } => format!("\\x{}", hex(&data)).into(),
        }
    }
}

pub(crate) fn iso_datetime(dt: NaiveDateTime) -> String {
    dt.format("%Y-%m-%dT%H:%M:%S%.f").to_string()
}

/// `at` rounded to `digits` of a second, and that fraction as text without trailing zeros.
pub(crate) fn rounded<T: Timelike + SubsecRound>(at: T, digits: u16) -> (T, String) {
    let at = at.round_subsecs(digits);
    let unit = 10u32.pow(9 - u32::from(digits));
    let width = usize::from(digits);
    let text = format!(".{:0width$}", at.nanosecond() / unit);
    let fraction = text.trim_end_matches(['0', '.']).to_owned();
    (at, fraction)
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
    fn fractions_round_to_their_digits_and_drop_trailing_zeros() {
        let at = |nanos| chrono::NaiveTime::from_hms_nano_opt(23, 59, 58, nanos).unwrap();
        let shown = |nanos, digits| {
            let (t, fraction) = rounded(at(nanos), digits);
            format!("{}{fraction}", t.format("%H:%M:%S"))
        };
        assert_eq!(shown(6_666_666, 3), "23:59:58.007");
        assert_eq!(shown(123_456_700, 7), "23:59:58.1234567");
        assert_eq!(shown(1_200, 7), "23:59:58.0000012");
        assert_eq!(shown(500_000_000, 7), "23:59:58.5");
        assert_eq!(shown(0, 7), "23:59:58");
        assert_eq!(shown(999_600_000, 3), "23:59:59");
    }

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
        value.clip(None);
        let Value::Bytes { len, data } = value else {
            panic!("not bytes");
        };
        assert_eq!((len, data.len()), (100, PREVIEW_BYTES));
    }

    #[test]
    fn clips_long_text_on_a_char_boundary() {
        let mut value = Value::Text("é".repeat(600));
        value.clip(Some(1023));
        let Value::TextPreview { len, text } = value else {
            panic!("not a preview");
        };
        assert_eq!(len, 1200);
        assert_eq!(text.len(), 1022);
        assert!(text.chars().all(|c| c == 'é'));
    }

    #[test]
    fn leaves_text_alone_without_a_limit_or_under_it() {
        let mut long = Value::Text("x".repeat(2000));
        long.clip(None);
        assert!(matches!(long, Value::Text(_)));
        let mut short = Value::Text("abc".into());
        short.clip(Some(TEXT_PREVIEW_BYTES));
        assert_eq!(short, Value::Text("abc".into()));
        let mut exact = Value::Text("x".repeat(TEXT_PREVIEW_BYTES));
        exact.clip(Some(TEXT_PREVIEW_BYTES));
        assert!(matches!(exact, Value::Text(_)));
    }

    #[test]
    fn serializes_a_preview() {
        let value = Value::TextPreview {
            len: 5000,
            text: "ab".into(),
        };
        let expected = serde_json::json!({"t": "text_preview", "v": {"len": 5000, "text": "ab"}});
        assert_eq!(serde_json::to_value(&value).unwrap(), expected);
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
    fn wire_round_trip() {
        let back = |v: &Value| -> Value {
            serde_json::from_value(serde_json::to_value(v).unwrap()).unwrap()
        };
        for value in [
            Value::Null,
            Value::Bool(true),
            Value::Int(-42),
            Value::Float(1.5),
            Value::Float(2.0),
            Value::Float(f64::INFINITY),
            Value::Float(f64::NEG_INFINITY),
            Value::Text("héllo".into()),
            Value::bytes(&[0, 0xab, 0xff]),
            Value::TextPreview {
                len: 5000,
                text: "ab".into(),
            },
        ] {
            assert_eq!(back(&value), value);
        }
        let Value::Float(nan) = back(&Value::Float(f64::NAN)) else {
            panic!("not a float");
        };
        assert!(nan.is_nan());
        for hex in ["zz", "+f", "abc"] {
            let bad = serde_json::json!({"t": "bytes", "v": {"len": 1, "hex": hex}});
            assert!(serde_json::from_value::<Value>(bad).is_err());
        }
        let word = serde_json::json!({"t": "float", "v": "lots"});
        assert!(serde_json::from_value::<Value>(word).is_err());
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
