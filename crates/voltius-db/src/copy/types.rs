use super::CopyNote;
use crate::diff::{family, normalise_type, type_parts};
use crate::Engine;

/// What a column holds, whatever an engine calls it: the hub every pair of engines maps through.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Int {
        bytes: u8,
        unsigned: bool,
    },
    /// `None` is unbounded.
    Decimal {
        precision: Option<u32>,
        scale: Option<u32>,
    },
    Float {
        double: bool,
    },
    Bool,
    /// `None` is unbounded.
    Text {
        length: Option<u32>,
    },
    Char {
        length: u32,
    },
    Date,
    /// Fraction digits; `None` when the engine doesn't say (SQLite).
    Time {
        precision: Option<u32>,
        zoned: bool,
    },
    Timestamp {
        precision: Option<u32>,
        zoned: bool,
    },
    Uuid,
    Json,
    Binary {
        length: Option<u32>,
        fixed: bool,
    },
    Other,
}

use Kind::*;

const fn int(bytes: u8, unsigned: bool) -> Kind {
    Int { bytes, unsigned }
}

fn decimal(precision: Option<u32>, scale: Option<u32>) -> Kind {
    let scale = scale.or(precision.map(|_| 0));
    Decimal { precision, scale }
}

fn time(precision: Option<u32>, zoned: bool) -> Kind {
    Time { precision, zoned }
}

fn timestamp(precision: Option<u32>, zoned: bool) -> Kind {
    Timestamp { precision, zoned }
}

fn text(length: Option<u32>) -> Kind {
    Text { length }
}

fn binary(length: Option<u32>, fixed: bool) -> Kind {
    Binary { length, fixed }
}

pub(crate) fn kind(engine: Engine, type_name: &str) -> Kind {
    let normal = normalise_type(engine, type_name);
    if normal.ends_with("[]") {
        return Other;
    }
    let (name, args) = type_parts(&normal);
    let numbers: Vec<u32> = args
        .iter()
        .flat_map(|a| a.split(','))
        .filter_map(|n| n.trim().parse().ok())
        .collect();
    let (first, second) = (numbers.first().copied(), numbers.get(1).copied());
    match engine {
        Engine::Postgres => postgres_kind(&name, first, second),
        Engine::Mysql | Engine::Mariadb => mysql_kind(type_name, &name, first, second),
        Engine::Mssql => mssql_kind(&name, first, second),
        Engine::Sqlite => sqlite_kind(&name, first, second),
    }
}

fn postgres_kind(name: &str, first: Option<u32>, second: Option<u32>) -> Kind {
    let fraction = first.or(Some(6));
    match name {
        "smallint" => int(2, false),
        "integer" => int(4, false),
        "bigint" => int(8, false),
        "numeric" => decimal(first, second),
        "money" => decimal(Some(19), Some(2)),
        "real" => Float { double: false },
        "double precision" => Float { double: true },
        "boolean" => Bool,
        "character varying" => text(first),
        "text" | "citext" => text(None),
        "character" => Char {
            length: first.unwrap_or(1),
        },
        "date" => Date,
        "time without time zone" => time(fraction, false),
        "time with time zone" => time(fraction, true),
        "timestamp without time zone" => timestamp(fraction, false),
        "timestamp with time zone" => timestamp(fraction, true),
        "uuid" => Uuid,
        "json" | "jsonb" => Json,
        "bytea" => binary(None, false),
        _ => Other,
    }
}

// The catalog keeps `tinyint(1)`, MySQL's BOOLEAN, though normalising drops integer widths.
fn mysql_kind(raw: &str, name: &str, first: Option<u32>, second: Option<u32>) -> Kind {
    let (raw_name, raw_args) = type_parts(raw);
    let boolean = raw_name == "tinyint" && raw_args.as_deref() == Some("1");
    if boolean || matches!(raw_name.as_str(), "bool" | "boolean") {
        return Bool;
    }
    let unsigned = name.split(' ').any(|w| w == "unsigned");
    let base = name.split(' ').next().unwrap_or_default();
    match base {
        "tinyint" => int(1, unsigned),
        "smallint" => int(2, unsigned),
        "mediumint" => int(3, unsigned),
        "int" => int(4, unsigned),
        "bigint" => int(8, unsigned),
        "year" => int(2, false),
        "bit" if first == Some(1) => Bool,
        "decimal" | "newdecimal" => decimal(first, second),
        "float" => Float {
            double: second.is_none() && first.is_some_and(|p| p > 24),
        },
        "double" => Float { double: true },
        "varchar" => text(first),
        "char" => Char {
            length: first.unwrap_or(1),
        },
        "tinytext" | "text" | "mediumtext" | "longtext" => text(None),
        "date" | "newdate" => Date,
        "time" | "time2" => time(Some(first.unwrap_or(0)), false),
        "datetime" | "timestamp" | "datetime2" | "timestamp2" => {
            timestamp(Some(first.unwrap_or(0)), false)
        }
        "json" => Json,
        "uuid" => Uuid,
        "binary" => binary(Some(first.unwrap_or(1)), true),
        "varbinary" => binary(first, false),
        "tinyblob" | "blob" | "mediumblob" | "longblob" => binary(None, false),
        _ => Other,
    }
}

