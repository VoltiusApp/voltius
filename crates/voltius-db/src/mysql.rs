use crate::error::transport_kind;
use crate::monitor::APPLICATION_NAME;
use crate::net::loopback_bridge;
use crate::session::{Canceller, Driver, Gate, Out, TxStatus};
use crate::sql::split_statements;
use crate::{
    tls, Column, ConnectOptions, DbError, DbErrorKind, Engine, TlsMode, TlsOptions, Transport,
    Value,
};
use mysql_async::consts::{ColumnType, StatusFlags};
use mysql_async::prelude::{Protocol, Queryable};
use mysql_async::{
    ClientIdentity, Conn, IoError, Opts, OptsBuilder, Params, QueryResult, Row, SslOpts,
};
use std::str::FromStr;

const BINARY_CHARSET: u16 = 63;
const ER_UNSUPPORTED_PS: u16 = 1295;

pub(crate) struct Mysql {
    conn: Conn,
    engine: Engine,
    read_only: bool,
}

fn identity_from((cert, key): (&str, &str)) -> ClientIdentity {
    ClientIdentity::new(
        cert.as_bytes().to_vec().into(),
        key.as_bytes().to_vec().into(),
    )
}

fn ssl_opts(tls: &TlsOptions, host: &str) -> Result<Option<SslOpts>, DbError> {
    if tls.mode == TlsMode::Disable {
        return Ok(None);
    }
    let identity = tls.client_identity()?.map(identity_from);
    let mut opts = SslOpts::default();
    if let Some(ca) = &tls.ca_pem {
        opts = opts.with_root_certs(vec![ca.as_bytes().to_vec().into()]);
    }
    let opts = opts
        .with_client_identity(identity)
        .with_danger_accept_invalid_certs(tls.mode == TlsMode::NoVerify)
        .with_danger_tls_hostname_override(Some(host.to_owned()));
    Ok(Some(opts))
}

pub(crate) async fn connect(
    opts: &ConnectOptions,
    transport: Transport,
    gate: Gate,
) -> Result<(Mysql, Canceller), DbError> {
    tls::install_default_provider();
    let direct = matches!(transport, Transport::Tcp);
    let (host, port) = match transport {
        Transport::Tcp => (opts.host.clone(), opts.port),
        Transport::Stream(stream) => {
            let local = loopback_bridge(stream, &gate, opts.connect_timeout).await?;
            (local.ip().to_string(), local.port())
        }
    };
    let my_opts: Opts = OptsBuilder::default()
        .ip_or_hostname(host)
        .tcp_port(port)
        .user(Some(&opts.username))
        .pass(opts.password.clone())
        .db_name(opts.database.clone())
        .prefer_socket(false)
        // An edit that rewrites a value unchanged still matched its row.
        .client_found_rows(true)
        // Lost over TLS: mysql_async's SSLRequest omits CLIENT_CONNECT_ATTRS.
        .connect_attribute("program_name", APPLICATION_NAME)
        .ssl_opts(ssl_opts(&opts.tls, &opts.host)?)
        .into();
    let mut conn = Conn::new(my_opts.clone()).await?;
    if opts.read_only {
        conn.query_drop("SET SESSION TRANSACTION READ ONLY").await?;
    }
    let id = conn.id();
    let canceller = Canceller::out_of_band(gate, direct, opts.connect_timeout, move || {
        kill_query(my_opts.clone(), id)
    });
    let mysql = Mysql {
        conn,
        engine: opts.engine,
        read_only: opts.read_only,
    };
    Ok((mysql, canceller))
}

async fn kill_query(opts: Opts, id: u32) -> Result<(), mysql_async::Error> {
    let mut conn = Conn::new(opts).await?;
    conn.query_drop(format!("KILL QUERY {id}")).await?;
    conn.disconnect().await
}

