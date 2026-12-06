use crate::monitor::APPLICATION_NAME;
use crate::net::dial;
use crate::session::{Canceller, Driver, Gate, Out, TxStatus};
use crate::sql::split_statements;
use crate::value::iso_datetime;
use crate::{
    tls, BoxedStream, Column, ConnectOptions, DbError, DbErrorKind, Engine, TlsMode, Transport,
    Value,
};
use chrono::{FixedOffset, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta};
use futures_util::future::BoxFuture;
use futures_util::TryStreamExt;
use postgres_protocol::types;
use std::error::Error;
use std::fmt::Write;
use tokio_postgres::config::SslMode;
use tokio_postgres::error::SqlState;
use tokio_postgres::tls::MakeTlsConnect;
use tokio_postgres::types::{FromSql, Kind, Type};
use tokio_postgres::{CancelToken, Client, Row, Statement};
use tokio_postgres_rustls::MakeRustlsConnect;

type BoxError = Box<dyn Error + Sync + Send>;
type TlsConnect = <MakeRustlsConnect as MakeTlsConnect<BoxedStream>>::TlsConnect;

pub(crate) struct Postgres {
    client: Client,
}

fn tls_for(make: &mut MakeRustlsConnect, host: &str) -> TlsConnect {
    let Ok(tls) = MakeTlsConnect::<BoxedStream>::make_tls_connect(make, host);
    tls
}

pub(crate) async fn connect(
    opts: &ConnectOptions,
    transport: Transport,
    gate: Gate,
) -> Result<(Postgres, Canceller), DbError> {
    let mut make = MakeRustlsConnect::new(tls::client_config(&opts.tls)?);
    let mut config = tokio_postgres::Config::new();
    config.user(&opts.username);
    config.application_name(APPLICATION_NAME);
    config.ssl_mode(match opts.tls.mode {
        TlsMode::Disable => SslMode::Disable,
        TlsMode::Verify | TlsMode::NoVerify => SslMode::Require,
    });
    if let Some(password) = &opts.password {
        config.password(password);
    }
    if let Some(database) = &opts.database {
        config.dbname(database);
    }
    let direct = matches!(transport, Transport::Tcp);
    let stream = dial(&opts.host, opts.port, transport).await?;
    let tls = tls_for(&mut make, &opts.host);
    // Boxed as Send: rustc cannot prove connect_raw's future Send through a caller's generator.
    let connecting: BoxFuture<'_, Result<_, tokio_postgres::Error>> =
        Box::pin(config.connect_raw(stream, tls));
    let (client, connection) = connecting.await?;
    gate.spawn_until(connection);
    if opts.read_only {
        let read_only = "SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY";
        client.batch_execute(read_only).await?;
    }
    let token = client.cancel_token();
    let (host, port) = (opts.host.clone(), opts.port);
    let canceller = Canceller::out_of_band(gate, direct, opts.connect_timeout, move || {
        send_cancel(token.clone(), make.clone(), host.clone(), port)
    });
    Ok((Postgres { client }, canceller))
}

// Concrete TcpStream: with BoxedStream rustc cannot prove the cancel_query_raw future is Send.
fn send_cancel(
    token: CancelToken,
    mut make: MakeRustlsConnect,
    host: String,
    port: u16,
) -> BoxFuture<'static, Result<(), DbError>> {
    Box::pin(async move {
        let stream = tokio::net::TcpStream::connect((host.as_str(), port)).await?;
        let Ok(tls) = MakeTlsConnect::<tokio::net::TcpStream>::make_tls_connect(&mut make, &host);
        let sent = token.cancel_query_raw(stream, tls).await;
        sent.map_err(DbError::from)
    })
}

impl Postgres {
    async fn stream(
        &self,
        statement: &Statement,
        params: &[Option<String>],
        out: &mut Out<'_>,
    ) -> Result<(), DbError> {
        let columns = statement.columns();
        if !columns.is_empty() {
            out.begin(columns.iter().map(column).collect());
        }
        let rows = self.client.query_raw(statement, params).await?;
        let mut rows = std::pin::pin!(rows);
        while let Some(row) = rows.try_next().await? {
            if !out.push(|| decode_row(&row)) {
                break;
            }
        }
        if let Some(n) = rows.rows_affected().filter(|_| columns.is_empty()) {
            out.affected(n);
        }
        Ok(())
    }
}

#[async_trait::async_trait]
impl Driver for Postgres {
    async fn run(&mut self, sql: &str, out: &mut Out<'_>) -> Result<(), DbError> {
        for range in split_statements(Engine::Postgres, sql) {
            let statement = self.client.prepare(&sql[range]).await?;
            self.stream(&statement, &[], out).await?;
        }
        Ok(())
    }