fn mssql_kind(name: &str, first: Option<u32>, second: Option<u32>) -> Kind {
    match name {
        "tinyint" => int(1, true),
        "smallint" => int(2, false),
        "int" => int(4, false),
        "bigint" => int(8, false),
        "bit" => Bool,
        "decimal" | "decimaln" | "numericn" => decimal(first, second),
        "money" => decimal(Some(19), Some(4)),
        "smallmoney" => decimal(Some(10), Some(4)),
        "real" => Float { double: false },
        "float" => Float { double: true },
        "varchar" | "nvarchar" => text(first),
        "text" | "ntext" => text(None),
        "char" | "nchar" => Char {
            length: first.unwrap_or(1),
        },
        "date" | "daten" => Date,
        "time" | "timen" => time(first, false),
        "datetime2" => timestamp(first, false),
        "datetime" | "datetimen" => timestamp(Some(3), false),
        "smalldatetime" | "datetime4" => timestamp(Some(0), false),
        "datetimeoffset" | "datetimeoffsetn" => timestamp(first, true),
        "uniqueidentifier" => Uuid,
        "json" => Json,
        "binary" => binary(first, true),
        "varbinary" => binary(first, false),
        "image" => binary(None, false),
        "timestamp" => binary(Some(8), true),
        _ => Other,
    }
}

// SQLite takes any type name; the common ones first, then its own affinity rules.
fn sqlite_kind(name: &str, first: Option<u32>, second: Option<u32>) -> Kind {
    match name {
        "" | "interval" => Other,
        "boolean" | "bool" => Bool,
        "date" => Date,
        "time" | "time without time zone" => time(None, false),
        "timetz" | "time with time zone" => time(None, true),
        "datetime" | "timestamp" | "timestamp without time zone" => timestamp(None, false),
        "timestamptz" | "timestamp with time zone" => timestamp(None, true),
        "uuid" => Uuid,
        "json" | "jsonb" => Json,
        "decimal" | "numeric" => decimal(first, second),
        "real" | "float" | "double" | "double precision" => Float { double: true },
        "varchar" | "character varying" | "varying character" | "nvarchar" => text(first),
        "char" | "character" | "nchar" | "native character" => Char {
            length: first.unwrap_or(1),
        },
        "tinyint" => int(1, false),
        "smallint" | "int2" => int(2, false),
        "mediumint" => int(3, false),
        _ if name.contains("int") => int(8, false),
        _ if ["char", "clob", "text"].iter().any(|t| name.contains(t)) => text(None),
        _ if name.contains("blob") => binary(None, false),
        _ if ["real", "floa", "doub"].iter().any(|t| name.contains(t)) => Float { double: true },
        _ => Other,
    }
}

fn signed_bytes(bytes: u8, unsigned: bool) -> u8 {
    match (bytes, unsigned) {
        (1, false) => 1,
        (1, true) | (2, false) => 2,
        (2, true) | (3, _) | (4, false) => 4,
        (4, true) | (8, false) => 8,
        _ => 16,
    }
}

fn fraction(precision: Option<u32>, most: u32) -> u32 {
    precision.unwrap_or(most).min(most)
}

fn bounded(precision: Option<u32>, scale: Option<u32>, most: (u32, u32), loose: u32) -> (u32, u32) {
    let p = precision.unwrap_or(most.0).min(most.0);
    (p, scale.unwrap_or(loose).min(most.1).min(p))
}

/// `key`: how many columns the column's key has; they share the engine's key length.
fn keyed(length: Option<u32>, key: Option<u32>, limit: u32) -> Option<u32> {
    let Some(columns) = key else {
        return length;
    };
    let share = limit / columns.max(1);
    Some(length.map_or(share, |n| n.min(share)))
}

fn sized(base: &str, n: impl std::fmt::Display) -> String {
    format!("{base}({n})")
}

/// The type `kind` is created as on `engine`; a key column needs a bounded type there.
pub(crate) fn render(engine: Engine, kind: Kind, key: Option<u32>) -> String {
    match engine {
        Engine::Postgres => on_postgres(kind),
        Engine::Mysql | Engine::Mariadb => on_mysql(kind, key),
        Engine::Mssql => on_mssql(kind, key),
        Engine::Sqlite => on_sqlite(kind),
    }
}

