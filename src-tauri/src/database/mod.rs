use crate::connect_cancel::ConnectCancels;
use crate::docker::discover::{container_address, ContainerRef};
use crate::error::{AppError, ErrorCode};
use crate::knock::KnockSpec;
use crate::known_hosts::KnownHostsStore;
use crate::proxy::{self, ProxySpec};
use crate::ssh::auth_prompt::{AuthAsk, Hop, PendingPrompts};
use crate::ssh::client::{
    client_config, connect_jumps, emit_step, hop_detail, knock_and_dial, HopRoute, JumpHostConnect,
    Progress, SshClient, SshStep,
};
use futures_util::future::BoxFuture;
use russh::client::Handle;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::File;
use std::future::Future;
use std::io::BufWriter;
use std::ops::Range;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tokio::sync::{Mutex, OnceCell};
use voltius_db::{
    Canceller, Column, ConnectOptions, CsvFormat, CsvPreview, DbError, DbErrorKind, DumpProgress,
    DumpRequest, DumpSummary, EditSource, EditTarget, Engine, ExecOptions, ExecSummary,
    ExportFormat, ImportProgress, ImportRequest, ImportSummary, ObjectRef, Origin, RestoreOptions,
    RestorePreview, RestoreProgress, RestoreScript, RestoreSummary, ResultSink, RowChange,
    RowFilter, RowValues, RowsChunk, RowsRequest, SchemaTree, Session, TableDetails, TableRef,
    TlsMode, TlsOptions, Transport, TxState, Value,
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const BATCH_ROWS: usize = 500;
const TUNNEL_KEEPALIVE_SECS: u64 = 15;
const TUNNEL_KEEPALIVE_MAX: usize = 3;
const MAX_DATABASE_CONNS: usize = 8;

type Tunnel = Vec<Arc<Handle<SshClient>>>;
type Opener = Arc<
    dyn Fn(ConnectOptions, Transport) -> BoxFuture<'static, Result<Box<dyn Session>, DbError>>
        + Send
        + Sync,
>;
type ConnCell = Arc<OnceCell<Arc<DbConn>>>;
type Conns = HashMap<Option<String>, ConnCell>;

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
    #[serde(default)]
    pub databases: Option<Vec<String>>,
}

