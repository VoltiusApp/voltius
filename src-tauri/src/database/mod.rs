use crate::connect_cancel::ConnectCancels;
use crate::docker::discover::{container_address, ContainerRef};
use crate::error::AppError;
use crate::knock::KnockSpec;
use crate::known_hosts::KnownHostsStore;
use crate::port_forward::tunnel::is_unix_socket;
use crate::proxy::{self, ProxySpec};
use crate::ssh::auth_prompt::{AuthAsk, Hop, PendingPrompts};
use crate::ssh::client::{
    client_config, connect_jumps, emit_step, hop_detail, knock_and_dial, HopRoute, JumpHostConnect,
    Progress, SshClient, SshStep,
};
use russh::client::Handle;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::File;
use std::future::Future;
use std::io::BufWriter;
use std::ops::Range;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tokio::sync::Mutex;
use voltius_db::{
    Canceller, Column, ConnectOptions, DbError, DbErrorKind, EditSource, EditTarget, Engine,
    ExecOptions, ExecSummary, ExportFormat, ResultSink, RowChange, SchemaTree, Session, TableRef,
    TlsMode, TlsOptions, Transport, Value,
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const BATCH_ROWS: usize = 500;
const TUNNEL_KEEPALIVE_SECS: u64 = 15;
const TUNNEL_KEEPALIVE_MAX: usize = 3;

type Tunnel = Vec<Arc<Handle<SshClient>>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbOpenOptions {
    pub engine: Engine,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub database: Option<String>,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub tls_mode: TlsMode,
    #[serde(default)]
    pub ca_pem: Option<String>,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub sqlite_path: Option<String>,
    #[serde(default)]
    pub container: Option<ContainerRef>,
}

impl DbOpenOptions {
    fn into_connect(self) -> ConnectOptions {
        // A Unix socket carries no TLS; PostgreSQL refuses the request there.
        let tls_mode = if self.container.is_none() && is_unix_socket(&self.host) {
            TlsMode::Disable
        } else {
            self.tls_mode
        };
        ConnectOptions {
            engine: self.engine,
            host: self.host,
            port: self.port,
            database: self.database,
            username: self.username,
            password: self.password,
            tls: TlsOptions {
                mode: tls_mode,
                ca_pem: self.ca_pem,
                ..TlsOptions::default()
            },
            read_only: self.read_only,
            sqlite_path: self.sqlite_path.map(PathBuf::from),
            connect_timeout: CONNECT_TIMEOUT,
        }
    }
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DbEvent {
    BeginResult { columns: Vec<Column> },
    Rows { rows: Vec<Vec<Value>> },
    Done { summary: ExecSummary },
}

struct ChannelSink(Channel<DbEvent>);

impl ResultSink for ChannelSink {
    fn begin_result(&mut self, columns: Vec<Column>) {
        let _ = self.0.send(DbEvent::BeginResult { columns });
    }

    fn rows(&mut self, rows: Vec<Vec<Value>>) {
        let _ = self.0.send(DbEvent::Rows { rows });
    }
}

struct DbEntry {
    engine: Engine,
    read_only: bool,
    session: Mutex<Option<Box<dyn Session>>>,
    canceller: Canceller,
    // The direct-tcpip channel lives only as long as the SSH connections under it.
    _tunnel: Tunnel,
}

// A mapped guard held across an await makes the command futures fail their Send proof.
fn live(slot: &mut Option<Box<dyn Session>>) -> Result<&mut Box<dyn Session>, AppError> {
    slot.as_mut()
        .ok_or_else(|| "Database session closed".into())
}

#[derive(Default)]
pub struct DbSessions {
    entries: std::sync::Mutex<HashMap<String, Arc<DbEntry>>>,
}

impl DbSessions {
    fn entries(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<DbEntry>>> {
        self.entries.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn get(&self, id: &str) -> Result<Arc<DbEntry>, AppError> {
        self.entries()
            .get(id)
            .cloned()
            .ok_or_else(|| AppError::from("Database session not found"))
    }

    /// Drains now, closes when awaited, so a session opened after a reload is never caught.
    pub fn close_all(&self) -> impl Future<Output = ()> + Send + 'static {
        let drained: Vec<_> = self.entries().drain().map(|(_, e)| e).collect();
        async move {
            for entry in drained {
                close_entry(entry).await;
            }
        }
    }
}

async fn close_entry(entry: Arc<DbEntry>) {
    let session = match entry.session.try_lock() {
        Ok(mut idle) => idle.take(),
        Err(_) => {
            entry.canceller.cancel().await;
            entry.session.lock().await.take()
        }
    };
    if let Some(session) = session {
        session.close().await;
    }
}

// The session refuses too; this one answers without waiting behind a running query's lock.
fn refuse_write(read_only: bool, writes: impl FnOnce() -> bool) -> Result<(), AppError> {
    if read_only && writes() {
        let message = "This connection is read-only: the change was not sent";
        return Err(DbError::new(DbErrorKind::ReadOnly, message).into());
    }
    Ok(())
}

async fn open_tcpip(
    last: &Handle<SshClient>,
    host: &str,
    port: u16,
    label: &str,
) -> Result<russh::Channel<russh::client::Msg>, AppError> {
    last.channel_open_direct_tcpip(host, port as u32, "127.0.0.1", 0)
        .await
        .map_err(|e| AppError::caused(format!("Failed to open tunnel to database {label}"), &e))
}

async fn dial(
    options: &DbOpenOptions,
    jumps: &[JumpHostConnect],
    route: HopRoute,
    known_hosts: &Arc<KnownHostsStore>,
    progress: &Progress<'_>,
) -> Result<(Transport, Tunnel), AppError> {
    if matches!(options.engine, Engine::Sqlite) {
        return Ok((Transport::Tcp, Vec::new()));
    }
    let socket = options.container.is_none() && is_unix_socket(&options.host);
    if socket && matches!(options.engine, Engine::Mssql) {
        return Err("SQL Server does not listen on a Unix socket".into());
    }
    let step = progress.step;
    progress.knocking(&route);
    if jumps.is_empty() {
        if options.container.is_some() {
            return Err("A container target needs the host it runs on as jump host".into());
        }
        if socket {
            return Err("A socket target needs the host it runs on as jump host".into());
        }
        let route = HopRoute {
            proxy: proxy::resolve_spec(route.proxy.as_ref(), &options.host, options.port).await,
            ..route
        };
        // The engines cancel a query over a second socket only on a plain TCP transport.
        if route.knock.is_none() && matches!(route.proxy, None | Some(ProxySpec::Direct)) {
            return Ok((Transport::Tcp, Vec::new()));
        }
        let dialed = knock_and_dial(&route, &options.host, options.port, &options.username)
            .await
            .map_err(|e| e.describe("Database connection failed"))?;
        let detail = hop_detail(&options.host, options.port, "", dialed.via.as_deref());
        step(SshStep::TcpConnected, detail);
        return Ok((Transport::Stream(Box::new(dialed.stream)), Vec::new()));
    }
    let config = Arc::new(client_config(
        TUNNEL_KEEPALIVE_SECS,
        TUNNEL_KEEPALIVE_MAX,
        false,
    ));
    let (last, mut tunnel) = connect_jumps(
        jumps,
        &config,
        &route,
        known_hosts,
        1,
        None,
        progress.ask,
        |detail| step(SshStep::TcpConnected, detail),
    )
    .await?;
    let last = Arc::new(last);
    let channel = match &options.container {
        Some(container) => {
            step(SshStep::ResolvingContainer, container.name.clone());
            let ip = container_address(Arc::clone(&last), container).await?;
            let detail = format!("{} → {ip}:{}", container.name, container.port);
            let channel = open_tcpip(&last, &ip, container.port, &options.host).await?;
            step(SshStep::ResolvingContainer, detail);
            channel
        }
        // A socket is opened on the last jump host, where the database runs.
        None if socket => {
            let channel = last
                .channel_open_direct_streamlocal(options.host.as_str())
                .await
                .map_err(|e| {
                    AppError::caused(
                        format!("Failed to open the database socket {}", options.host),
                        &e,
                    )
                })?;
            step(SshStep::OpeningSocket, options.host.clone());
            channel
        }
        None => {
            let channel = open_tcpip(&last, &options.host, options.port, &options.host).await?;
            step(
                SshStep::TcpConnected,
                format!("{}:{}", options.host, options.port),
            );
            channel
        }
    };
    tunnel.push(last);
    Ok((Transport::Stream(Box::new(channel.into_stream())), tunnel))
}

async fn connect(
    options: DbOpenOptions,
    jumps: Vec<JumpHostConnect>,
    route: HopRoute,
    known_hosts: Arc<KnownHostsStore>,
    progress: Progress<'_>,
) -> Result<(Box<dyn Session>, Tunnel), AppError> {
    let (transport, tunnel) = dial(&options, &jumps, route, &known_hosts, &progress).await?;
    if !matches!(options.engine, Engine::Sqlite) {
        let detail = format!("{}@{}", options.username, options.host);
        (progress.step)(SshStep::Authenticating, detail);
    }
    let session = voltius_db::connect(options.into_connect(), transport).await?;
    Ok((session, tunnel))
}

#[tauri::command]
pub async fn db_open(
    app: AppHandle,
    sessions: State<'_, DbSessions>,
    cancels: State<'_, ConnectCancels>,
    known_hosts: State<'_, Arc<KnownHostsStore>>,
    pending_prompts: State<'_, Arc<PendingPrompts>>,
    session_id: String,
    options: DbOpenOptions,
    jump_hosts: Option<Vec<JumpHostConnect>>,
    proxy: Option<ProxySpec>,
    knock: Option<KnockSpec>,
) -> Result<(), AppError> {
    let attempt = cancels.begin(&session_id);
    let read_only = options.read_only;
    // The frontend decides whether a question reaches the user or is refused (`withAuthPrompts`).
    let ask = AuthAsk::via_app(
        app.clone(),
        "ssh-auth-prompt",
        session_id.clone(),
        Hop::target(&options.host, options.port),
        Arc::clone(&*pending_prompts),
    );
    let step = |kind, detail: String| emit_step(&app, &session_id, kind, detail);
    // Boxed: Android builds this command's future on the WebView's ~1 MB JavaBridge stack.
    let (session, tunnel) = attempt
        .run(Box::pin(connect(
            options,
            jump_hosts.unwrap_or_default(),
            HopRoute { proxy, knock },
            Arc::clone(&*known_hosts),
            Progress {
                ask: Some(&ask),
                step: &step,
            },
        )))
        .await?;
    let entry = Arc::new(DbEntry {
        engine: session.engine(),
        read_only,
        canceller: session.canceller(),
        session: Mutex::new(Some(session)),
        _tunnel: tunnel,
    });
    if let Some(cancelled) = attempt.cancelled() {
        close_entry(entry).await;
        return Err(cancelled);
    }
    let replaced = sessions.entries().insert(session_id, entry);
    if let Some(old) = replaced {
        close_entry(old).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn db_execute(
    sessions: State<'_, DbSessions>,
    session_id: String,
    sql: String,
    row_limit: usize,
    read_only: Option<bool>,
    on_event: Channel<DbEvent>,
) -> Result<(), AppError> {
    let entry = sessions.get(&session_id)?;
    let read_only = read_only.unwrap_or(false);
    refuse_write(entry.read_only || read_only, || {
        !voltius_db::is_read_only_statement(entry.engine, &sql)
    })?;
    let mut slot = entry.session.lock().await;
    let session = live(&mut slot)?;
    let opts = ExecOptions {
        read_only,
        ..ExecOptions::rows(row_limit, BATCH_ROWS)
    };
    let mut sink = ChannelSink(on_event.clone());
    let summary = session.execute(&sql, &opts, &mut sink).await?;
    let _ = on_event.send(DbEvent::Done { summary });
    Ok(())
}

#[tauri::command]
pub async fn db_schema(
    sessions: State<'_, DbSessions>,
    session_id: String,
) -> Result<SchemaTree, AppError> {
    let entry = sessions.get(&session_id)?;
    let mut slot = entry.session.lock().await;
    let session = live(&mut slot)?;
    Ok(session.schema().await?)
}

#[tauri::command]
pub async fn db_export_table(
    sessions: State<'_, DbSessions>,
    session_id: String,
    table: TableRef,
    format: ExportFormat,
    path: String,
    on_progress: Channel<u64>,
) -> Result<u64, AppError> {
    let entry = sessions.get(&session_id)?;
    let mut slot = entry.session.lock().await;
    let session = live(&mut slot)?;
    let out = BufWriter::new(File::create(&path)?);
    let progress = move |rows| {
        let _ = on_progress.send(rows);
    };
    let exported = Box::pin(voltius_db::export_table(
        &mut **session,
        &table,
        format,
        out,
        progress,
    ))
    .await;
    if exported.is_err() {
        let _ = std::fs::remove_file(&path);
    }
    Ok(exported?)
}

#[tauri::command]
pub async fn db_apply_changes(
    sessions: State<'_, DbSessions>,
    session_id: String,
    target: EditTarget,
    changes: Vec<RowChange>,
) -> Result<usize, AppError> {
    let entry = sessions.get(&session_id)?;
    refuse_write(entry.read_only, || true)?;
    let mut slot = entry.session.lock().await;
    let session = live(&mut slot)?;
    Ok(session.apply_changes(&target, &changes).await?)
}

/// The statements `db_apply_changes` would run, values shown as literals.
#[tauri::command]
pub async fn db_preview_changes(
    sessions: State<'_, DbSessions>,
    session_id: String,
    target: EditTarget,
    changes: Vec<RowChange>,
) -> Result<Vec<String>, AppError> {
    let entry = sessions.get(&session_id)?;
    let mut slot = entry.session.lock().await;
    let session = live(&mut slot)?;
    Ok(session.preview_changes(&target, &changes).await?)
}

#[tauri::command]
pub async fn db_edit_source(
    sessions: State<'_, DbSessions>,
    session_id: String,
    sql: String,
) -> Result<Option<EditSource>, AppError> {
    let entry = sessions.get(&session_id)?;
    let mut slot = entry.session.lock().await;
    let session = live(&mut slot)?;
    Ok(session.edit_source(&sql).await?)
}

#[tauri::command]
pub async fn db_cancel(
    sessions: State<'_, DbSessions>,
    session_id: String,
) -> Result<(), AppError> {
    sessions.get(&session_id)?.canceller.cancel().await;
    Ok(())
}

#[tauri::command]
pub async fn db_close(
    sessions: State<'_, DbSessions>,
    cancels: State<'_, ConnectCancels>,
    session_id: String,
) -> Result<(), AppError> {
    cancels.cancel(&session_id);
    let removed = sessions.entries().remove(&session_id);
    if let Some(entry) = removed {
        close_entry(entry).await;
    }
    Ok(())
}

// Ranges ascend, so one walk turns byte offsets into the UTF-16 offsets a JS string uses.
fn utf16_ranges(sql: &str, ranges: &[Range<usize>]) -> Vec<[usize; 2]> {
    let (mut byte, mut unit) = (0, 0);
    let mut at = |target: usize| {
        unit += sql[byte..target].encode_utf16().count();
        byte = target;
        unit
    };
    ranges.iter().map(|r| [at(r.start), at(r.end)]).collect()
}

#[tauri::command]
pub async fn db_split(engine: Engine, sql: String) -> Vec<[usize; 2]> {
    utf16_ranges(&sql, &voltius_db::split_statements(engine, &sql))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorCode;
    use crate::port_forward::test_ssh::{serve_code_gate, served_key, CODE};
    use crate::ssh::auth_prompt::answering;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    async fn echo_server() -> u16 {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let (mut read, mut write) = socket.split();
            let _ = tokio::io::copy(&mut read, &mut write).await;
        });
        port
    }

    #[tokio::test]
    async fn a_jump_host_code_is_asked_and_its_hops_reported() {
        let db_port = echo_server().await;
        let jump_port = serve_code_gate().await;
        let jump = JumpHostConnect {
            host: "127.0.0.1".into(),
            port: jump_port,
            username: "u".into(),
            password: Some("p".into()),
            private_key: None,
            passphrase: None,
        };
        let options: DbOpenOptions = serde_json::from_value(serde_json::json!({
            "engine": "postgres",
            "host": "127.0.0.1",
            "port": db_port,
            "username": "app",
        }))
        .unwrap();
        let known_hosts = Arc::new(KnownHostsStore::pinned(&[(
            "127.0.0.1",
            jump_port,
            &served_key(),
        )]));
        let (ask, asked) = answering(|_| Some(vec![CODE.into()]));
        let steps = std::sync::Mutex::new(Vec::new());
        let step = |kind: SshStep, detail: String| {
            steps.lock().unwrap().push(format!("{kind:?} {detail}"))
        };
        let progress = Progress {
            ask: Some(&ask),
            step: &step,
        };

        let (transport, tunnel) = dial(
            &options,
            &[jump],
            HopRoute::default(),
            &known_hosts,
            &progress,
        )
        .await
        .unwrap();
        let Transport::Stream(mut stream) = transport else {
            panic!("a jump host must tunnel the database socket");
        };
        stream.write_all(b"ping").await.unwrap();
        let mut echoed = [0; 4];
        stream.read_exact(&mut echoed).await.unwrap();

        assert_eq!(&echoed, b"ping");
        assert_eq!(tunnel.len(), 1);
        let asked = asked.lock().unwrap();
        assert_eq!(asked.len(), 1);
        assert_eq!(asked[0].hop.port, jump_port);
        assert_eq!(asked[0].hop.jump_index, Some(0));
        assert_eq!(
            steps.into_inner().unwrap(),
            [
                format!("TcpConnected 127.0.0.1:{jump_port} (jump 1)"),
                format!("TcpConnected 127.0.0.1:{db_port}"),
            ]
        );
    }

    /// Accepts any password and echoes four bytes on each socket channel, noting what was opened.
    struct SocketEcho(Arc<std::sync::Mutex<Vec<String>>>);

    impl russh::server::Handler for SocketEcho {
        type Error = russh::Error;

        async fn auth_password(
            &mut self,
            _user: &str,
            _password: &str,
        ) -> Result<russh::server::Auth, Self::Error> {
            Ok(russh::server::Auth::Accept)
        }

        async fn channel_open_direct_streamlocal(
            &mut self,
            channel: russh::Channel<russh::server::Msg>,
            socket_path: &str,
            reply: russh::server::ChannelOpenHandle,
            _session: &mut russh::server::Session,
        ) -> Result<(), Self::Error> {
            self.0
                .lock()
                .unwrap()
                .push(format!("streamlocal {socket_path}"));
            reply.accept().await;
            tokio::spawn(async move {
                let mut stream = channel.into_stream();
                let mut buf = [0; 4];
                if stream.read_exact(&mut buf).await.is_ok() {
                    let _ = stream.write_all(&buf).await;
                }
            });
            Ok(())
        }

        async fn channel_open_direct_tcpip(
            &mut self,
            _channel: russh::Channel<russh::server::Msg>,
            host: &str,
            port: u32,
            _originator_address: &str,
            _originator_port: u32,
            reply: russh::server::ChannelOpenHandle,
            _session: &mut russh::server::Session,
        ) -> Result<(), Self::Error> {
            self.0.lock().unwrap().push(format!("tcpip {host}:{port}"));
            reply
                .reject(russh::ChannelOpenFailure::AdministrativelyProhibited)
                .await;
            Ok(())
        }
    }

    fn socket_options(host: &str) -> DbOpenOptions {
        serde_json::from_value(serde_json::json!({
            "engine": "mariadb",
            "host": host,
            "port": 3306,
            "username": "root",
            "tlsMode": "verify",
        }))
        .unwrap()
    }

    #[tokio::test]
    async fn a_socket_without_a_jump_host_is_refused() {
        let known_hosts = Arc::new(KnownHostsStore::pinned(&[]));
        let step = |_: SshStep, _: String| {};
        let progress = Progress {
            ask: None,
            step: &step,
        };
        let options = socket_options("/run/mysqld/mysqld.sock");
        let Err(err) = dial(&options, &[], HopRoute::default(), &known_hosts, &progress).await
        else {
            panic!("a socket needs a jump host");
        };
        assert!(
            err.to_string()
                .contains("needs the host it runs on as jump host"),
            "{err}"
        );
    }

    #[tokio::test]
    async fn a_socket_target_opens_streamlocal_on_the_last_hop() {
        use crate::port_forward::test_ssh::serve_one;
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let jump_port = serve_one(Default::default(), SocketEcho(Arc::clone(&seen))).await;
        let jump = JumpHostConnect {
            host: "127.0.0.1".into(),
            port: jump_port,
            username: "u".into(),
            password: Some("p".into()),
            private_key: None,
            passphrase: None,
        };
        let known_hosts = Arc::new(KnownHostsStore::pinned(&[(
            "127.0.0.1",
            jump_port,
            &served_key(),
        )]));
        let steps = std::sync::Mutex::new(Vec::new());
        let step = |kind: SshStep, detail: String| {
            steps.lock().unwrap().push(format!("{kind:?} {detail}"))
        };
        let progress = Progress {
            ask: None,
            step: &step,
        };
        let options = socket_options("/run/mysqld/mysqld.sock");

        let (transport, tunnel) = dial(
            &options,
            &[jump],
            HopRoute::default(),
            &known_hosts,
            &progress,
        )
        .await
        .unwrap();
        let Transport::Stream(mut stream) = transport else {
            panic!("a socket target must be tunnelled");
        };
        stream.write_all(b"ping").await.unwrap();
        let mut echoed = [0; 4];
        stream.read_exact(&mut echoed).await.unwrap();

        assert_eq!(&echoed, b"ping");
        assert_eq!(tunnel.len(), 1);
        assert_eq!(
            *seen.lock().unwrap(),
            ["streamlocal /run/mysqld/mysqld.sock"]
        );
        assert!(steps
            .into_inner()
            .unwrap()
            .iter()
            .any(|s| s == "OpeningSocket /run/mysqld/mysqld.sock"));
    }

    #[test]
    fn a_socket_target_never_asks_for_tls() {
        let options = socket_options("/var/run/postgresql/.s.PGSQL.5432");
        assert_eq!(options.into_connect().tls.mode, TlsMode::Disable);
    }

    #[test]
    fn a_container_target_keeps_its_tls_mode() {
        let mut options = socket_options("/run/mysqld/mysqld.sock");
        options.container = Some(
            serde_json::from_value(serde_json::json!({
                "name": "db", "runtime": "docker", "port": 3306
            }))
            .unwrap(),
        );
        assert_eq!(options.into_connect().tls.mode, TlsMode::Verify);
    }

    #[tokio::test]
    async fn sql_server_does_not_use_a_socket() {
        let known_hosts = Arc::new(KnownHostsStore::pinned(&[]));
        let step = |_: SshStep, _: String| {};
        let progress = Progress {
            ask: None,
            step: &step,
        };
        let mut options = socket_options("/var/opt/mssql/sock");
        options.engine = Engine::Mssql;
        let Err(err) = dial(&options, &[], HopRoute::default(), &known_hosts, &progress).await
        else {
            panic!("SQL Server has no Unix socket");
        };
        assert!(err.to_string().contains("SQL Server"), "{err}");
    }

    #[test]
    fn tcp_keeps_its_tls_mode() {
        let options = socket_options("127.0.0.1");
        assert_eq!(options.into_connect().tls.mode, TlsMode::Verify);
    }

    #[test]
    fn a_read_only_profile_refuses_a_write_before_sending_it() {
        let err = refuse_write(true, || true).unwrap_err();
        assert_eq!(err.code(), Some(ErrorCode::DbReadOnly));
        assert!(refuse_write(true, || false).is_ok());
        assert!(refuse_write(false, || true).is_ok());
    }

    #[test]
    fn changes_read_the_frontend_shape() {
        let target: EditTarget = serde_json::from_value(serde_json::json!({
            "schema": "public", "table": "users", "primaryKey": ["id"],
        }))
        .unwrap();
        assert_eq!(target.primary_key, ["id"]);
        let change: RowChange = serde_json::from_value(serde_json::json!({
            "kind": "update", "key": { "id": "3" }, "values": { "name": null },
            "original": { "name": "Ann" }, "kinds": { "id": "int" },
        }))
        .unwrap();
        assert_eq!(change.values["name"], None);
        assert_eq!(change.original["name"].as_deref(), Some("Ann"));
        assert_eq!(change.kinds["id"], voltius_db::ValueKind::Int);
    }

    #[test]
    fn a_conflict_names_its_row_for_the_ui() {
        let err = AppError::from(DbError {
            row: Some("id = 3".into()),
            ..DbError::new(DbErrorKind::Conflict, "changed")
        });
        let json = serde_json::to_value(&err).unwrap();
        assert_eq!(json["code"], "db-conflict");
        assert_eq!(json["params"]["row"], "id = 3");
    }

    #[test]
    fn split_ranges_count_utf16_units() {
        let sql = "SELECT 'é😀'; SELECT 2";
        let units: Vec<u16> = sql.encode_utf16().collect();
        let ranges = voltius_db::split_statements(Engine::Postgres, sql);
        let pieces: Vec<String> = utf16_ranges(sql, &ranges)
            .into_iter()
            .map(|[s, e]| String::from_utf16(&units[s..e]).unwrap())
            .collect();
        assert_eq!(pieces, ["SELECT 'é😀'", "SELECT 2"]);
    }

    #[test]
    fn events_keep_the_shape_the_ui_reads() {
        let rows = DbEvent::Rows {
            rows: vec![vec![Value::Null, Value::Int(7), Value::Text("a".into())]],
        };
        assert_eq!(
            serde_json::to_value(rows).unwrap(),
            serde_json::json!({
                "kind": "rows",
                "rows": [[{ "t": "null" }, { "t": "int", "v": 7 }, { "t": "text", "v": "a" }]],
            })
        );
        let done = DbEvent::Done {
            summary: ExecSummary {
                rows_affected: Some(2),
                truncated: false,
                elapsed_ms: 5,
            },
        };
        assert_eq!(
            serde_json::to_value(done).unwrap(),
            serde_json::json!({
                "kind": "done",
                "summary": { "rows_affected": 2, "truncated": false, "elapsed_ms": 5 },
            })
        );
    }

    #[test]
    fn open_options_read_the_frontend_shape() {
        let options: DbOpenOptions = serde_json::from_value(serde_json::json!({
            "engine": "postgres",
            "host": "db.internal",
            "port": 5432,
            "username": "app",
            "tlsMode": "no_verify",
            "readOnly": true,
        }))
        .unwrap();
        assert!(matches!(options.engine, Engine::Postgres));
        assert!(matches!(options.tls_mode, TlsMode::NoVerify));
        assert!(options.read_only);
        let connect = options.into_connect();
        assert_eq!(connect.port, 5432);
        assert_eq!(connect.connect_timeout, CONNECT_TIMEOUT);
    }
}