impl Mysql {
    // The server parses a prepare as exactly one statement, executable comments included.
    async fn prove_single(&mut self, sql: &str) -> Result<(), DbError> {
        match self.conn.prep(sql).await {
            Ok(statement) => Ok(self.conn.close(statement).await?),
            Err(mysql_async::Error::Server(e)) if e.code == ER_UNSUPPORTED_PS => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    async fn query(&mut self, sql: &str, out: &mut Out<'_>) -> Result<(), DbError> {
        drain(self.conn.query_iter(sql).await?, out).await
    }
}

async fn drain<P: Protocol>(
    mut result: QueryResult<'_, '_, P>,
    out: &mut Out<'_>,
) -> Result<(), DbError> {
    while let Some(columns) = result.columns() {
        if columns.is_empty() {
            out.affected(result.affected_rows());
        } else {
            out.begin(columns.iter().map(column).collect());
        }
        while let Some(row) = result.next().await? {
            if !out.push(|| decode_row(row)) {
                return result.drop_result().await.map_err(DbError::from);
            }
        }
    }
    Ok(())
}

#[async_trait::async_trait]
impl Driver for Mysql {
    async fn run(&mut self, sql: &str, out: &mut Out<'_>) -> Result<(), DbError> {
        if self.read_only {
            return self.run_read_only(sql, out).await;
        }
        self.query(sql, out).await
    }

    // One server-verified statement per round trip.
    async fn run_read_only(&mut self, sql: &str, out: &mut Out<'_>) -> Result<(), DbError> {
        for range in split_statements(self.engine, sql) {
            self.prove_single(&sql[range.clone()]).await?;
            self.query(&sql[range], out).await?;
        }
        Ok(())
    }

    async fn bound(
        &mut self,
        sql: &str,
        params: &[Option<String>],
        out: &mut Out<'_>,
    ) -> Result<(), DbError> {
        let values = params.iter().map(|p| match p {
            Some(text) => mysql_async::Value::Bytes(text.clone().into_bytes()),
            None => mysql_async::Value::NULL,
        });
        let params = Params::Positional(values.collect());
        drain(self.conn.exec_iter(sql, params).await?, out).await
    }

    async fn batch(&mut self, sql: &str) -> Result<(), DbError> {
        Ok(self.conn.query_drop(sql).await?)
    }

    async fn in_transaction(&mut self) -> Result<TxStatus, DbError> {
        self.conn.query_drop("DO 0").await?;
        let status = self.conn.last_ok_packet().map(|ok| ok.status_flags());
        Ok(status
            .is_some_and(|s| s.contains(StatusFlags::SERVER_STATUS_IN_TRANS))
            .into())
    }

    async fn close(self) {
        let _ = self.conn.disconnect().await;
    }
}

fn column(c: &mysql_async::Column) -> Column {
    Column {
        name: c.name_str().into_owned(),
        type_name: type_name(c),
    }
}

// The wire type is the same for TEXT and BLOB, CHAR and BINARY: only the charset tells them apart.
fn type_name(c: &mysql_async::Column) -> String {
    use ColumnType::*;
    let binary = c.character_set() == BINARY_CHARSET;
    match c.column_type() {
        MYSQL_TYPE_TINY_BLOB | MYSQL_TYPE_BLOB | MYSQL_TYPE_MEDIUM_BLOB | MYSQL_TYPE_LONG_BLOB
            if !binary =>
        {
            "text".into()
        }
        MYSQL_TYPE_STRING if binary => "binary".into(),
        MYSQL_TYPE_VAR_STRING | MYSQL_TYPE_VARCHAR if binary => "varbinary".into(),
        other => format!("{other:?}")
            .trim_start_matches("MYSQL_TYPE_")
            .to_ascii_lowercase(),
    }
}

fn decode_row(row: Row) -> Vec<Value> {
    let columns = row.columns();
    let cells = row.unwrap().into_iter().zip(columns.iter());
    cells.map(|(value, c)| decode(c, value)).collect()
}

fn decode(column: &mysql_async::Column, value: mysql_async::Value) -> Value {
    use mysql_async::Value as My;
    match value {
        My::NULL => Value::Null,
        My::Int(i) => Value::int(i),
        My::UInt(u) => parsed(u.to_string().as_bytes(), Value::int),
        My::Float(f) => Value::Float(f.into()),
        My::Double(f) => Value::Float(f),
        My::Date(y, mo, d, h, mi, s, us) => {
            let text = format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{us:06}");
            Value::Text(text)
        }
        My::Time(negative, days, h, mi, s, us) => {
            let sign = if negative { "-" } else { "" };
            let hours = u64::from(days) * 24 + u64::from(h);
            Value::Text(format!("{sign}{hours:02}:{mi:02}:{s:02}.{us:06}"))
        }
        My::Bytes(bytes) => decode_text(column, bytes),
    }
}

fn utf8(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

fn parsed<T: FromStr>(bytes: &[u8], wrap: impl FnOnce(T) -> Value) -> Value {
    let text = utf8(bytes);
    text.parse().map_or_else(|_| Value::Text(text), wrap)
}

fn decode_text(column: &mysql_async::Column, bytes: Vec<u8>) -> Value {
    use ColumnType::*;
    match column.column_type() {
        MYSQL_TYPE_TINY | MYSQL_TYPE_SHORT | MYSQL_TYPE_INT24 | MYSQL_TYPE_LONG
        | MYSQL_TYPE_LONGLONG | MYSQL_TYPE_YEAR => parsed(&bytes, Value::int),
        MYSQL_TYPE_FLOAT | MYSQL_TYPE_DOUBLE => parsed(&bytes, Value::Float),
        MYSQL_TYPE_DATETIME
        | MYSQL_TYPE_DATETIME2
        | MYSQL_TYPE_TIMESTAMP
        | MYSQL_TYPE_TIMESTAMP2 => iso(&bytes),
        MYSQL_TYPE_BIT | MYSQL_TYPE_GEOMETRY => Value::bytes(&bytes),
        MYSQL_TYPE_JSON
        | MYSQL_TYPE_DECIMAL
        | MYSQL_TYPE_NEWDECIMAL
        | MYSQL_TYPE_DATE
        | MYSQL_TYPE_NEWDATE
        | MYSQL_TYPE_TIME
        | MYSQL_TYPE_TIME2 => Value::Text(utf8(&bytes)),
        _ if column.character_set() == BINARY_CHARSET => Value::bytes(&bytes),
        _ => Value::Text(utf8(&bytes)),
    }
}

fn iso(bytes: &[u8]) -> Value {
    Value::Text(utf8(bytes).replacen(' ', "T", 1))
}

impl From<mysql_async::Error> for DbError {
    fn from(e: mysql_async::Error) -> Self {
        let kind = match &e {
            mysql_async::Error::Server(server) => match server.code {
                1044 | 1045 => DbErrorKind::Auth,
                1064 => DbErrorKind::Syntax,
                1094 => DbErrorKind::NotFound,
                1290 | 1792 => DbErrorKind::ReadOnly,
                1317 => DbErrorKind::Cancelled,
                3024 => DbErrorKind::Timeout,
                _ => DbErrorKind::Other,
            },
            mysql_async::Error::Io(IoError::Tls(_)) => DbErrorKind::Tls,
            mysql_async::Error::Io(IoError::Io(io)) => transport_kind(io),
            _ => DbErrorKind::Other,
        };
        DbError::from_chain(kind, &e)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn named(column_type: ColumnType, charset: u16) -> String {
        type_name(&mysql_async::Column::new(column_type).with_character_set(charset))
    }

    #[test]
    fn charset_splits_text_from_binary() {
        use ColumnType::*;
        const UTF8MB4: u16 = 45;
        assert_eq!(named(MYSQL_TYPE_BLOB, UTF8MB4), "text");
        assert_eq!(named(MYSQL_TYPE_LONG_BLOB, UTF8MB4), "text");
        assert_eq!(named(MYSQL_TYPE_BLOB, BINARY_CHARSET), "blob");
        assert_eq!(named(MYSQL_TYPE_VAR_STRING, UTF8MB4), "var_string");
        assert_eq!(named(MYSQL_TYPE_VAR_STRING, BINARY_CHARSET), "varbinary");
        assert_eq!(named(MYSQL_TYPE_STRING, BINARY_CHARSET), "binary");
        assert_eq!(named(MYSQL_TYPE_LONG, BINARY_CHARSET), "long");
    }
}
