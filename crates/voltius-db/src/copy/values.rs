use super::types::Kind;
use crate::edit::{Builder, Built, ColumnTypes, Render, Slot};
use crate::sql::is_mysql;
use crate::value::{hex, rounded};
use crate::{DbError, Engine, Value};
use chrono::{FixedOffset, NaiveDate, NaiveTime, TimeDelta};

/// Copied rows, each value written for its column's entry in `kinds`.
pub(crate) fn copied_rows(
    engine: Engine,
    table: &str,
    columns: &[String],
    kinds: &[Kind],
    rows: &[Vec<Value>],
    types: &ColumnTypes,
    overriding: bool,
) -> Result<Built, DbError> {
    let mut builder = Builder::new(engine, types, Render::Bind);
    let cells = rows.iter().map(|row| kinds.iter().copied().zip(row));
    let sql = builder.insert(table, columns, cells, overriding, copied)?;
    Ok(builder.built(sql))
}

fn hex_text(engine: Engine, value: &Value) -> Option<String> {
    let text;
    let bytes = match value {
        Value::Null => return None,
        Value::Bytes { data, .. } => data.as_slice(),
        other => {
            text = other.text();
            text.as_bytes()
        }
    };
    let prefix = if engine == Engine::Postgres {
        "\\x"
    } else {
        ""
    };
    Some(format!("{prefix}{}", hex(bytes)))
}

fn numeric(kind: Kind) -> bool {
    matches!(
        kind,
        Kind::Int { .. } | Kind::Decimal { .. } | Kind::Float { .. }
    )
}

// MySQL takes a string bound to a BIT column as its bytes, so a bit arrives as a number.
const BIT: Kind = Kind::Int {
    bytes: 8,
    unsigned: true,
};

/// A copied value written for its column's `kind`; bytes travel as hex the engine decodes.
fn copied(
    builder: &mut Builder,
    column: &str,
    (kind, value): (Kind, &Value),
) -> Result<String, DbError> {
    let engine = builder.engine();
    let ty = builder.type_of(column)?.trim().to_ascii_lowercase();
    let flag_or_number = kind == Kind::Bool || numeric(kind);
    let sqlite_bytes = engine == Engine::Sqlite && matches!(value, Value::Bytes { .. });
    let (text, slot) = if is_mysql(engine) && ty == "bit" {
        (copied_text(engine, BIT, value), Slot::Cast("UNSIGNED"))
    } else if matches!(kind, Kind::Binary { .. }) || (sqlite_bytes && !flag_or_number) {
        (hex_text(engine, value), Slot::Hex)
    } else {
        let untyped = engine == Engine::Sqlite && ty.is_empty();
        let slot = match value {
            Value::Int(_) if untyped => Slot::Cast("INTEGER"),
            Value::Float(_) if untyped => Slot::Cast("REAL"),
            _ => Slot::Plain,
        };
        (copied_text(engine, kind, value), slot)
    };
    builder.bound(column, text.as_deref(), slot)
}

/// A copied value as text for a `kind` column of `engine`; `None` is NULL.
fn copied_text(engine: Engine, kind: Kind, value: &Value) -> Option<String> {
    let number = numeric(kind);
    let flag = |on: bool| match kind {
        Kind::Bool if engine == Engine::Postgres => on.to_string(),
        _ if kind == Kind::Bool || number => u8::from(on).to_string(),
        _ => on.to_string(),
    };
    Some(match value {
        Value::Null => return None,
        Value::Bool(on) => flag(*on),
        Value::Int(n) if kind == Kind::Bool => flag(*n != 0),
        Value::Bytes { data, .. } if kind == Kind::Bool || number => {
            let n = data.iter().fold(0u128, |n, &b| (n << 8) | u128::from(b));
            if kind == Kind::Bool {
                flag(n != 0)
            } else {
                n.to_string()
            }
        }
        Value::Bytes { data, .. } => format!("0x{}", hex(data)),
        Value::Text(text) | Value::TextPreview { text, .. } => {
            moment(text, kind).unwrap_or_else(|| text.clone())
        }
        other => other.text(),
    })
}

/// The text before a trailing `Z` or `±hh[:mm[:ss]]` past byte `from`, and that offset east.
pub(crate) fn split_zone(text: &str, from: usize) -> (&str, Option<i32>) {
    if let Some(body) = text.strip_suffix(['Z', 'z']) {
        return (body, Some(0));
    }
    let Some(at) = text.rfind(['+', '-']).filter(|&at| at > from) else {
        return (text, None);
    };
    let digits = text[at + 1..].replace(':', "");
    let even = matches!(digits.len(), 2 | 4 | 6) && digits.bytes().all(|b| b.is_ascii_digit());
    let part = |i: usize| {
        digits
            .get(i..i + 2)
            .map_or(0, |p| p.parse::<i32>().unwrap_or(0))
    };
    if !even {
        return (text, None);
    }
    let sign = if text[at..].starts_with('-') { -1 } else { 1 };
    let seconds = part(0) * 3600 + part(2) * 60 + part(4);
    (&text[..at], Some(sign * seconds))
}