fn on_postgres(kind: Kind) -> String {
    let fractional = |base: &str, precision| match fraction(precision, 6) {
        6 => base.to_owned(),
        p => sized(base, p),
    };
    match kind {
        Int { bytes, unsigned } => match signed_bytes(bytes, unsigned) {
            1 | 2 => "smallint".into(),
            4 => "integer".into(),
            8 => "bigint".into(),
            _ => "numeric(20,0)".into(),
        },
        Decimal {
            precision: None, ..
        } => "numeric".into(),
        Decimal { precision, scale } => {
            let (p, s) = bounded(precision, scale, (1000, 1000), 0);
            format!("numeric({p},{s})")
        }
        Float { double: false } => "real".into(),
        Float { double: true } => "double precision".into(),
        Bool => "boolean".into(),
        Text {
            length: Some(n @ ..=10_485_760),
        } => sized("varchar", n),
        Char {
            length: n @ ..=10_485_760,
        } => sized("char", n),
        Text { .. } | Char { .. } | Other => "text".into(),
        Date => "date".into(),
        Time { precision, zoned } => fractional(if zoned { "timetz" } else { "time" }, precision),
        Timestamp { precision, zoned } => {
            fractional(if zoned { "timestamptz" } else { "timestamp" }, precision)
        }
        Uuid => "uuid".into(),
        Json => "jsonb".into(),
        Binary { .. } => "bytea".into(),
    }
}

const MYSQL_KEY_CHARS: u32 = 768;
const MYSQL_KEY_BYTES: u32 = 3072;
const MYSQL_VARCHAR: u32 = 16_383;

fn on_mysql(kind: Kind, key: Option<u32>) -> String {
    let fractional = |base: &str, precision| match fraction(precision, 6) {
        0 => base.to_owned(),
        p => sized(base, p),
    };
    let text = |length| match keyed(length, key, MYSQL_KEY_CHARS) {
        Some(n) if n <= MYSQL_VARCHAR => sized("varchar", n),
        _ => "longtext".to_owned(),
    };
    match kind {
        Int { bytes, unsigned } => {
            let base = match bytes {
                1 => "tinyint",
                2 => "smallint",
                3 => "mediumint",
                4 => "int",
                _ => "bigint",
            };
            let sign = if unsigned { " unsigned" } else { "" };
            format!("{base}{sign}")
        }
        Decimal { precision, scale } => {
            let (p, s) = bounded(precision, scale, (65, 30), 30);
            format!("decimal({p},{s})")
        }
        Float { double: false } => "float".into(),
        Float { double: true } => "double".into(),
        Bool => "tinyint(1)".into(),
        Char { length: n @ ..=255 } => sized("char", n),
        Char { length } => text(Some(length)),
        Text { length } => text(length),
        Other => text(None),
        Date => "date".into(),
        Time { precision, .. } => fractional("time", precision),
        Timestamp { precision, .. } => fractional("datetime", precision),
        Uuid => "char(36)".into(),
        Json => "json".into(),
        Binary { length, fixed } => match keyed(length, key, MYSQL_KEY_BYTES) {
            Some(n) if fixed && n <= 255 => sized("binary", n),
            Some(n) if n <= MYSQL_VARCHAR => sized("varbinary", n),
            _ => "longblob".into(),
        },
    }
}

const MSSQL_KEY_CHARS: u32 = 450;
const MSSQL_KEY_BYTES: u32 = 900;

fn on_mssql(kind: Kind, key: Option<u32>) -> String {
    let text = |length, fixed: bool| match keyed(length, key, MSSQL_KEY_CHARS) {
        Some(n) if n <= 4000 => sized(if fixed { "nchar" } else { "nvarchar" }, n),
        _ => "nvarchar(max)".to_owned(),
    };
    match kind {
        Int {
            bytes: 1,
            unsigned: true,
        } => "tinyint".into(),
        Int { bytes, unsigned } => match signed_bytes(bytes, unsigned) {
            1 | 2 => "smallint".into(),
            4 => "int".into(),
            8 => "bigint".into(),
            _ => "decimal(20,0)".into(),
        },
        Decimal { precision, scale } => {
            let (p, s) = bounded(precision, scale, (38, 38), 10);
            format!("decimal({p},{s})")
        }
        Float { double: false } => "real".into(),
        Float { double: true } => "float".into(),
        Bool => "bit".into(),
        Char { length } => text(Some(length), true),
        Text { length } => text(length, false),
        Json | Other => text(None, false),
        Date => "date".into(),
        Time { precision, .. } => sized("time", fraction(precision, 7)),
        Timestamp { precision, zoned } => {
            let base = if zoned { "datetimeoffset" } else { "datetime2" };
            sized(base, fraction(precision, 7))
        }
        Uuid => "uniqueidentifier".into(),
        Binary { length, fixed } => match keyed(length, key, MSSQL_KEY_BYTES) {
            Some(n) if n <= 8000 => sized(if fixed { "binary" } else { "varbinary" }, n),
            _ => "varbinary(max)".into(),
        },
    }
}

fn on_sqlite(kind: Kind) -> String {
    match kind {
        Int { bytes, unsigned } if signed_bytes(bytes, unsigned) <= 8 => "INTEGER".into(),
        Int { .. } => "NUMERIC(20,0)".into(),
        Decimal {
            precision: None, ..
        } => "NUMERIC".into(),
        Decimal { precision, scale } => {
            let (p, s) = bounded(precision, scale, (u32::MAX, u32::MAX), 0);
            format!("NUMERIC({p},{s})")
        }
        Float { .. } => "REAL".into(),
        Bool => "BOOLEAN".into(),
        Text { length: Some(n) } => sized("VARCHAR", n),
        Char { length } => sized("CHAR", length),
        Text { length: None } | Other => "TEXT".into(),
        Date => "DATE".into(),
        Time { zoned: false, .. } => "TIME".into(),
        Time { zoned: true, .. } => "TIMETZ".into(),
        Timestamp { zoned: false, .. } => "DATETIME".into(),
        Timestamp { zoned: true, .. } => "TIMESTAMPTZ".into(),
        Uuid => "UUID".into(),
        Json => "JSON".into(),
        Binary { .. } => "BLOB".into(),
    }
}