    // tokio-postgres hides ReadyForQuery's status; a transaction-local setting
    // outlives its statement only inside a transaction block.
    async fn in_transaction(&mut self) -> Result<TxStatus, DbError> {
        let mark = "SELECT set_config('voltius.in_transaction', 'on', true)";
        match self.client.batch_execute(mark).await {
            Err(e) if e.code() == Some(&SqlState::IN_FAILED_SQL_TRANSACTION) => {
                return Ok(TxStatus::Failed)
            }
            marked => marked?,
        }
        let read = "SELECT current_setting('voltius.in_transaction', true) = 'on'";
        let row = self.client.query_one(read, &[]).await?;
        Ok((row.get::<_, Option<bool>>(0) == Some(true)).into())
    }

    async fn bound(
        &mut self,
        sql: &str,
        params: &[Option<String>],
        out: &mut Out<'_>,
    ) -> Result<(), DbError> {
        let types = vec![Type::TEXT; params.len()];
        let statement = self.client.prepare_typed(sql, &types).await?;
        self.stream(&statement, params, out).await
    }

    async fn close(self) {}
}

fn column(c: &tokio_postgres::Column) -> Column {
    Column {
        name: c.name().to_owned(),
        type_name: c.type_().name().to_owned(),
    }
}

struct Raw<'a>(Option<&'a [u8]>);

impl<'a> FromSql<'a> for Raw<'a> {
    fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        Ok(Raw(Some(raw)))
    }

    fn from_sql_null(_: &Type) -> Result<Self, BoxError> {
        Ok(Raw(None))
    }

    fn accepts(_: &Type) -> bool {
        true
    }
}

fn decode_row(row: &Row) -> Vec<Value> {
    let tys = row.columns().iter().map(|c| c.type_());
    tys.enumerate().map(|(i, ty)| cell(row, i, ty)).collect()
}

fn cell(row: &Row, i: usize, ty: &Type) -> Value {
    match row.try_get::<_, Raw>(i) {
        Ok(Raw(raw)) => decode(ty, raw),
        Err(e) => Value::Text(e.to_string()),
    }
}

fn decode(ty: &Type, raw: Option<&[u8]>) -> Value {
    match raw {
        None => Value::Null,
        Some(raw) => decode_raw(ty, raw).unwrap_or_else(|_| Value::bytes(raw)),
    }
}

// Unknown binary formats are often valid UTF-8; PostgreSQL text never holds NUL.
fn text(raw: &[u8]) -> Result<Value, BoxError> {
    if raw.contains(&0) {
        return Err("binary value".into());
    }
    Ok(Value::Text(types::text_from_sql(raw)?.to_owned()))
}

fn decode_raw(ty: &Type, raw: &[u8]) -> Result<Value, BoxError> {
    match ty.kind() {
        Kind::Enum(_) => return text(raw),
        Kind::Domain(inner) => return decode_raw(inner, raw),
        Kind::Array(element) => return array(element, raw),
        _ => {}
    }
    Ok(match ty.name() {
        "bool" => Value::Bool(types::bool_from_sql(raw)?),
        "int2" => Value::int(types::int2_from_sql(raw)?.into()),
        "int4" => Value::int(types::int4_from_sql(raw)?.into()),
        "int8" => Value::int(types::int8_from_sql(raw)?),
        "oid" => Value::int(types::oid_from_sql(raw)?.into()),
        "float4" => Value::Float(types::float4_from_sql(raw)?.into()),
        "float8" => Value::Float(types::float8_from_sql(raw)?),
        "numeric" => Value::Text(numeric(raw)?),
        "money" => Value::Text(money(types::int8_from_sql(raw)?)),
        "bytea" => Value::bytes(raw),
        "char" => Value::Text(char::from(types::char_from_sql(raw)? as u8).to_string()),
        "uuid" => Value::Text(uuid_text(raw)?),
        "jsonb" => text(raw.get(1..).unwrap_or_default())?,
        "date" => Value::Text(date(types::date_from_sql(raw)?)),
        "time" => Value::Text(time(types::time_from_sql(raw)?)?),
        "timetz" => Value::Text(time_tz(raw)?),
        "timestamp" => Value::Text(timestamp(types::timestamp_from_sql(raw)?, "")),
        "timestamptz" => Value::Text(timestamp(types::timestamp_from_sql(raw)?, "Z")),
        "interval" => Value::Text(interval(raw)?),
        "inet" | "cidr" => {
            let inet = types::inet_from_sql(raw)?;
            Value::Text(format!("{}/{}", inet.addr(), inet.netmask()))
        }
        _ => text(raw)?,
    })
}