/// A date or time fitted to a `kind` column: zone moved to UTC or added, cut to a date or a
/// time, rounded to its digits. `None` keeps the text as it is.
fn moment(text: &str, kind: Kind) -> Option<String> {
    let (digits, zoned) = match kind {
        Kind::Date => (None, false),
        Kind::Time { precision, zoned } | Kind::Timestamp { precision, zoned } => {
            (precision, zoned)
        }
        _ => return None,
    };
    let text = text.trim();
    let day = text.get(..10);
    let day = day.and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok());
    let (body, offset) = split_zone(text, if day.is_some() { 10 } else { 0 });
    let clock = match day {
        Some(_) => body[10..].trim_start_matches(['T', 't', ' ']),
        None => body,
    };
    let time = match clock {
        "" if day.is_some() => None,
        clock => Some(NaiveTime::parse_from_str(clock, "%H:%M:%S%.f").ok()?),
    };
    let fraction = clock.split_once('.').map_or(0, |(_, f)| f.len());
    let shift = offset.filter(|_| !zoned);
    let rezone = zoned && (offset.is_none() || text.ends_with(['Z', 'z']));
    let finer = digits.is_some_and(|d| fraction > d as usize);
    let changed = match kind {
        Kind::Date => time.is_some(),
        Kind::Time { .. } => day.is_some() || shift.is_some() || rezone || finer,
        _ => day.is_some() && (shift.is_some() || rezone || finer),
    };
    if !changed {
        return None;
    }
    let at = day.unwrap_or_default().and_time(time.unwrap_or_default());
    let at = at.checked_sub_signed(TimeDelta::seconds(shift.unwrap_or(0).into()))?;
    let zone = if zoned {
        FixedOffset::east_opt(offset.unwrap_or(0))?.to_string()
    } else {
        String::new()
    };
    let digits = digits.map_or(9, |d| d.min(9) as u16);
    Some(match kind {
        Kind::Date => at.date().to_string(),
        Kind::Time { .. } => {
            let (at, fraction) = rounded(at.time(), digits);
            format!("{}{fraction}{zone}", at.format("%H:%M:%S"))
        }
        _ => {
            let (at, fraction) = rounded(at, digits);
            format!("{}{fraction}{zone}", at.format("%Y-%m-%dT%H:%M:%S"))
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::edit::tests::types;
    use Engine::*;

    fn kinds(engine: Engine, types: &[&str]) -> Vec<Kind> {
        let kind = |t: &&str| super::super::types::kind(engine, t);
        types.iter().map(kind).collect()
    }

    fn texts(values: &[Option<&str>]) -> Vec<Option<String>> {
        values.iter().map(|v| v.map(str::to_owned)).collect()
    }

    const COPIED: [&str; 4] = ["id", "raw", "ok", "at"];

    #[test]
    fn copied_rows_write_each_value_for_its_target_column() {
        let columns = COPIED.map(str::to_owned);
        let row = vec![
            Value::Int(7),
            Value::bytes(&[0, 255]),
            Value::Bool(true),
            Value::Text("2026-01-02T03:04:05.1234567+02:00".into()),
        ];
        let rows = [row, vec![Value::Null; 4]];
        let pg_types = types(&[
            ("id", "integer"),
            ("raw", "bytea"),
            ("ok", "boolean"),
            ("at", "timestamp without time zone"),
        ]);
        let pg_kinds = kinds(
            Postgres,
            &[
                "integer",
                "bytea",
                "boolean",
                "timestamp(3) without time zone",
            ],
        );
        let pg = copied_rows(
            Postgres, "\"t\"", &columns, &pg_kinds, &rows, &pg_types, true,
        );
        let pg = pg.unwrap();
        assert_eq!(
            pg.sql,
            "INSERT INTO \"t\" (\"id\", \"raw\", \"ok\", \"at\") OVERRIDING SYSTEM VALUE VALUES \
             (CAST($1 AS integer), CAST($2 AS bytea), CAST($3 AS boolean), \
             CAST($4 AS timestamp without time zone)), \
             (CAST($5 AS integer), CAST($6 AS bytea), CAST($7 AS boolean), \
             CAST($8 AS timestamp without time zone))"
        );
        let first = [
            Some("7"),
            Some("\\x00ff"),
            Some("true"),
            Some("2026-01-02T01:04:05.123"),
        ];
        assert_eq!(pg.params[..4], texts(&first));
        assert!(pg.params[4..].iter().all(Option::is_none));

        let my_types = types(&[
            ("id", "int"),
            ("raw", "varbinary"),
            ("ok", "tinyint"),
            ("at", "datetime"),
        ]);
        let my_kinds = kinds(Mysql, &["int", "varbinary(9)", "tinyint(1)", "datetime(6)"]);
        let my = copied_rows(
            Mysql,
            "`t`",
            &columns,
            &my_kinds,
            &rows[..1],
            &my_types,
            false,
        );
        let my = my.unwrap();
        assert_eq!(
            my.sql,
            "INSERT INTO `t` (`id`, `raw`, `ok`, `at`) VALUES (?, UNHEX(?), ?, ?)"
        );
        let wanted = [
            Some("7"),
            Some("00ff"),
            Some("1"),
            Some("2026-01-02T01:04:05.123457"),
        ];
        assert_eq!(my.params, texts(&wanted));

        let ms_types = types(&[
            ("id", "int"),
            ("raw", "varbinary"),
            ("ok", "bit"),
            ("at", "datetimeoffset"),
        ]);
        let ms_kinds = kinds(Mssql, &["int", "varbinary(9)", "bit", "datetimeoffset(7)"]);
        let ms = copied_rows(
            Mssql,
            "[t]",
            &columns,
            &ms_kinds,
            &rows[..1],
            &ms_types,
            false,
        );
        let ms = ms.unwrap();
        assert_eq!(
            ms.sql,
            "INSERT INTO [t] ([id], [raw], [ok], [at]) \
             VALUES (@P1, CONVERT(varbinary(max), @P2, 2), @P3, @P4)"
        );
        let wanted = [
            Some("7"),
            Some("00ff"),
            Some("1"),
            Some("2026-01-02T03:04:05.1234567+02:00"),
        ];
        assert_eq!(ms.params, texts(&wanted));

        let lite_types = types(&[("id", "INTEGER"), ("raw", "TEXT"), ("ok", ""), ("at", "")]);
        let lite_kinds = kinds(Sqlite, &["INTEGER", "TEXT", "", ""]);
        let lite_row = vec![
            Value::Int(7),
            Value::bytes(&[0, 255]),
            Value::Int(1),
            Value::Float(1.5),
        ];
        let lite = copied_rows(
            Sqlite,
            "\"t\"",
            &columns,
            &lite_kinds,
            &[lite_row],
            &lite_types,
            false,
        );
        let lite = lite.unwrap();
        assert_eq!(
            lite.sql,
            "INSERT INTO \"t\" (\"id\", \"raw\", \"ok\", \"at\") \
             VALUES (?, unhex(?), CAST(? AS INTEGER), CAST(? AS REAL))"
        );
        let wanted = [Some("7"), Some("00ff"), Some("1"), Some("1.5")];
        assert_eq!(lite.params, texts(&wanted));
    }

    #[test]
    fn mysql_bits_arrive_as_numbers_and_sqlite_flags_as_flags() {
        let columns = ["b1", "b8", "c"].map(str::to_owned);
        let bits = types(&[("b1", "bit"), ("b8", "bit"), ("c", "bit")]);
        let rows = [
            vec![Value::bytes(&[1]), Value::bytes(&[5]), Value::Bool(true)],
            vec![Value::Null, Value::bytes(&[255]), Value::Int(0)],
        ];
        for engine in [Mysql, Mariadb] {
            let bit_kinds = kinds(engine, &["bit(1)", "bit(8)", "bit(1)"]);
            let built = copied_rows(engine, "`t`", &columns, &bit_kinds, &rows, &bits, false);
            let built = built.unwrap();
            let cast = "CAST(? AS UNSIGNED)";
            let tuple = format!("({cast}, {cast}, {cast})");
            let sql = format!("INSERT INTO `t` (`b1`, `b8`, `c`) VALUES {tuple}, {tuple}");
            assert_eq!(built.sql, sql);
            let wanted = [
                Some("1"),
                Some("5"),
                Some("1"),
                None,
                Some("255"),
                Some("0"),
            ];
            assert_eq!(built.params, texts(&wanted));
        }

        let columns = ["ok", "n"].map(str::to_owned);
        let lite = types(&[("ok", "BOOLEAN"), ("n", "INTEGER")]);
        let flag_kinds = kinds(Sqlite, &["BOOLEAN", "INTEGER"]);
        let row = vec![Value::bytes(&[1]), Value::bytes(&[1, 0])];
        let built = copied_rows(Sqlite, "\"t\"", &columns, &flag_kinds, &[row], &lite, false);
        let built = built.unwrap();
        assert_eq!(built.sql, "INSERT INTO \"t\" (\"ok\", \"n\") VALUES (?, ?)");
        assert_eq!(built.params, texts(&[Some("1"), Some("256")]));
    }

    fn text_of(engine: Engine, type_name: &str, value: Value) -> Option<String> {
        let kind = super::super::types::kind(engine, type_name);
        copied_text(engine, kind, &value)
    }

    fn moved(engine: Engine, type_name: &str, text: &str) -> String {
        text_of(engine, type_name, Value::Text(text.into())).unwrap()
    }

    #[test]
    fn copied_flags_numbers_and_bytes_take_the_target_columns_forms() {
        let some = |s: &str| Some(s.to_owned());
        assert_eq!(text_of(Postgres, "boolean", Value::Int(2)), some("true"));
        assert_eq!(text_of(Mysql, "tinyint(1)", Value::Bool(false)), some("0"));
        assert_eq!(text_of(Mssql, "bit", Value::bytes(&[1])), some("1"));
        assert_eq!(text_of(Sqlite, "BOOLEAN", Value::Bool(true)), some("1"));
        assert_eq!(text_of(Postgres, "integer", Value::Bool(true)), some("1"));
        assert_eq!(text_of(Postgres, "text", Value::Bool(true)), some("true"));
        assert_eq!(
            text_of(Postgres, "bigint", Value::bytes(&[1, 0])),
            some("256")
        );
        assert_eq!(
            text_of(Mssql, "nvarchar(9)", Value::bytes(&[1, 0])),
            some("0x0100")
        );
        assert_eq!(text_of(Mysql, "double", Value::Float(0.1)), some("0.1"));
        assert_eq!(text_of(Mssql, "int", Value::Null), None);
        let uuid = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
        assert_eq!(
            text_of(Mysql, "char(36)", Value::Text(uuid.into())),
            some(uuid)
        );
        assert_eq!(
            hex_text(Postgres, &Value::Text("é".into())),
            some("\\xc3a9")
        );
        assert_eq!(hex_text(Mssql, &Value::Int(5)), some("35"));
        assert_eq!(hex_text(Mysql, &Value::Null), None);
    }

    #[test]
    fn copied_moments_fit_the_target_columns_zone_part_and_digits() {
        let cases = [
            (
                Mysql,
                "datetime(6)",
                "2026-01-02T03:04:05.123456Z",
                "2026-01-02T03:04:05.123456",
            ),
            (
                Mssql,
                "datetime2(7)",
                "2026-01-02 03:04:05-05:30",
                "2026-01-02T08:34:05",
            ),
            (
                Postgres,
                "timestamp with time zone",
                "2026-01-02T03:04:05.5",
                "2026-01-02T03:04:05.5+00:00",
            ),
            (
                Mssql,
                "datetimeoffset(7)",
                "2026-01-02T03:04:05Z",
                "2026-01-02T03:04:05+00:00",
            ),
            (
                Mssql,
                "datetimeoffset(7)",
                "2026-01-02T03:04:05+02:00",
                "2026-01-02T03:04:05+02:00",
            ),
            (
                Mssql,
                "datetime",
                "2026-01-02T03:04:05.123456",
                "2026-01-02T03:04:05.123",
            ),
            (Mysql, "time(6)", "23:30:00+02:00", "21:30:00"),
            (Mysql, "time", "01:30:00+02", "23:30:00"),
            (Mysql, "date", "2026-01-02T23:30:00-02:00", "2026-01-03"),
            (Mssql, "time(7)", "2026-01-02T03:04:05", "03:04:05"),
            (
                Postgres,
                "timestamp",
                "2026-01-02 03:04:05",
                "2026-01-02 03:04:05",
            ),
            (Postgres, "date", "2026-01-02", "2026-01-02"),
            (Mysql, "datetime", "infinity", "infinity"),
            (Mysql, "time", "-838:59:59", "-838:59:59"),
            (
                Sqlite,
                "TIMESTAMPTZ",
                "2026-01-02 03:04:05+01:00",
                "2026-01-02 03:04:05+01:00",
            ),
            (
                Postgres,
                "text",
                "2026-01-02T03:04:05Z",
                "2026-01-02T03:04:05Z",
            ),
        ];
        for (engine, type_name, text, wanted) in cases {
            let case = format!("{engine:?} {type_name} {text}");
            assert_eq!(moved(engine, type_name, text), wanted, "{case}");
        }
    }
}
