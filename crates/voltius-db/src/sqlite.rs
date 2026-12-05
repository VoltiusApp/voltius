use crate::session::{Canceller, Driver, Gate, Out, TxStatus};
use crate::{Column, ConnectOptions, DbError, DbErrorKind, ResultSink, Value};
use futures_util::FutureExt;
use rusqlite::fallible_iterator::FallibleIterator;
use rusqlite::types::ValueRef;
use rusqlite::{Batch, Connection, ErrorCode, OpenFlags, Statement};
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tokio::sync::mpsc;
use tokio::task::JoinError;

pub(crate) struct Sqlite {
    conn: Arc<Mutex<Connection>>,
}

fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, DbError> + Send + 'static,
) -> impl Future<Output = Result<T, DbError>> {
    tokio::task::spawn_blocking(work).map(flatten)
}

fn flatten<T>(joined: Result<Result<T, DbError>, JoinError>) -> Result<T, DbError> {
    joined.map_err(DbError::other)?
}

pub(crate) async fn connect(
    opts: &ConnectOptions,
    gate: Gate,
) -> Result<(Sqlite, Canceller), DbError> {
    let Some(path) = opts.sqlite_path.clone() else {
        return Err(DbError::new(DbErrorKind::Other, "no SQLite file selected"));
    };
    let flags = if opts.read_only {
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI
    } else {
        OpenFlags::default()
    };
    let open = blocking(move || Ok(Connection::open_with_flags(path, flags)?));
    let conn = open.await?;
    let interrupt = conn.get_interrupt_handle();
    let canceller = Canceller::requesting(gate, move || {
        interrupt.interrupt();
        std::future::ready(())
    });
    let conn = Arc::new(Mutex::new(conn));
    Ok((Sqlite { conn }, canceller))
}

enum Event {
    Begin(Vec<Column>),
    Rows(Vec<Vec<Value>>),
}

struct Relay(mpsc::Sender<Event>);

impl ResultSink for Relay {
    fn begin_result(&mut self, columns: Vec<Column>) {
        let _ = self.0.blocking_send(Event::Begin(columns));
    }

    fn rows(&mut self, rows: Vec<Vec<Value>>) {
        let _ = self.0.blocking_send(Event::Rows(rows));
    }
}

impl Sqlite {
    async fn relay(
        &self,
        out: &mut Out<'_>,
        work: impl FnOnce(&Connection, &mut Out<'_>) -> Result<(), DbError> + Send + 'static,
    ) -> Result<(), DbError> {
        let (tx, mut rx) = mpsc::channel(4);
        let (conn, opts) = (Arc::clone(&self.conn), out.options());
        let job = blocking(move || {
            let conn = conn.lock().map_err(DbError::other)?;
            let mut relay = Relay(tx);
            let mut inner = Out::new(&mut relay, opts);
            work(&conn, &mut inner)?;
            Ok(inner.finish(Instant::now()))
        });
        while let Some(event) = rx.recv().await {
            match event {
                Event::Begin(columns) => out.sink().begin_result(columns),
                Event::Rows(rows) => out.sink().rows(rows),
            }
        }
        out.absorb(job.await?);
        Ok(())
    }
}

#[async_trait::async_trait]
impl Driver for Sqlite {
    async fn run(&mut self, sql: &str, out: &mut Out<'_>) -> Result<(), DbError> {
        let sql = sql.to_owned();
        self.relay(out, move |conn, out| run_batch(conn, &sql, out))
            .await
    }

    async fn bound(
        &mut self,
        sql: &str,
        params: &[Option<String>],
        out: &mut Out<'_>,
    ) -> Result<(), DbError> {
        let (sql, params) = (sql.to_owned(), params.to_vec());
        self.relay(out, move |conn, out| {
            let mut statement = conn.prepare(&sql)?;
            for (i, param) in params.iter().enumerate() {
                statement.raw_bind_parameter(i + 1, param)?;
            }
            step(&mut statement, out)
        })
        .await
    }

    async fn in_transaction(&mut self) -> Result<TxStatus, DbError> {
        let conn = self.conn.lock().map_err(DbError::other)?;
        Ok((!conn.is_autocommit()).into())
    }

    async fn close(self) {}
}

#[cfg(test)]
pub(crate) fn test_options(path: Option<std::path::PathBuf>, read_only: bool) -> ConnectOptions {
    ConnectOptions {
        engine: crate::Engine::Sqlite,
        host: String::new(),
        port: 0,
        database: None,
        username: String::new(),
        password: None,
        tls: Default::default(),
        read_only,
        sqlite_path: path,
        connect_timeout: std::time::Duration::from_secs(1),
    }
}

fn run_batch(conn: &Connection, sql: &str, out: &mut Out<'_>) -> Result<(), DbError> {
    let mut batch = Batch::new(conn, sql);
    while let Some(mut statement) = batch.next()? {
        step(&mut statement, out)?;
    }
    Ok(())
}

fn step(statement: &mut Statement<'_>, out: &mut Out<'_>) -> Result<(), DbError> {
    let width = statement.column_count();
    if width == 0 {
        out.affected(statement.raw_execute()? as u64);
        return Ok(());
    }
    out.begin(statement.columns().iter().map(column).collect());
    let mut rows = statement.raw_query();
    while let Some(row) = rows.next()? {
        let cell = |i: usize| row.get_ref(i).map_or(Value::Null, decode);
        if !out.push(|| (0..width).map(cell).collect()) {
            break;
        }
    }
    Ok(())
}

fn column(c: &rusqlite::Column<'_>) -> Column {
    Column {
        name: c.name().to_owned(),
        type_name: c.decl_type().unwrap_or_default().to_owned(),
    }
}

fn decode(value: ValueRef<'_>) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => Value::int(i),
        ValueRef::Real(f) => Value::Float(f),
        ValueRef::Text(t) => Value::Text(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(b) => Value::bytes(b),
    }
}

fn syntax_error(message: Option<&str>) -> bool {
    message.is_some_and(|m| m.contains("syntax error"))
}

impl From<rusqlite::Error> for DbError {
    fn from(e: rusqlite::Error) -> Self {
        let kind = match &e {
            rusqlite::Error::SqliteFailure(failure, message) => match failure.code {
                ErrorCode::OperationInterrupted => DbErrorKind::Cancelled,
                ErrorCode::ReadOnly => DbErrorKind::ReadOnly,
                ErrorCode::PermissionDenied | ErrorCode::AuthorizationForStatementDenied => {
                    DbErrorKind::Auth
                }
                _ if syntax_error(message.as_deref()) => DbErrorKind::Syntax,
                _ => DbErrorKind::Other,
            },
            _ => DbErrorKind::Other,
        };
        DbError::from_chain(kind, &e)
    }
}