// The binary form is in cents of lc_monetary; assumes its usual two decimals.
fn money(cents: i64) -> String {
    let cents = i128::from(cents);
    let sign = if cents < 0 { "-" } else { "" };
    format!("{sign}{}.{:02}", cents.abs() / 100, cents.abs() % 100)
}

fn uuid_text(raw: &[u8]) -> Result<String, BoxError> {
    let bytes = types::uuid_from_sql(raw)?;
    Ok(uuid::Uuid::from_bytes(bytes).to_string())
}

fn take<'a>(buf: &mut &'a [u8], n: usize) -> Result<&'a [u8], BoxError> {
    let whole = std::mem::take(buf);
    let (head, tail) = whole.split_at_checked(n).ok_or("truncated value")?;
    *buf = tail;
    Ok(head)
}

fn be<const N: usize>(buf: &mut &[u8]) -> Result<[u8; N], BoxError> {
    Ok(take(buf, N)?.try_into()?)
}

fn epoch() -> NaiveDateTime {
    let day = NaiveDate::from_ymd_opt(2000, 1, 1).unwrap_or_default();
    day.and_time(NaiveTime::MIN)
}

fn timestamp(micros: i64, zone: &str) -> String {
    let at = epoch().checked_add_signed(TimeDelta::microseconds(micros));
    match (micros, at) {
        (i64::MAX, _) => "infinity".to_owned(),
        (i64::MIN, _) => "-infinity".to_owned(),
        (_, Some(at)) => format!("{}{zone}", iso_datetime(at)),
        (_, None) => micros.to_string(),
    }
}

fn date(days: i32) -> String {
    let delta = TimeDelta::days(days.into());
    let day = epoch().date().checked_add_signed(delta);
    match (days, day) {
        (i32::MAX, _) => "infinity".to_owned(),
        (i32::MIN, _) => "-infinity".to_owned(),
        (_, Some(day)) => day.to_string(),
        (_, None) => days.to_string(),
    }
}

fn time(micros: i64) -> Result<String, BoxError> {
    let secs = u32::try_from(micros / 1_000_000)?;
    let nanos = u32::try_from(micros % 1_000_000 * 1_000)?;
    let at = NaiveTime::from_num_seconds_from_midnight_opt(secs, nanos);
    Ok(at.ok_or("bad time")?.to_string())
}

fn time_tz(mut raw: &[u8]) -> Result<String, BoxError> {
    let micros = i64::from_be_bytes(be(&mut raw)?);
    let west = i32::from_be_bytes(be(&mut raw)?);
    let zone = FixedOffset::west_opt(west).ok_or("bad offset")?;
    Ok(format!("{}{zone}", time(micros)?))
}

fn interval(mut raw: &[u8]) -> Result<String, BoxError> {
    let micros = i64::from_be_bytes(be(&mut raw)?);
    let days = i32::from_be_bytes(be(&mut raw)?);
    let months = i32::from_be_bytes(be(&mut raw)?);
    let sign = if micros < 0 { "-" } else { "" };
    let abs = micros.unsigned_abs();
    let (secs, frac) = (abs / 1_000_000, abs % 1_000_000);
    Ok(format!("P{months}M{days}DT{sign}{secs}.{frac:06}S"))
}

fn numeric(mut raw: &[u8]) -> Result<String, BoxError> {
    let ndigits = i16::from_be_bytes(be(&mut raw)?);
    let weight = i32::from(i16::from_be_bytes(be(&mut raw)?));
    let sign = u16::from_be_bytes(be(&mut raw)?);
    let scale = usize::try_from(i16::from_be_bytes(be(&mut raw)?))?;
    let mut digits = Vec::new();
    for _ in 0..ndigits {
        digits.push(i16::from_be_bytes(be(&mut raw)?));
    }
    match sign {
        0xC000 => return Ok("NaN".to_owned()),
        0xD000 => return Ok("Infinity".to_owned()),
        0xF000 => return Ok("-Infinity".to_owned()),
        _ => {}
    }
    let digit = |i: i32| {
        let at = usize::try_from(i).ok()?;
        digits.get(at).copied()
    };
    let mut out = String::new();
    if sign == 0x4000 {
        out.push('-');
    }
    if weight < 0 {
        out.push('0');
    }
    for i in 0..=weight {
        let d = digit(i).unwrap_or(0);
        if i == 0 {
            write!(out, "{d}")?;
        } else {
            write!(out, "{d:04}")?;
        }
    }
    if scale > 0 {
        let mut frac = String::new();
        let mut i = weight + 1;
        while frac.len() < scale {
            write!(frac, "{:04}", digit(i).unwrap_or(0))?;
            i += 1;
        }
        frac.truncate(scale);
        write!(out, ".{frac}")?;
    }
    Ok(out)
}

