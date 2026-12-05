use crate::monitor::APPLICATION_NAME;
use crate::net::dial;
use crate::session::{Canceller, Driver, Gate, Out, TxStatus};
use crate::value::rounded;
use crate::{
    scratch_dir, BoxedStream, Column, ConnectOptions, DbError, DbErrorKind, TlsMode, Transport,
    Value,
};
use chrono::{DateTime, FixedOffset, NaiveDate, NaiveDateTime, NaiveTime};
use futures_util::TryStreamExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use tiberius::numeric::Numeric;
use tiberius::{
    AuthMethod, Client, ColumnData, Config, EncryptionLevel, FromSql, QueryItem, QueryStream, ToSql,
};
use tokio_util::compat::{Compat, TokioAsyncWriteCompatExt};

pub(crate) struct Mssql {
    client: Client<Compat<BoxedStream>>,
}

struct CaFile(PathBuf);

impl CaFile {
    fn write(pem: &str) -> Result<Self, DbError> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let name = format!("voltius-db-ca-{}-{n}.pem", std::process::id());
        let path = scratch_dir().join(name);
        std::fs::write(&path, pem).map_err(DbError::tls)?;
        Ok(Self(path))
    }
}

impl Drop for CaFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub(crate) async fn connect(
    opts: &ConnectOptions,
    transport: Transport,
    gate: Gate,
) -> Result<(Mssql, Canceller), DbError> {
    let mut config = Config::new();
    config.host(&opts.host);
    config.port(opts.port);
    config.application_name(APPLICATION_NAME);
    let password = opts.password.as_deref().unwrap_or_default();
    config.authentication(AuthMethod::sql_server(&opts.username, password));
    if let Some(database) = &opts.database {
        config.database(database);
    }
    config.readonly(opts.read_only);
    let mut ca_file = None;
    match opts.tls.mode {
        TlsMode::Disable => config.encryption(EncryptionLevel::NotSupported),
        mode => {
            if opts.tls.client_identity()?.is_some() {
                let message = "client certificates are not supported for SQL Server";
                return Err(DbError::new(DbErrorKind::Unsupported, message));
            }
            config.encryption(EncryptionLevel::Required);
            if mode == TlsMode::NoVerify {
                config.trust_cert();
            } else if let Some(pem) = &opts.tls.ca_pem {
                let file = CaFile::write(pem)?;
                config.trust_cert_ca(file.0.display());
                ca_file = Some(file);
            }
        }
    }
    let stream = dial(&opts.host, opts.port, transport).await?;
    let client = Client::connect(config, stream.compat_write()).await?;
    drop(ca_file);
    Ok((Mssql { client }, Canceller::closing(gate)))
}

#[async_trait::async_trait]
impl Driver for Mssql {
    async fn run(&mut self, sql: &str, out: &mut Out<'_>) -> Result<(), DbError> {
        drain(self.client.simple_query(sql).await?, out).await
    }

    async fn in_transaction(&mut self) -> Result<TxStatus, DbError> {
        Ok(self.scalar("SELECT @@TRANCOUNT").await?.truthy().into())
    }

    async fn bound(
        &mut self,
        sql: &str,
        params: &[Option<String>],
        out: &mut Out<'_>,
    ) -> Result<(), DbError> {
        let params: Vec<&dyn ToSql> = params.iter().map(|p| p as &dyn ToSql).collect();
        drain(self.client.query(sql, &params).await?, out).await
    }

    async fn close(self) {
        let _ = self.client.close().await;
    }
}

async fn drain(mut stream: QueryStream<'_>, out: &mut Out<'_>) -> Result<(), DbError> {
    while let Some(item) = stream.try_next().await? {
        match item {
            QueryItem::Metadata(meta) => out.begin(meta.columns().iter().map(column).collect()),
            QueryItem::Row(row) => {
                out.push(|| row.cells().map(|(_, data)| decode(data)).collect());
            }
        }
    }
    Ok(())
}

fn column(c: &tiberius::Column) -> Column {
    Column {
        name: c.name().to_owned(),
        type_name: format!("{:?}", c.column_type()),
    }
}

fn converted<'a, T: FromSql<'a>>(data: &'a ColumnData<'static>, render: fn(T) -> String) -> Value {
    match T::from_sql(data) {
        Ok(Some(v)) => Value::Text(render(v)),
        Ok(None) => Value::Null,
        Err(e) => Value::Text(e.to_string()),
    }
}

fn text(value: Option<impl ToString>) -> Value {
    value.map_or(Value::Null, |v| Value::Text(v.to_string()))
}

fn int(value: Option<impl Into<i64>>) -> Value {
    value.map_or(Value::Null, |v| Value::int(v.into()))
}

fn float(value: Option<impl Into<f64>>) -> Value {
    value.map_or(Value::Null, |v| Value::Float(v.into()))
}

// SQL Server rejects text with more fractional digits than the type stores.
const DATETIME_DIGITS: u16 = 3;
const DATETIME2_DIGITS: u16 = 7;
const DATE_TIME: &str = "%Y-%m-%dT%H:%M:%S";