// Bounds: `None` is unbounded for decimals and lengths, but unknown for fraction digits.
fn shorter(to: Option<u32>, from: Option<u32>) -> bool {
    match (to, from) {
        (Some(to), Some(from)) => to < from,
        (Some(_), None) => true,
        (None, _) => false,
    }
}

fn fewer_digits(to: Option<u32>, from: Option<u32>) -> bool {
    matches!((to, from), (Some(to), Some(from)) if to < from)
}

fn length(kind: Kind) -> Option<Option<u32>> {
    match kind {
        Text { length } | Binary { length, .. } => Some(length),
        Char { length } => Some(Some(length)),
        _ => None,
    }
}

fn clock(kind: Kind) -> Option<(Option<u32>, bool)> {
    match kind {
        Time { precision, zoned } | Timestamp { precision, zoned } => Some((precision, zoned)),
        _ => None,
    }
}

// SQLite keeps NUMERIC values as 64-bit integers or doubles: 15 significant digits.
const SQLITE_DIGITS: u32 = 15;

fn fewer_numbers(from_engine: Engine, to_engine: Engine, from: Kind, to: Kind) -> bool {
    let digits = match (from, to) {
        (
            Decimal {
                precision: p,
                scale: s,
            },
            Decimal {
                precision: q,
                scale: t,
            },
        ) => shorter(q, p) || shorter(t, s),
        (Decimal { scale, .. }, Int { .. }) => scale != Some(0),
        (Float { .. }, Int { .. } | Decimal { .. }) => true,
        (Float { double }, Float { double: single }) => double && !single,
        _ => false,
    };
    let sqlite = to_engine == Engine::Sqlite && from_engine != Engine::Sqlite;
    let stored =
        matches!(to, Decimal { precision, .. } if precision.is_none_or(|p| p > SQLITE_DIGITS));
    digits || (sqlite && stored)
}

fn loss(from_engine: Engine, to_engine: Engine, from: Kind, to: Kind) -> Vec<CopyNote> {
    let mut notes = Vec::new();
    if from == Other && matches!(to, Text { .. } | Char { .. }) {
        notes.push(CopyNote::StoredAsText);
    }
    match (from, to) {
        (Timestamp { .. }, Date) => notes.push(CopyNote::LosesTime),
        (Timestamp { .. }, Time { .. }) => notes.push(CopyNote::LosesDate),
        _ => {}
    }
    let clocks = (clock(from), clock(to));
    if let (Some((a, zoned)), Some((b, kept))) = clocks {
        if zoned && !kept {
            notes.push(CopyNote::LosesTimeZone);
        }
        if fewer_digits(b, a) {
            notes.push(CopyNote::LosesPrecision);
        }
    }
    if !notes.contains(&CopyNote::LosesPrecision) && fewer_numbers(from_engine, to_engine, from, to)
    {
        notes.push(CopyNote::LosesPrecision);
    }
    if let (Some(from), Some(Some(length))) = (length(from), length(to)) {
        if shorter(Some(length), from) {
            notes.push(if matches!(to, Binary { .. }) {
                CopyNote::LimitsBytes { length }
            } else {
                CopyNote::LimitsLength { length }
            });
        }
    }
    notes
}

/// What a `source_type` value of `from` loses in a `target_type` column of `to`.
pub(crate) fn noted(
    from: Engine,
    to: Engine,
    source_type: &str,
    target_type: &str,
) -> Vec<CopyNote> {
    loss(from, to, kind(from, source_type), kind(to, target_type))
}

// MariaDB's own types, which MySQL lacks though the family keeps its types.
fn mariadb_only(from: Engine, to: Engine, type_name: &str) -> bool {
    let name = type_parts(type_name).0;
    from == Engine::Mariadb
        && to == Engine::Mysql
        && matches!(name.as_str(), "uuid" | "inet4" | "inet6")
}

/// `key`: the number of columns in the key this column is part of.
pub(crate) fn mapped(
    from: Engine,
    to: Engine,
    type_name: &str,
    key: Option<u32>,
) -> (String, Vec<CopyNote>) {
    if family(from) == family(to) && !mariadb_only(from, to, type_name) {
        return (type_name.to_owned(), Vec::new());
    }
    let target = render(to, kind(from, type_name), key);
    let notes = noted(from, to, type_name, &target);
    (target, notes)
}

const MYSQL_ROW_BYTES: u64 = 65_535;