fn array(element: &Type, mut raw: &[u8]) -> Result<Value, BoxError> {
    let ndim = i32::from_be_bytes(be(&mut raw)?);
    take(&mut raw, 8)?;
    let mut dims = Vec::new();
    for _ in 0..ndim {
        dims.push(usize::try_from(i32::from_be_bytes(be(&mut raw)?))?);
        take(&mut raw, 4)?;
    }
    let count: usize = if dims.is_empty() {
        0
    } else {
        dims.iter().product()
    };
    let mut items = Vec::new();
    for _ in 0..count {
        let len = i32::from_be_bytes(be(&mut raw)?);
        let cell = match usize::try_from(len) {
            Ok(len) => Some(take(&mut raw, len)?),
            Err(_) => None,
        };
        items.push(decode(element, cell).json());
    }
    Ok(Value::Text(nest(items, &dims).to_string()))
}

fn nest(items: Vec<serde_json::Value>, dims: &[usize]) -> serde_json::Value {
    match dims {
        [_, inner @ ..] if !inner.is_empty() => {
            let n = inner.iter().product::<usize>().max(1);
            items.chunks(n).map(|c| nest(c.to_vec(), inner)).collect()
        }
        _ => items.into(),
    }
}

impl From<tokio_postgres::Error> for DbError {
    fn from(e: tokio_postgres::Error) -> Self {
        if let Some(db) = e.as_db_error() {
            let kind = match db.code().code() {
                "28P01" | "28000" => DbErrorKind::Auth,
                "42601" => DbErrorKind::Syntax,
                "25006" => DbErrorKind::ReadOnly,
                "57014" => DbErrorKind::Cancelled,
                _ => DbErrorKind::Other,
            };
            return DbError::new(kind, db.to_string());
        }
        if e.is_closed() {
            return DbError::from_chain(DbErrorKind::Network, &e);
        }
        DbError::transport(&e)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn numeric_bytes(weight: i16, sign: u16, scale: i16, digits: &[i16]) -> Vec<u8> {
        let len = i16::try_from(digits.len()).unwrap();
        let mut out = Vec::new();
        for part in [len, weight, sign as i16, scale].iter().chain(digits) {
            out.extend_from_slice(&part.to_be_bytes());
        }
        out
    }

    #[test]
    fn numeric_renders_exact_decimal_text() {
        let cases = [
            (numeric_bytes(1, 0, 2, &[12, 3456, 7800]), "123456.78"),
            (numeric_bytes(-1, 0x4000, 4, &[5]), "-0.0005"),
            (numeric_bytes(-2, 0, 8, &[5]), "0.00000005"),
            (numeric_bytes(0, 0, 0, &[42]), "42"),
            (numeric_bytes(0, 0xC000, 0, &[]), "NaN"),
        ];
        for (raw, expected) in cases {
            assert_eq!(numeric(&raw).unwrap(), expected);
        }
    }

    #[test]
    fn money_renders_as_a_decimal_not_bytes() {
        let decoded = |cents: i64| decode(&Type::MONEY, Some(&cents.to_be_bytes()));
        assert_eq!(decoded(1234), Value::Text("12.34".into()));
        assert_eq!(decoded(-5), Value::Text("-0.05".into()));
        assert_eq!(
            decoded(i64::MIN),
            Value::Text("-92233720368547758.08".into())
        );
    }

    #[test]
    fn temporal_values_render_iso() {
        assert_eq!(timestamp(0, "Z"), "2000-01-01T00:00:00Z");
        assert_eq!(timestamp(1_500_000, ""), "2000-01-01T00:00:01.500");
        assert_eq!(timestamp(i64::MAX, ""), "infinity");
        assert_eq!(date(-1), "1999-12-31");
        assert_eq!(time(3_723_000_000).unwrap(), "01:02:03");
    }

    #[test]
    fn arrays_nest_by_dimension() {
        let mut raw = Vec::new();
        for part in [2i32, 0, 23, 2, 1, 2, 1] {
            raw.extend_from_slice(&part.to_be_bytes());
        }
        for n in [1i32, 2, 3] {
            raw.extend_from_slice(&4i32.to_be_bytes());
            raw.extend_from_slice(&n.to_be_bytes());
        }
        raw.extend_from_slice(&(-1i32).to_be_bytes());
        let value = array(&Type::INT4, &raw).unwrap();
        assert_eq!(value, Value::Text("[[1,2],[3,null]]".into()));
    }

    #[test]
    fn unknown_binary_falls_back_to_bytes() {
        let value = decode(&Type::POINT, Some(&[0xff, 0xfe][..]));
        assert!(matches!(value, Value::Bytes { len: 2, .. }));
        assert_eq!(decode(&Type::TEXT, None), Value::Null);
    }
}