impl DbOpenOptions {
    fn into_connect(self) -> ConnectOptions {
        ConnectOptions {
            engine: self.engine,
            host: self.host,
            port: self.port,
            database: self.database,
            username: self.username,
            password: self.password,
            tls: TlsOptions {
                mode: self.tls_mode,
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

struct DbConn {
    session: Mutex<Option<Box<dyn Session>>>,
    canceller: Canceller,
    used: AtomicU64,
    tx: std::sync::Mutex<TxState>,
}

impl DbConn {
    fn new(session: Box<dyn Session>) -> Arc<Self> {
        Arc::new(Self {
            canceller: session.canceller(),
            session: Mutex::new(Some(session)),
            used: AtomicU64::new(0),
            tx: std::sync::Mutex::new(TxState::default()),
        })
    }

    fn tx(&self) -> TxState {
        *self.tx.lock().unwrap_or_else(|e| e.into_inner())
    }

    async fn close(&self) {
        let session = match self.session.try_lock() {
            Ok(mut idle) => idle.take(),
            Err(_) => {
                self.canceller.cancel().await;
                self.session.lock().await.take()
            }
        };
        if let Some(session) = session {
            session.close().await;
        }
    }
}

fn session_closed() -> AppError {
    "Database session closed".into()
}

fn lost<T>(result: &Result<T, AppError>) -> bool {
    matches!(result, Err(e) if e.code() == Some(ErrorCode::DbClosed))
}

// A mapped guard held across an await makes the command futures fail their Send proof.
fn live(slot: &mut Option<Box<dyn Session>>) -> Result<&mut Box<dyn Session>, AppError> {
    slot.as_mut().ok_or_else(session_closed)
}

enum Redial {
    Direct,
    Route(HopRoute),
    Tunnel {
        last: Arc<Handle<SshClient>>,
        host: String,
        port: u16,
    },
}

impl Redial {
    /// `host` is the configured database host; a tunnel dials its resolved target instead.
    async fn dial(
        &self,
        host: &str,
        port: u16,
        user: &str,
    ) -> Result<(Transport, Option<String>), AppError> {
        match self {
            Self::Direct => Ok((Transport::Tcp, None)),
            Self::Route(route) => {
                let dialed = knock_and_dial(route, host, port, user)
                    .await
                    .map_err(|e| e.describe("Database connection failed"))?;
                Ok((Transport::Stream(Box::new(dialed.stream)), dialed.via))
            }
            Self::Tunnel {
                last,
                host: target,
                port: target_port,
            } => {
                let channel = last
                    .channel_open_direct_tcpip(target.as_str(), *target_port as u32, "127.0.0.1", 0)
                    .await
                    .map_err(|e| {
                        AppError::caused(format!("Failed to open tunnel to database {host}"), &e)
                    })?;
                Ok((Transport::Stream(Box::new(channel.into_stream())), None))
            }
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbDatabases {
    default: Option<String>,
    names: Vec<String>,
    complete: bool,
    cancel_closes: bool,
}

fn resolve_database(
    default: Option<&str>,
    allowed: Option<&[String]>,
    requested: Option<&str>,
) -> Result<Option<String>, AppError> {
    let Some(name) = requested.filter(|name| Some(*name) != default) else {
        return Ok(None);
    };
    if allowed.is_some_and(|list| !list.iter().any(|a| a == name)) {
        return Err("This host shows only some of the server's databases; change Databases in the host's settings".into());
    }
    Ok(Some(name.to_owned()))
}

fn visible_databases(
    listed: Vec<String>,
    default: Option<&str>,
    allowed: Option<&[String]>,
) -> Vec<String> {
    let mut names: Vec<String> = listed
        .into_iter()
        .filter(|name| allowed.is_none_or(|list| list.contains(name)))
        .chain(default.map(str::to_owned))
        .collect();
    names.sort();
    names.dedup();
    names
}

struct DbHost {
    engine: Engine,
    read_only: bool,
    template: ConnectOptions,
    redial: Redial,
    default: Option<String>,
    allowed: Option<Vec<String>>,
    cancel_closes: bool,
    // None once the host is closed, so a connection opening meanwhile is closed, not kept.
    conns: std::sync::Mutex<Option<Conns>>,
    uses: AtomicU64,
    open: Opener,
    // The direct-tcpip channels live only as long as the SSH connections under them.
    _tunnel: Tunnel,
}

impl DbHost {
    async fn start(
        mut options: DbOpenOptions,
        transport: Transport,
        redial: Redial,
        tunnel: Tunnel,
        open: Opener,
    ) -> Result<Self, AppError> {
        let allowed = options.databases.take();
        let template = options.into_connect();
        let mut session = open(template.clone(), transport).await?;
        let current = session.databases().await.ok().and_then(|list| list.current);
        let cancel_closes = session.canceller().closes();
        let own = Arc::new(OnceCell::new_with(Some(DbConn::new(session))));
        Ok(Self {
            engine: template.engine,
            read_only: template.read_only,
            default: current.or_else(|| template.database.clone()),
            allowed,
            cancel_closes,
            conns: std::sync::Mutex::new(Some(HashMap::from([(None, own)]))),
            uses: AtomicU64::new(0),
            template,
            redial,
            open,
            _tunnel: tunnel,
        })
    }

    fn conns(&self) -> std::sync::MutexGuard<'_, Option<Conns>> {
        self.conns.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn key(&self, database: Option<&str>) -> Result<Option<String>, AppError> {
        if matches!(self.engine, Engine::Sqlite) {
            return Ok(None);
        }
        resolve_database(self.default.as_deref(), self.allowed.as_deref(), database)
    }

    // Only a connection no caller holds is idle; a caller racing in sees it gone and reopens.
    fn evict_idle(&self) -> Option<Box<dyn Session>> {
        let mut guard = self.conns();
        let conns = guard.as_mut()?;
        let open = conns
            .iter()
            .filter_map(|(key, cell)| Some((key.as_ref()?, cell.get()?)));
        if open.clone().count() < MAX_DATABASE_CONNS {
            return None;
        }
        let key = open
            .filter(|(_, conn)| Arc::strong_count(conn) == 1 && !conn.tx().open)
            .min_by_key(|(_, conn)| conn.used.load(Ordering::Relaxed))
            .map(|(key, _)| Some(key.clone()))?;
        let session = conns.get(&key)?.get()?.session.try_lock().ok()?.take();
        conns.remove(&key);
        session
    }

    async fn open_conn(&self, database: Option<String>) -> Result<Arc<DbConn>, AppError> {
        if database.is_some() {
            if let Some(idle) = self.evict_idle() {
                idle.close().await;
            }
        }
        let t = &self.template;
        let (transport, _) = self.redial.dial(&t.host, t.port, &t.username).await?;
        let mut options = t.clone();
        if database.is_some() {
            options.database = database;
        }
        Ok(DbConn::new((self.open)(options, transport).await?))
    }

    fn holds(&self, cell: &ConnCell) -> bool {
        self.conns()
            .as_ref()
            .is_some_and(|conns| conns.values().any(|c| Arc::ptr_eq(c, cell)))
    }

    async fn conn(&self, database: Option<&str>) -> Result<Arc<DbConn>, AppError> {
        let key = self.key(database)?;
        loop {
            let cell = self
                .conns()
                .as_mut()
                .map(|conns| Arc::clone(conns.entry(key.clone()).or_default()))
                .ok_or_else(session_closed)?;
            let opening = cell.get_or_try_init(|| Box::pin(self.open_conn(key.clone())));
            let conn = Arc::clone(opening.await?);
            if self.holds(&cell) {
                let tick = self.uses.fetch_add(1, Ordering::Relaxed);
                conn.used.store(tick, Ordering::Relaxed);
                return Ok(conn);
            }
            if self.conns().is_none() {
                conn.close().await;
                return Err(session_closed());
            }
        }
    }

    async fn forget(&self, conn: &Arc<DbConn>) {
        if let Some(conns) = self.conns().as_mut() {
            conns.retain(|_, cell| !cell.get().is_some_and(|c| Arc::ptr_eq(c, conn)));
        }
        conn.close().await;
    }

    async fn with_session<T>(
        &self,
        database: Option<String>,
        f: impl for<'s> FnOnce(&'s mut Box<dyn Session>) -> BoxFuture<'s, Result<T, AppError>>,
    ) -> Result<T, AppError> {
        let conn = self.conn(database.as_deref()).await?;
        let result = {
            let mut slot = conn.session.lock().await;
            let result = f(live(&mut slot)?).await;
            if let Some(session) = slot.as_ref() {
                *conn.tx.lock().unwrap_or_else(|e| e.into_inner()) = session.transaction();
            }
            result
        };
        if lost(&result) {
            self.forget(&conn).await;
        }
        result
    }

    async fn databases(&self) -> DbDatabases {
        let list = || {
            self.with_session(None, |session| {
                Box::pin(async move { Ok(session.databases().await?) })
            })
        };
        let mut listed = list().await;
        if lost(&listed) {
            listed = list().await;
        }
        let (names, complete) = match listed {
            Ok(list) => (list.names, true),
            Err(_) => (Vec::new(), false),
        };
        let (default, allowed) = (self.default.as_deref(), self.allowed.as_deref());
        DbDatabases {
            names: visible_databases(names, default, allowed),
            default: self.default.clone(),
            complete,
            cancel_closes: self.cancel_closes,
        }
    }

    fn existing(&self, database: Option<&str>) -> Result<Option<Arc<DbConn>>, AppError> {
        let key = self.key(database)?;
        Ok(self
            .conns()
            .as_ref()
            .and_then(|conns| conns.get(&key))
            .and_then(|cell| cell.get().cloned()))
    }

    async fn cancel(&self, database: Option<&str>) -> Result<(), AppError> {
        if let Some(conn) = self.existing(database)? {
            conn.canceller.cancel().await;
        }
        Ok(())
    }

    async fn transaction_state(&self, database: Option<&str>) -> Result<TxState, AppError> {
        Ok(self
            .existing(database)?
            .map(|conn| conn.tx())
            .unwrap_or_default())
    }

    async fn close(&self) {
        let conns = self.conns().take();
        for (_, cell) in conns.into_iter().flatten() {
            if let Some(conn) = cell.get() {
                conn.close().await;
            }
        }
    }
}

#[derive(Default)]
pub struct DbSessions {
    entries: std::sync::Mutex<HashMap<String, Arc<DbHost>>>,
    tool_runs: std::sync::Mutex<HashMap<String, ToolRun>>,
}

struct ToolRun {
    flag: Arc<AtomicBool>,
    kill_query: Option<(Arc<DbHost>, Option<String>)>,
    armed: Arc<AtomicBool>,
}

struct Armed(Arc<AtomicBool>);

impl Armed {
    fn new(flag: Arc<AtomicBool>) -> Self {
        flag.store(true, Ordering::SeqCst);
        Self(flag)
    }
}

impl Drop for Armed {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

struct ToolRunRegistration<'a> {
    sessions: &'a DbSessions,
    id: String,
}

impl Drop for ToolRunRegistration<'_> {
    fn drop(&mut self) {
        self.sessions.tool_runs().remove(&self.id);
    }
}

impl DbSessions {
    fn entries(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<DbHost>>> {
        self.entries.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn tool_runs(&self) -> std::sync::MutexGuard<'_, HashMap<String, ToolRun>> {
        self.tool_runs.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn register_tool_run(
        &self,
        id: String,
        kill_query: Option<(Arc<DbHost>, Option<String>)>,
    ) -> (Arc<AtomicBool>, Arc<AtomicBool>, ToolRunRegistration<'_>) {
        let flag = Arc::new(AtomicBool::new(false));
        let armed = Arc::new(AtomicBool::new(false));
        let run = ToolRun {
            flag: Arc::clone(&flag),
            kill_query,
            armed: Arc::clone(&armed),
        };
        self.tool_runs().insert(id.clone(), run);
        (flag, armed, ToolRunRegistration { sessions: self, id })
    }

    // Only while armed (the run holds its session); a cancel racing the run's end can still hit the next query.
    fn cancel_tool_run(&self, id: &str) -> Option<(Arc<DbHost>, Option<String>)> {
        let runs = self.tool_runs();
        let run = runs.get(id)?;
        run.flag.store(true, Ordering::SeqCst);
        run.armed
            .load(Ordering::SeqCst)
            .then(|| run.kill_query.clone())
            .flatten()
    }

    fn get(&self, id: &str) -> Result<Arc<DbHost>, AppError> {
        self.entries()
            .get(id)
            .cloned()
            .ok_or_else(|| AppError::from("Database session not found"))
    }

    /// Drains now, closes when awaited, so a session opened after a reload is never caught.
    pub fn close_all(&self) -> impl Future<Output = ()> + Send + 'static {
        let drained: Vec<_> = self.entries().drain().map(|(_, e)| e).collect();
        async move {
            for host in drained {
                host.close().await;
            }
        }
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

async fn dial(
    options: &DbOpenOptions,
    jumps: &[JumpHostConnect],
    route: HopRoute,
    known_hosts: &Arc<KnownHostsStore>,
    progress: &Progress<'_>,
) -> Result<(Transport, Redial, Tunnel), AppError> {
    if matches!(options.engine, Engine::Sqlite) {
        return Ok((Transport::Tcp, Redial::Direct, Vec::new()));
    }
    let step = progress.step;
    progress.knocking(&route);
    if jumps.is_empty() {
        if options.container.is_some() {
            return Err("A container target needs the host it runs on as jump host".into());
        }
        let route = HopRoute {
            proxy: proxy::resolve_spec(route.proxy.as_ref(), &options.host, options.port).await,
            ..route
        };
        // The engines cancel a query over a second socket only on a plain TCP transport.
        if route.knock.is_none() && matches!(route.proxy, None | Some(ProxySpec::Direct)) {
            return Ok((Transport::Tcp, Redial::Direct, Vec::new()));
        }
        let redial = Redial::Route(route);
        let (transport, via) = redial
            .dial(&options.host, options.port, &options.username)
            .await?;
        let detail = hop_detail(&options.host, options.port, "", via.as_deref());
        step(SshStep::TcpConnected, detail);
        return Ok((transport, redial, Vec::new()));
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
    let (host, port, (kind, detail)) = match &options.container {
        Some(container) => {
            step(SshStep::ResolvingContainer, container.name.clone());
            let ip = container_address(Arc::clone(&last), container).await?;
            let detail = format!("{} → {ip}:{}", container.name, container.port);
            (ip, container.port, (SshStep::ResolvingContainer, detail))
        }
        None => (
            options.host.clone(),
            options.port,
            (
                SshStep::TcpConnected,
                format!("{}:{}", options.host, options.port),
            ),
        ),
    };
    let redial = Redial::Tunnel {
        last: Arc::clone(&last),
        host,
        port,
    };
    let (transport, _) = redial
        .dial(&options.host, options.port, &options.username)
        .await?;
    step(kind, detail);
    tunnel.push(last);
    Ok((transport, redial, tunnel))
}

async fn open_host(
    options: DbOpenOptions,
    jumps: Vec<JumpHostConnect>,
    route: HopRoute,
    known_hosts: Arc<KnownHostsStore>,
    progress: Progress<'_>,
) -> Result<DbHost, AppError> {
    let (transport, redial, tunnel) =
        dial(&options, &jumps, route, &known_hosts, &progress).await?;
    if !matches!(options.engine, Engine::Sqlite) {
        let detail = format!("{}@{}", options.username, options.host);
        (progress.step)(SshStep::Authenticating, detail);
    }
    let open: Opener =
        Arc::new(|options, transport| Box::pin(voltius_db::connect(options, transport)));
    DbHost::start(options, transport, redial, tunnel, open).await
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
    let host = attempt
        .run(Box::pin(open_host(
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
    let host = Arc::new(host);
    if let Some(cancelled) = attempt.cancelled() {
        host.close().await;
        return Err(cancelled);
    }
    let replaced = sessions.entries().insert(session_id, host);
    if let Some(old) = replaced {
        old.close().await;
    }
    Ok(())
}

#[tauri::command]
pub async fn db_databases(
    sessions: State<'_, DbSessions>,
    session_id: String,
) -> Result<DbDatabases, AppError> {
    Ok(sessions.get(&session_id)?.databases().await)
}

fn run_origin(generated: bool, manual: bool) -> Origin {
    if generated {
        Origin::Generated
    } else {
        Origin::User { manual }
    }
}

#[tauri::command]
pub async fn db_execute(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    sql: String,
    row_limit: usize,
    read_only: Option<bool>,
    manual: Option<bool>,
    generated: Option<bool>,
    on_event: Channel<DbEvent>,
) -> Result<TxState, AppError> {
    let host = sessions.get(&session_id)?;
    let read_only = read_only.unwrap_or(false);
    let forced = host.read_only || read_only;
    refuse_write(forced, || {
        !voltius_db::is_read_only_statement(host.engine, &sql)
    })?;
    let origin = run_origin(
        forced || generated.unwrap_or(false),
        manual.unwrap_or(false),
    );
    let opts = ExecOptions {
        read_only,
        origin,
        ..ExecOptions::rows(row_limit, BATCH_ROWS)
    };
    host.with_session(database, move |session| {
        Box::pin(async move {
            let mut sink = ChannelSink(on_event.clone());
            let summary = session.execute(&sql, &opts, &mut sink).await?;
            let _ = on_event.send(DbEvent::Done { summary });
            Ok(session.transaction())
        })
    })
    .await
}

#[tauri::command]
pub async fn db_schema(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
) -> Result<SchemaTree, AppError> {
    let host = sessions.get(&session_id)?;
    host.with_session(database, |session| {
        Box::pin(async move { Ok(session.schema().await?) })
    })
    .await
}

#[tauri::command]
pub async fn db_object_names(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
) -> Result<SchemaTree, AppError> {
    let host = sessions.get(&session_id)?;
    host.with_session(database, |session| {
        Box::pin(async move { Ok(session.object_names().await?) })
    })
    .await
}

#[tauri::command]
pub async fn db_export_table(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    table: TableRef,
    format: ExportFormat,
    path: String,
    on_progress: Channel<u64>,
) -> Result<u64, AppError> {
    let host = sessions.get(&session_id)?;
    host.with_session(database, move |session| {
        Box::pin(async move {
            let out = BufWriter::new(File::create(&path)?);
            let progress = sender(on_progress);
            let exported =
                voltius_db::export_table(&mut **session, &table, format, out, progress).await;
            if exported.is_err() {
                let _ = std::fs::remove_file(&path);
            }
            Ok(exported?)
        })
    })
    .await
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, DbError> + Send + 'static,
) -> Result<T, AppError> {
    let done = tauri::async_runtime::spawn_blocking(work).await;
    Ok(done.map_err(|e| AppError::from(e.to_string()))??)
}

fn sender<T: tauri::ipc::IpcResponse + Send>(channel: Channel<T>) -> impl FnMut(T) + Send {
    move |value| {
        let _ = channel.send(value);
    }
}

#[tauri::command]
pub async fn db_import_inspect(path: String, format: CsvFormat) -> Result<CsvPreview, AppError> {
    blocking(move || voltius_db::inspect(std::path::Path::new(&path), &format)).await
}

// Cancels go through `db_tool_cancel` only: the session gate would turn a late `db_cancel` into an error after COMMIT.
#[tauri::command]
pub async fn db_import_table(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    request: ImportRequest,
    path: String,
    format: CsvFormat,
    run_id: String,
    on_progress: Channel<ImportProgress>,
) -> Result<ImportSummary, AppError> {
    let host = sessions.get(&session_id)?;
    refuse_write(host.read_only, || true)?;
    let (cancel, _armed, _registration) = sessions.register_tool_run(run_id, None);
    host.with_session(database, move |session| {
        Box::pin(async move {
            let progress = sender(on_progress);
            let summary = voltius_db::import_table(
                &mut **session,
                &request,
                std::path::Path::new(&path),
                &format,
                &cancel,
                progress,
            )
            .await?;
            Ok(summary)
        })
    })
    .await
}

#[tauri::command]
pub async fn db_tool_cancel(
    sessions: State<'_, DbSessions>,
    run_id: String,
) -> Result<(), AppError> {
    if let Some((host, database)) = sessions.cancel_tool_run(&run_id) {
        host.cancel(database.as_deref()).await?;
    }
    Ok(())
}

#[tauri::command]
pub async fn db_dump(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    request: DumpRequest,
    path: String,
    run_id: String,
    on_progress: Channel<DumpProgress>,
) -> Result<DumpSummary, AppError> {
    let host = sessions.get(&session_id)?;
    let (cancel, armed, _registration) =
        sessions.register_tool_run(run_id, Some((Arc::clone(&host), database.clone())));
    host.with_session(database, move |session| {
        Box::pin(async move {
            let _armed = Armed::new(armed);
            let out = BufWriter::new(File::create(&path)?);
            let progress = sender(on_progress);
            let dumped = voltius_db::dump(&mut **session, &request, out, &cancel, progress).await;
            if dumped.is_err() {
                let _ = std::fs::remove_file(&path);
            }
            Ok(dumped?)
        })
    })
    .await
}

#[tauri::command]
pub async fn db_restore_inspect(
    sessions: State<'_, DbSessions>,
    session_id: String,
    path: String,
) -> Result<RestorePreview, AppError> {
    let engine = sessions.get(&session_id)?.engine;
    blocking(move || voltius_db::inspect_script(engine, std::path::Path::new(&path))).await
}

// Cancel only sets the flag: a late session cancel around COMMIT would misreport the outcome.
#[tauri::command]
pub async fn db_restore(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    path: String,
    options: RestoreOptions,
    run_id: String,
    on_progress: Channel<RestoreProgress>,
) -> Result<RestoreSummary, AppError> {
    let host = sessions.get(&session_id)?;
    refuse_write(host.read_only, || true)?;
    let (cancel, _armed, _registration) = sessions.register_tool_run(run_id, None);
    let engine = host.engine;
    let script = blocking(move || RestoreScript::load(engine, std::path::Path::new(&path))).await?;
    host.with_session(database, move |session| {
        Box::pin(async move {
            let mut progress = sender(on_progress);
            let summary = session
                .restore_script(&script, &options, &cancel, &mut progress)
                .await?;
            Ok(summary)
        })
    })
    .await
}

#[tauri::command]
pub async fn db_apply_changes(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    target: EditTarget,
    changes: Vec<RowChange>,
    manual: Option<bool>,
) -> Result<TxState, AppError> {
    let host = sessions.get(&session_id)?;
    refuse_write(host.read_only, || true)?;
    let manual = manual.unwrap_or(false);
    host.with_session(database, move |session| {
        Box::pin(async move {
            session.apply_changes(&target, &changes, manual).await?;
            Ok(session.transaction())
        })
    })
    .await
}

#[tauri::command]
pub async fn db_end_transaction(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    commit: bool,
) -> Result<TxState, AppError> {
    let host = sessions.get(&session_id)?;
    refuse_write(host.read_only && commit, || true)?;
    host.with_session(database, move |session| {
        Box::pin(async move { Ok(session.end_transaction(commit).await?) })
    })
    .await
}

#[tauri::command]
pub async fn db_transaction_state(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
) -> Result<TxState, AppError> {
    sessions
        .get(&session_id)?
        .transaction_state(database.as_deref())
        .await
}

/// The statements `db_apply_changes` would run, values shown as literals.
#[tauri::command]
pub async fn db_preview_changes(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    target: EditTarget,
    changes: Vec<RowChange>,
) -> Result<Vec<String>, AppError> {
    let host = sessions.get(&session_id)?;
    host.with_session(database, move |session| {
        Box::pin(async move { Ok(session.preview_changes(&target, &changes).await?) })
    })
    .await
}

#[tauri::command]
pub async fn db_edit_source(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    sql: String,
) -> Result<Option<EditSource>, AppError> {
    let host = sessions.get(&session_id)?;
    host.with_session(database, move |session| {
        Box::pin(async move { Ok(session.edit_source(&sql).await?) })
    })
    .await
}

#[tauri::command]
pub async fn db_describe_table(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    table: TableRef,
) -> Result<TableDetails, AppError> {
    let host = sessions.get(&session_id)?;
    host.with_session(database, move |session| {
        Box::pin(async move { Ok(session.describe_table(&table).await?) })
    })
    .await
}

#[tauri::command]
pub async fn db_object_definition(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    object: ObjectRef,
) -> Result<String, AppError> {
    let host = sessions.get(&session_id)?;
    host.with_session(database, move |session| {
        Box::pin(async move { Ok(session.object_definition(&object).await?) })
    })
    .await
}

#[tauri::command]
pub async fn db_table_rows(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    request: RowsRequest,
) -> Result<RowsChunk, AppError> {
    let host = sessions.get(&session_id)?;
    host.with_session(database, move |session| {
        Box::pin(async move { Ok(session.table_rows(&request).await?) })
    })
    .await
}

#[tauri::command]
pub async fn db_table_count(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    table: TableRef,
    filter: Option<RowFilter>,
    exact: bool,
) -> Result<Option<u64>, AppError> {
    let host = sessions.get(&session_id)?;
    let filter = filter.unwrap_or_default();
    host.with_session(database, move |session| {
        Box::pin(async move { Ok(session.table_count(&table, &filter, exact).await?) })
    })
    .await
}

#[tauri::command]
pub async fn db_table_query_text(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    request: RowsRequest,
) -> Result<String, AppError> {
    let host = sessions.get(&session_id)?;
    host.with_session(database, move |session| {
        Box::pin(async move { Ok(session.table_query_text(&request).await?) })
    })
    .await
}

#[tauri::command]
pub async fn db_table_values(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    target: EditTarget,
    column: String,
    keys: Vec<RowValues>,
) -> Result<Vec<Option<Value>>, AppError> {
    let host = sessions.get(&session_id)?;
    host.with_session(database, move |session| {
        Box::pin(async move { Ok(session.table_values(&target, &column, &keys).await?) })
    })
    .await
}

#[tauri::command]
pub async fn db_cancel(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
) -> Result<(), AppError> {
    let host = sessions.get(&session_id)?;
    host.cancel(database.as_deref()).await
}

#[tauri::command]
pub async fn db_close(
    sessions: State<'_, DbSessions>,
    cancels: State<'_, ConnectCancels>,
    session_id: String,
) -> Result<(), AppError> {
    cancels.cancel(&session_id);
    let removed = sessions.entries().remove(&session_id);
    if let Some(host) = removed {
        host.close().await;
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
    use crate::port_forward::test_ssh::{serve_code_gate, served_key, CODE};
    use crate::ssh::auth_prompt::{answering, AuthPromptEvent};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    type Opened = Arc<std::sync::Mutex<Vec<Option<String>>>>;

    async fn echo_server() -> u16 {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let (mut read, mut write) = socket.split();
                    let _ = tokio::io::copy(&mut read, &mut write).await;
                });
            }
        });
        port
    }

    async fn assert_echoes(transport: Transport) {
        let Transport::Stream(mut stream) = transport else {
            panic!("a jump host must tunnel the database socket");
        };
        stream.write_all(b"ping").await.unwrap();
        let mut echoed = [0; 4];
        stream.read_exact(&mut echoed).await.unwrap();
        assert_eq!(&echoed, b"ping");
    }

    fn postgres_options(port: u16) -> DbOpenOptions {
        serde_json::from_value(serde_json::json!({
            "engine": "postgres",
            "host": "127.0.0.1",
            "port": port,
            "database": "shop",
            "username": "app",
        }))
        .unwrap()
    }

    fn jump_to(port: u16) -> JumpHostConnect {
        JumpHostConnect {
            host: "127.0.0.1".into(),
            port,
            username: "u".into(),
            password: Some("p".into()),
            private_key: None,
            passphrase: None,
        }
    }

    fn recording_opener() -> (Opener, Opened) {
        let opened = Opened::default();
        let record = Arc::clone(&opened);
        let open: Opener = Arc::new(move |options: ConnectOptions, transport: Transport| {
            record.lock().unwrap().push(options.database.clone());
            Box::pin(async move {
                if matches!(transport, Transport::Stream(_)) {
                    assert_echoes(transport).await;
                }
                let options = ConnectOptions {
                    engine: Engine::Sqlite,
                    sqlite_path: Some(":memory:".into()),
                    ..options
                };
                voltius_db::connect(options, Transport::Tcp).await
            })
        });
        (open, opened)
    }

    async fn direct_host() -> (DbHost, Opened) {
        let (open, opened) = recording_opener();
        let host = DbHost::start(
            postgres_options(0),
            Transport::Tcp,
            Redial::Direct,
            Vec::new(),
            open,
        )
        .await
        .unwrap();
        (host, opened)
    }

    struct Dialed {
        transport: Transport,
        redial: Redial,
        tunnel: Tunnel,
        asked: Arc<std::sync::Mutex<Vec<AuthPromptEvent>>>,
        _ask: AuthAsk,
        steps: Vec<String>,
    }

    async fn dial_through_code_gate(db_port: u16) -> Dialed {
        let jump_port = serve_code_gate().await;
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
        let (transport, redial, tunnel) = dial(
            &postgres_options(db_port),
            &[jump_to(jump_port)],
            HopRoute::default(),
            &known_hosts,
            &progress,
        )
        .await
        .unwrap();
        Dialed {
            transport,
            redial,
            tunnel,
            asked,
            _ask: ask,
            steps: steps.into_inner().unwrap(),
        }
    }

    #[tokio::test]
    async fn a_jump_host_code_is_asked_and_its_hops_reported() {
        let db_port = echo_server().await;
        let dialed = dial_through_code_gate(db_port).await;
        assert_echoes(dialed.transport).await;

        assert_eq!(dialed.tunnel.len(), 1);
        let asked = dialed.asked.lock().unwrap();
        assert_eq!(asked.len(), 1);
        assert_eq!(asked[0].hop.jump_index, Some(0));
        let jump_port = asked[0].hop.port;
        assert_eq!(
            dialed.steps,
            [
                format!("TcpConnected 127.0.0.1:{jump_port} (jump 1)"),
                format!("TcpConnected 127.0.0.1:{db_port}"),
            ]
        );
    }

    #[tokio::test]
    async fn a_second_database_reuses_the_jump_hosts() {
        let db_port = echo_server().await;
        let Dialed {
            transport,
            redial,
            tunnel,
            asked,
            _ask,
            ..
        } = dial_through_code_gate(db_port).await;
        let (open, opened) = recording_opener();
        let host = DbHost::start(postgres_options(db_port), transport, redial, tunnel, open)
            .await
            .unwrap();

        let first = host.conn(Some("other")).await.unwrap();
        let again = host.conn(Some("other")).await.unwrap();

        assert!(Arc::ptr_eq(&first, &again));
        assert_eq!(asked.lock().unwrap().len(), 1);
        assert_eq!(
            *opened.lock().unwrap(),
            [Some("shop".to_owned()), Some("other".to_owned())]
        );
    }

    #[tokio::test]
    async fn two_first_uses_of_a_database_share_one_connection() {
        let (host, opened) = direct_host().await;

        let (a, b) = tokio::join!(host.conn(Some("x")), host.conn(Some("x")));

        assert!(Arc::ptr_eq(&a.unwrap(), &b.unwrap()));
        assert_eq!(
            *opened.lock().unwrap(),
            [Some("shop".to_owned()), Some("x".to_owned())]
        );
    }

    #[tokio::test]
    async fn open_transactions_are_never_evicted() {
        let (host, opened) = direct_host().await;
        let begin = ExecOptions {
            origin: Origin::User { manual: false },
            ..ExecOptions::rows(10, 10)
        };
        for i in 0..MAX_DATABASE_CONNS {
            host.with_session(Some(format!("db{i}")), |session| {
                Box::pin(async move {
                    session
                        .execute("BEGIN", &begin, &mut voltius_db::Collected::default())
                        .await?;
                    Ok(())
                })
            })
            .await
            .unwrap();
        }

        host.conn(Some("extra")).await.unwrap();

        let conns = host.conns();
        let conns = conns.as_ref().unwrap();
        assert_eq!(conns.len(), 1 + MAX_DATABASE_CONNS + 1);
        for cell in conns.values() {
            assert!(cell.get().unwrap().session.try_lock().unwrap().is_some());
        }
        assert_eq!(opened.lock().unwrap().len(), 1 + MAX_DATABASE_CONNS + 1);
    }

    #[tokio::test]
    async fn state_is_read_from_the_cache_while_a_query_holds_the_session() {
        let (host, _) = direct_host().await;
        let begin = ExecOptions {
            origin: Origin::User { manual: false },
            ..ExecOptions::rows(10, 10)
        };
        host.with_session(Some("busy".into()), |session| {
            Box::pin(async move {
                session
                    .execute("BEGIN", &begin, &mut voltius_db::Collected::default())
                    .await?;
                Ok(())
            })
        })
        .await
        .unwrap();
        let conn = host.conn(Some("busy")).await.unwrap();
        let _running = conn.session.try_lock().unwrap();

        let state = host.transaction_state(Some("busy")).await.unwrap();

        assert!(state.open);
    }

    #[tokio::test]
    async fn state_of_an_unopened_database_opens_nothing() {
        let (host, opened) = direct_host().await;

        let state = host.transaction_state(Some("never")).await.unwrap();

        assert_eq!(state, TxState::default());
        assert_eq!(opened.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn closing_the_host_closes_every_database_connection() {
        let (host, opened) = direct_host().await;
        let own = host.conn(None).await.unwrap();
        let other = host.conn(Some("billing")).await.unwrap();

        host.close().await;

        assert!(own.session.lock().await.is_none());
        assert!(other.session.lock().await.is_none());
        assert!(host.conn(Some("hr")).await.is_err());
        assert_eq!(opened.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn past_the_cap_the_least_recently_used_idle_database_is_closed() {
        let (host, opened) = direct_host().await;
        let own = host.conn(None).await.unwrap();
        let busy = host.conn(Some("db0")).await.unwrap();
        for i in 1..MAX_DATABASE_CONNS {
            host.conn(Some(format!("db{i}").as_str())).await.unwrap();
        }
        host.conn(Some("db1")).await.unwrap();

        host.conn(Some("extra")).await.unwrap();
        host.conn(Some("db2")).await.unwrap();

        assert!(own.session.lock().await.is_some());
        assert!(busy.session.lock().await.is_some());
        let held = |name: &str| {
            host.conns()
                .as_ref()
                .unwrap()
                .contains_key(&Some(name.to_owned()))
        };
        assert!(held("db0") && held("db1") && held("db2") && held("extra"));
        assert!(!held("db3"));
        let opened = opened.lock().unwrap();
        assert_eq!(opened.len(), 1 + MAX_DATABASE_CONNS + 2);
        assert_eq!(opened.last().unwrap().as_deref(), Some("db2"));
    }

    #[tokio::test]
    async fn the_database_list_says_whether_cancel_closes_the_connection() {
        let (host, _) = direct_host().await;

        let listed = serde_json::to_value(host.databases().await).unwrap();

        assert_eq!(listed["cancelCloses"], false);
        assert_eq!(listed["complete"], true);
    }

    #[test]
    fn a_rerun_or_a_read_only_run_is_generated() {
        assert_eq!(run_origin(true, true), Origin::Generated);
        assert_eq!(run_origin(false, true), Origin::User { manual: true });
        assert_eq!(run_origin(false, false), Origin::User { manual: false });
    }

    #[test]
    fn the_host_database_by_name_is_its_own_connection() {
        assert_eq!(
            resolve_database(Some("shop"), None, Some("shop")).unwrap(),
            None
        );
        assert_eq!(resolve_database(Some("shop"), None, None).unwrap(), None);
    }

    #[test]
    fn a_database_outside_the_shown_list_is_refused() {
        let allowed = ["billing".to_owned()];
        let resolve = |name| resolve_database(Some("shop"), Some(&allowed[..]), Some(name));
        assert!(resolve("hr").is_err());
        assert_eq!(resolve("billing").unwrap().as_deref(), Some("billing"));
        assert_eq!(resolve("shop").unwrap(), None);
    }

    #[test]
    fn names_are_kept_exactly() {
        assert_eq!(
            resolve_database(None, None, Some("Mixed Case"))
                .unwrap()
                .as_deref(),
            Some("Mixed Case")
        );
    }

    #[test]
    fn the_list_keeps_the_default_and_honours_the_allow_list() {
        let listed = ["a", "shop", "b"].map(String::from).to_vec();
        let allowed = ["b".to_owned()];
        assert_eq!(
            visible_databases(listed.clone(), Some("shop"), Some(&allowed[..])),
            ["b", "shop"]
        );
        assert_eq!(
            visible_databases(listed, Some("zz"), None),
            ["a", "b", "shop", "zz"]
        );
    }

    #[test]
    fn a_read_only_profile_refuses_a_write_before_sending_it() {
        let err = refuse_write(true, || true).unwrap_err();
        assert_eq!(err.code(), Some(ErrorCode::DbReadOnly));
        assert!(refuse_write(true, || false).is_ok());
        assert!(refuse_write(false, || true).is_ok());
    }

    #[test]
    fn a_tool_run_flag_is_cancelled_by_id_and_dropped_with_its_registration() {
        let sessions = DbSessions::default();
        let (flag, _, registration) = sessions.register_tool_run("a".into(), None);
        let (other, _, _other_registration) = sessions.register_tool_run("b".into(), None);
        assert!(sessions.cancel_tool_run("a").is_none());
        assert!(sessions.cancel_tool_run("missing").is_none());
        assert!(flag.load(Ordering::SeqCst));
        assert!(!other.load(Ordering::SeqCst));
        drop(registration);
        assert!(!sessions.tool_runs().contains_key("a"));
        assert!(sessions.tool_runs().contains_key("b"));
    }

    #[tokio::test]
    async fn a_cancel_interrupts_the_connection_only_while_the_run_holds_it() {
        let (host, _) = direct_host().await;
        let sessions = DbSessions::default();
        let target = Some((Arc::new(host), None));
        let (flag, armed, _registration) = sessions.register_tool_run("d".into(), target);

        assert!(sessions.cancel_tool_run("d").is_none());
        assert!(flag.load(Ordering::SeqCst));

        let held = Armed::new(armed);
        assert!(sessions.cancel_tool_run("d").is_some());
        drop(held);
        assert!(sessions.cancel_tool_run("d").is_none());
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