// TEXT and BLOB columns keep only a pointer in the row; utf8mb4 takes 4 bytes a character.
fn mysql_row_bytes(kind: Kind) -> u64 {
    match kind {
        Text { length: Some(l) } => 4 * u64::from(l) + 2,
        Char { length } => 4 * u64::from(length),
        Binary {
            length: Some(l),
            fixed,
        } => u64::from(l) + if fixed { 0 } else { 2 },
        Int { bytes, .. } => u64::from(bytes),
        Bool => 1,
        Decimal { precision, .. } => u64::from(precision.unwrap_or(65)) / 2 + 1,
        _ => 12,
    }
}

fn out_of_row(kind: Kind) -> Option<&'static str> {
    match kind {
        Text { length: Some(_) } | Char { .. } => Some("longtext"),
        Binary {
            length: Some(_), ..
        } => Some("longblob"),
        _ => None,
    }
}

/// Moves the widest non-key columns out of a MySQL row until it fits; returns which.
pub(crate) fn fit_mysql_row(types: &mut [String], keys: &[bool]) -> Vec<usize> {
    let on = |t: &str| kind(Engine::Mysql, t);
    let mut total: u64 = types.iter().map(|t| mysql_row_bytes(on(t))).sum();
    let mut moved = Vec::new();
    while total > MYSQL_ROW_BYTES {
        let movable = types.iter().enumerate();
        let movable = movable.filter(|(i, t)| !keys[*i] && out_of_row(on(t)).is_some());
        let widest = movable.max_by_key(|(_, t)| mysql_row_bytes(on(t)));
        let Some(i) = widest.map(|(i, _)| i) else {
            break;
        };
        let was = on(&types[i]);
        total -= mysql_row_bytes(was);
        types[i] = out_of_row(was).unwrap_or("longtext").to_owned();
        total += mysql_row_bytes(on(&types[i]));
        moved.push(i);
    }
    moved
}

#[cfg(test)]
mod tests {
    use super::*;
    use CopyNote::*;
    use Engine::*;

    const NONE: &[CopyNote] = &[];
    const TZ: &[CopyNote] = &[LosesTimeZone];
    const DIGITS: &[CopyNote] = &[LosesPrecision];
    const TZ_DIGITS: &[CopyNote] = &[LosesTimeZone, LosesPrecision];
    const AS_TEXT: &[CopyNote] = &[StoredAsText];
    const TIME: &[CopyNote] = &[LosesTime];
    const DATE: &[CopyNote] = &[LosesDate];