fn iso(at: NaiveDateTime, digits: u16) -> String {
    let (at, fraction) = rounded(at, digits);
    format!("{}{fraction}", at.format(DATE_TIME))
}

// tiberius prints a negative decimal's fraction with its own sign: -0.5 as "0.-5".
fn decimal(n: Numeric) -> String {
    let scale = usize::from(n.scale());
    let sign = if n.value() < 0 { "-" } else { "" };
    let digits = format!("{:0>width$}", n.value().unsigned_abs(), width = scale + 1);
    let (whole, fraction) = digits.split_at(digits.len() - scale);
    if scale == 0 {
        format!("{sign}{whole}")
    } else {
        format!("{sign}{whole}.{fraction}")
    }
}

fn decode(data: &ColumnData<'static>) -> Value {
    match data {
        ColumnData::U8(v) => int(*v),
        ColumnData::I16(v) => int(*v),
        ColumnData::I32(v) => int(*v),
        ColumnData::I64(v) => int(*v),
        ColumnData::F32(v) => float(*v),
        ColumnData::F64(v) => float(*v),
        ColumnData::Bit(v) => v.map_or(Value::Null, Value::Bool),
        ColumnData::String(v) => text(v.as_deref()),
        ColumnData::Guid(v) => text(v.as_ref()),
        ColumnData::Binary(v) => v.as_deref().map_or(Value::Null, Value::bytes),
        ColumnData::Numeric(v) => v.map_or(Value::Null, |n| Value::Text(decimal(n))),
        ColumnData::Xml(v) => text(v.as_deref()),
        ColumnData::DateTime(_) | ColumnData::SmallDateTime(_) => {
            converted::<NaiveDateTime>(data, |at| iso(at, DATETIME_DIGITS))
        }
        ColumnData::DateTime2(_) => {
            converted::<NaiveDateTime>(data, |at| iso(at, DATETIME2_DIGITS))
        }
        ColumnData::Date(_) => converted::<NaiveDate>(data, |d| d.to_string()),
        ColumnData::Time(_) => converted::<NaiveTime>(data, |at| {
            let (at, fraction) = rounded(at, DATETIME2_DIGITS);
            format!("{}{fraction}", at.format("%H:%M:%S"))
        }),
        ColumnData::DateTimeOffset(_) => converted::<DateTime<FixedOffset>>(data, |at| {
            let (at, fraction) = rounded(at, DATETIME2_DIGITS);
            format!("{}{fraction}{}", at.format(DATE_TIME), at.format("%:z"))
        }),
    }
}

impl From<tiberius::error::Error> for DbError {
    fn from(e: tiberius::error::Error) -> Self {
        use tiberius::error::Error;
        let kind = match &e {
            Error::Server(token) => match token.code() {
                18456 => DbErrorKind::Auth,
                102 | 156 | 170 => DbErrorKind::Syntax,
                3906 => DbErrorKind::ReadOnly,
                6106 => DbErrorKind::NotFound,
                _ => DbErrorKind::Other,
            },
            Error::Tls(_) => DbErrorKind::Tls,
            Error::Io { kind, .. } if *kind == std::io::ErrorKind::TimedOut => DbErrorKind::Timeout,
            Error::Io { .. } => DbErrorKind::Network,
            _ => DbErrorKind::Other,
        };
        DbError::from_chain(kind, &e)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::borrow::Cow;

    #[test]
    fn decodes_scalar_cells() {
        assert_eq!(decode(&ColumnData::I64(Some(7))), Value::Int(7));
        assert_eq!(decode(&ColumnData::Bit(None)), Value::Null);
        let text = ColumnData::String(Some(Cow::Borrowed("hé")));
        assert_eq!(decode(&text), Value::Text("hé".into()));
        let blob = decode(&ColumnData::Binary(Some(Cow::Borrowed(&[1u8, 2, 3][..]))));
        assert!(matches!(blob, Value::Bytes { len: 3, .. }));
    }

    #[test]
    fn decimals_keep_their_sign_and_scale() {
        let shown = |value, scale| {
            decode(&ColumnData::Numeric(Some(Numeric::new_with_scale(
                value, scale,
            ))))
        };
        let as_text = |t: &str| Value::Text(t.into());
        assert_eq!(shown(-1, 6), as_text("-0.000001"));
        assert_eq!(shown(-12_500, 3), as_text("-12.500"));
        let big = 12_345_678_901_234_123_456;
        assert_eq!(shown(big, 6), as_text("12345678901234.123456"));
        assert_eq!(shown(5, 2), as_text("0.05"));
        assert_eq!(shown(1234, 0), as_text("1234"));
        assert_eq!(decode(&ColumnData::Numeric(None)), Value::Null);
    }

    #[test]
    fn ca_file_is_removed_on_drop() {
        let file = CaFile::write("pem").unwrap();
        let path = file.0.clone();
        assert!(path.exists());
        drop(file);
        assert!(!path.exists());
    }
}