    type Case = (&'static str, &'static str, &'static [CopyNote]);

    fn check(from: Engine, to: Engine, cases: &[Case]) {
        for (source, target, notes) in cases {
            let got = mapped(from, to, source, None);
            let wanted = ((*target).to_owned(), notes.to_vec());
            assert_eq!(got, wanted, "{from:?} {source} -> {to:?}");
        }
    }

    #[test]
    fn postgres_and_mysql_map_both_ways() {
        check(
            Postgres,
            Mysql,
            &[
                ("integer", "int", NONE),
                ("int2", "smallint", NONE),
                ("bigint", "bigint", NONE),
                ("numeric(10,2)", "decimal(10,2)", NONE),
                ("numeric", "decimal(65,30)", DIGITS),
                ("numeric(70,5)", "decimal(65,5)", DIGITS),
                ("real", "float", NONE),
                ("double precision", "double", NONE),
                ("boolean", "tinyint(1)", NONE),
                ("character varying(255)", "varchar(255)", NONE),
                ("text", "longtext", NONE),
                ("character(3)", "char(3)", NONE),
                ("date", "date", NONE),
                ("time without time zone", "time(6)", NONE),
                ("timestamp without time zone", "datetime(6)", NONE),
                ("timestamp(3) with time zone", "datetime(3)", TZ),
                ("time with time zone", "time(6)", TZ),
                ("uuid", "char(36)", NONE),
                ("jsonb", "json", NONE),
                ("bytea", "longblob", NONE),
                ("money", "decimal(19,2)", NONE),
            ],
        );
        check(
            Mysql,
            Postgres,
            &[
                ("int", "integer", NONE),
                ("int unsigned", "bigint", NONE),
                ("tinyint", "smallint", NONE),
                ("tinyint unsigned", "smallint", NONE),
                ("smallint unsigned", "integer", NONE),
                ("mediumint", "integer", NONE),
                ("bigint unsigned", "numeric(20,0)", NONE),
                ("year", "smallint", NONE),
                ("decimal(10,2)", "numeric(10,2)", NONE),
                ("float", "real", NONE),
                ("double", "double precision", NONE),
                ("tinyint(1)", "boolean", NONE),
                ("bit(1)", "boolean", NONE),
                ("varchar(255)", "varchar(255)", NONE),
                ("text", "text", NONE),
                ("char(2)", "char(2)", NONE),
                ("date", "date", NONE),
                ("time", "time(0)", NONE),
                ("datetime", "timestamp(0)", NONE),
                ("datetime(6)", "timestamp", NONE),
                ("timestamp(3)", "timestamp(3)", NONE),
                ("json", "jsonb", NONE),
                ("binary(16)", "bytea", NONE),
                ("blob", "bytea", NONE),
            ],
        );
    }

    #[test]
    fn postgres_and_sql_server_map_both_ways() {
        check(
            Postgres,
            Mssql,
            &[
                ("integer", "int", NONE),
                ("smallint", "smallint", NONE),
                ("bigint", "bigint", NONE),
                ("numeric(10,2)", "decimal(10,2)", NONE),
                ("numeric", "decimal(38,10)", DIGITS),
                ("real", "real", NONE),
                ("double precision", "float", NONE),
                ("boolean", "bit", NONE),
                ("character varying(255)", "nvarchar(255)", NONE),
                ("character varying(5000)", "nvarchar(max)", NONE),
                ("text", "nvarchar(max)", NONE),
                ("character(3)", "nchar(3)", NONE),
                ("date", "date", NONE),
                ("time without time zone", "time(6)", NONE),
                ("timestamp without time zone", "datetime2(6)", NONE),
                ("timestamp with time zone", "datetimeoffset(6)", NONE),
                ("time with time zone", "time(6)", TZ),
                ("uuid", "uniqueidentifier", NONE),
                ("json", "nvarchar(max)", NONE),
                ("bytea", "varbinary(max)", NONE),
            ],
        );
        check(
            Mssql,
            Postgres,
            &[
                ("int", "integer", NONE),
                ("tinyint", "smallint", NONE),
                ("bit", "boolean", NONE),
                ("decimal(18,4)", "numeric(18,4)", NONE),
                ("money", "numeric(19,4)", NONE),
                ("float", "double precision", NONE),
                ("real", "real", NONE),
                ("nvarchar(50)", "varchar(50)", NONE),
                ("nvarchar(max)", "text", NONE),
                ("varchar(max)", "text", NONE),
                ("nchar(10)", "char(10)", NONE),
                ("ntext", "text", NONE),
                ("date", "date", NONE),
                ("datetime", "timestamp(3)", NONE),
                ("datetime2(3)", "timestamp(3)", NONE),
                ("datetime2(7)", "timestamp", DIGITS),
                ("datetimeoffset(7)", "timestamptz", DIGITS),
                ("datetimeoffset(3)", "timestamptz(3)", NONE),
                ("smalldatetime", "timestamp(0)", NONE),
                ("time(7)", "time", DIGITS),
                ("uniqueidentifier", "uuid", NONE),
                ("varbinary(max)", "bytea", NONE),
                ("binary(16)", "bytea", NONE),
                ("timestamp", "bytea", NONE),
                ("image", "bytea", NONE),
            ],
        );
    }

    #[test]
    fn mysql_and_sql_server_map_both_ways() {
        check(
            Mysql,
            Mssql,
            &[
                ("tinyint", "smallint", NONE),
                ("tinyint unsigned", "tinyint", NONE),
                ("int unsigned", "bigint", NONE),
                ("bigint unsigned", "decimal(20,0)", NONE),
                ("mediumint", "int", NONE),
                ("decimal(65,30)", "decimal(38,30)", DIGITS),
                ("double", "float", NONE),
                ("float", "real", NONE),
                ("tinyint(1)", "bit", NONE),
                ("varchar(100)", "nvarchar(100)", NONE),
                ("longtext", "nvarchar(max)", NONE),
                ("char(10)", "nchar(10)", NONE),
                ("date", "date", NONE),
                ("datetime(6)", "datetime2(6)", NONE),
                ("datetime", "datetime2(0)", NONE),
                ("timestamp", "datetime2(0)", NONE),
                ("time(3)", "time(3)", NONE),
                ("json", "nvarchar(max)", NONE),
                ("varbinary(255)", "varbinary(255)", NONE),
                ("binary(16)", "binary(16)", NONE),
                ("longblob", "varbinary(max)", NONE),
            ],
        );
        check(Mariadb, Mssql, &[("uuid", "uniqueidentifier", NONE)]);
        check(
            Mssql,
            Mariadb,
            &[
                ("tinyint", "tinyint unsigned", NONE),
                ("smallint", "smallint", NONE),
                ("int", "int", NONE),
                ("bigint", "bigint", NONE),
                ("bit", "tinyint(1)", NONE),
                ("decimal(38,10)", "decimal(38,10)", NONE),
                ("money", "decimal(19,4)", NONE),
                ("float", "double", NONE),
                ("real", "float", NONE),
                ("nvarchar(4000)", "varchar(4000)", NONE),
                ("nvarchar(max)", "longtext", NONE),
                ("nchar(5)", "char(5)", NONE),
                ("date", "date", NONE),
                ("datetime", "datetime(3)", NONE),
                ("datetime2(7)", "datetime(6)", DIGITS),
                ("datetimeoffset(7)", "datetime(6)", TZ_DIGITS),
                ("time(7)", "time(6)", DIGITS),
                ("uniqueidentifier", "char(36)", NONE),
                ("varbinary(max)", "longblob", NONE),
                ("varbinary(100)", "varbinary(100)", NONE),
                ("binary(16)", "binary(16)", NONE),
            ],
        );
    }

    #[test]
    fn sqlite_maps_both_ways() {
        let common = [
            ("INTEGER", "bigint", "bigint", "bigint"),
            ("TEXT", "text", "longtext", "nvarchar(max)"),
            ("REAL", "double precision", "double", "float"),
            ("BLOB", "bytea", "longblob", "varbinary(max)"),
            ("BOOLEAN", "boolean", "tinyint(1)", "bit"),
            ("VARCHAR(40)", "varchar(40)", "varchar(40)", "nvarchar(40)"),
            (
                "DECIMAL(10,2)",
                "numeric(10,2)",
                "decimal(10,2)",
                "decimal(10,2)",
            ),
            ("DATE", "date", "date", "date"),
            ("DATETIME", "timestamp", "datetime(6)", "datetime2(7)"),
            (
                "TIMESTAMPTZ",
                "timestamptz",
                "datetime(6)",
                "datetimeoffset(7)",
            ),
            ("UUID", "uuid", "char(36)", "uniqueidentifier"),
            ("JSON", "jsonb", "json", "nvarchar(max)"),
            ("UNSIGNED BIG INT", "bigint", "bigint", "bigint"),
        ];
        for (source, pg, my, ms) in common {
            let zone = if source == "TIMESTAMPTZ" { TZ } else { NONE };
            check(Sqlite, Postgres, &[(source, pg, NONE)]);
            check(Sqlite, Mysql, &[(source, my, zone)]);
            check(Sqlite, Mssql, &[(source, ms, NONE)]);
        }
        check(
            Sqlite,
            Postgres,
            &[("NUMERIC", "numeric", NONE), ("", "text", AS_TEXT)],
        );
        check(Sqlite, Mysql, &[("NUMERIC", "decimal(65,30)", DIGITS)]);
        check(Sqlite, Mssql, &[("NUMERIC", "decimal(38,10)", DIGITS)]);
        check(
            Postgres,
            Sqlite,
            &[
                ("integer", "INTEGER", NONE),
                ("bigint", "INTEGER", NONE),
                ("numeric(10,2)", "NUMERIC(10,2)", NONE),
                ("numeric(20,4)", "NUMERIC(20,4)", DIGITS),
                ("numeric", "NUMERIC", DIGITS),
                ("double precision", "REAL", NONE),
                ("boolean", "BOOLEAN", NONE),
                ("character varying(20)", "VARCHAR(20)", NONE),
                ("text", "TEXT", NONE),
                ("character(2)", "CHAR(2)", NONE),
                ("date", "DATE", NONE),
                ("timestamp without time zone", "DATETIME", NONE),
                ("timestamp with time zone", "TIMESTAMPTZ", NONE),
                ("time without time zone", "TIME", NONE),
                ("time with time zone", "TIMETZ", NONE),
                ("uuid", "UUID", NONE),
                ("jsonb", "JSON", NONE),
                ("bytea", "BLOB", NONE),
            ],
        );
        check(
            Mysql,
            Sqlite,
            &[
                ("bigint unsigned", "NUMERIC(20,0)", DIGITS),
                ("int", "INTEGER", NONE),
                ("tinyint(1)", "BOOLEAN", NONE),
                ("datetime(6)", "DATETIME", NONE),
                ("longtext", "TEXT", NONE),
            ],
        );
        check(
            Mssql,
            Sqlite,
            &[
                ("uniqueidentifier", "UUID", NONE),
                ("datetimeoffset(7)", "TIMESTAMPTZ", NONE),
                ("nvarchar(30)", "VARCHAR(30)", NONE),
                ("varbinary(max)", "BLOB", NONE),
            ],
        );
    }

    #[test]
    fn anything_else_is_stored_as_the_widest_text_with_a_note() {
        let unmapped = [
            (Postgres, "interval"),
            (Postgres, "integer[]"),
            (Postgres, "inet"),
            (Mysql, "enum('a','b')"),
            (Mysql, "set('x')"),
            (Mysql, "geometry"),
            (Mssql, "xml"),
            (Mssql, "sql_variant"),
            (Mssql, "[dbo].[Phone]"),
        ];
        let widest = [
            (Postgres, "text"),
            (Mysql, "longtext"),
            (Mariadb, "longtext"),
            (Mssql, "nvarchar(max)"),
            (Sqlite, "TEXT"),
        ];
        for (from, ty) in unmapped {
            for (to, text) in widest.iter().filter(|(to, _)| family(*to) != family(from)) {
                check(from, *to, &[(ty, *text, AS_TEXT)]);
            }
        }
    }

    #[test]
    fn one_engine_family_keeps_its_types() {
        check(Postgres, Postgres, &[("interval", "interval", NONE)]);
        check(Mysql, Mariadb, &[("enum('a','b')", "enum('a','b')", NONE)]);
        check(Mariadb, Mysql, &[("tinyint(1)", "tinyint(1)", NONE)]);
        check(Mssql, Mssql, &[("[dbo].[Phone]", "[dbo].[Phone]", NONE)]);
        check(Sqlite, Sqlite, &[("", "", NONE)]);
    }

    #[test]
    fn key_columns_get_a_bounded_type_where_the_engine_needs_one() {
        let limited = |length| vec![LimitsLength { length }];
        let bytes = |length| vec![LimitsBytes { length }];
        let cases = [
            (Postgres, Mysql, "text", 1, "varchar(768)", limited(768)),
            (Postgres, Mysql, "text", 2, "varchar(384)", limited(384)),
            (Postgres, Mysql, "bytea", 1, "varbinary(3072)", bytes(3072)),
            (
                Postgres,
                Mysql,
                "interval",
                1,
                "varchar(768)",
                AS_TEXT.to_vec(),
            ),
            (Sqlite, Mssql, "TEXT", 1, "nvarchar(450)", limited(450)),
            (Sqlite, Mssql, "TEXT", 3, "nvarchar(150)", limited(150)),
            (
                Postgres,
                Mssql,
                "character varying(100)",
                1,
                "nvarchar(100)",
                Vec::new(),
            ),
            (
                Postgres,
                Mssql,
                "character(500)",
                1,
                "nchar(450)",
                limited(450),
            ),
            (
                Mysql,
                Mssql,
                "varbinary(2000)",
                1,
                "varbinary(900)",
                bytes(900),
            ),
            (Mysql, Postgres, "longtext", 2, "text", Vec::new()),
            (Mssql, Sqlite, "nvarchar(max)", 1, "TEXT", Vec::new()),
        ];
        for (from, to, source, columns, target, notes) in cases {
            assert_eq!(
                mapped(from, to, source, Some(columns)),
                (target.to_owned(), notes),
                "{from:?} {source} -> {to:?}"
            );
        }
    }

    #[test]
    fn mariadb_types_mysql_lacks_are_mapped_and_unknown_sqlite_types_are_text() {
        check(
            Mariadb,
            Mysql,
            &[("uuid", "char(36)", NONE), ("inet6", "longtext", AS_TEXT)],
        );
        check(Mysql, Mariadb, &[("json", "json", NONE)]);
        check(
            Sqlite,
            Postgres,
            &[
                ("STRING", "text", AS_TEXT),
                ("BIT", "text", AS_TEXT),
                ("DATETIME2", "text", AS_TEXT),
                ("MONEY", "text", AS_TEXT),
                ("INTERVAL", "text", AS_TEXT),
                ("timestamp without time zone", "timestamp", NONE),
                ("time without time zone", "time", NONE),
                ("NUMERIC(8,3)", "numeric(8,3)", NONE),
            ],
        );
    }

    #[test]
    fn an_existing_column_notes_what_it_loses() {
        let cases = [
            (
                Postgres,
                "timestamp with time zone",
                Mysql,
                "datetime(6)",
                TZ,
            ),
            (
                Postgres,
                "timestamp with time zone",
                Postgres,
                "timestamp without time zone",
                TZ,
            ),
            (
                Mssql,
                "datetimeoffset(7)",
                Mariadb,
                "datetime(6)",
                TZ_DIGITS,
            ),
            (
                Postgres,
                "timestamp without time zone",
                Postgres,
                "date",
                TIME,
            ),
            (Mysql, "datetime(6)", Mssql, "time(7)", DATE),
            (Postgres, "numeric(10,2)", Postgres, "integer", DIGITS),
            (Postgres, "numeric(10,0)", Mysql, "bigint", NONE),
            (Mysql, "double", Postgres, "numeric(20,4)", DIGITS),
            (Mssql, "float", Mssql, "int", DIGITS),
            (Postgres, "numeric(10,4)", Postgres, "numeric(12,2)", DIGITS),
            (Postgres, "double precision", Postgres, "real", DIGITS),
            (Sqlite, "NUMERIC", Sqlite, "NUMERIC", NONE),
            (Postgres, "interval", Postgres, "text", AS_TEXT),
            (Mysql, "int", Postgres, "bigint", NONE),
        ];
        for (from, source, to, target, notes) in cases {
            assert_eq!(
                noted(from, to, source, target),
                notes,
                "{source} -> {target}"
            );
        }
        let shorter = noted(Mssql, Postgres, "nvarchar(50)", "character varying(20)");
        assert_eq!(shorter, [LimitsLength { length: 20 }]);
        let same = noted(Postgres, Postgres, "text", "character varying(5)");
        assert_eq!(same, [LimitsLength { length: 5 }]);
    }

    #[test]
    fn a_mysql_row_moves_its_widest_columns_out_until_it_fits() {
        let mut types: Vec<String> = [
            "int",
            "varchar(10000)",
            "varchar(8000)",
            "varchar(200)",
            "varchar(9000)",
        ]
        .map(String::from)
        .to_vec();
        let keys = [true, false, false, false, false];
        assert_eq!(fit_mysql_row(&mut types, &keys), [1, 4]);
        assert_eq!(
            types,
            [
                "int",
                "longtext",
                "varchar(8000)",
                "varchar(200)",
                "longtext"
            ]
        );
        let mut narrow = vec!["varchar(100)".to_owned(), "binary(16)".to_owned()];
        assert!(fit_mysql_row(&mut narrow, &[false, false]).is_empty());
    }
}
