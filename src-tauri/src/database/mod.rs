pub mod pgpass;

use crate::connect_cancel::ConnectCancels;
use crate::docker::discover::{container_address, ContainerRef};
use crate::error::{AppError, ErrorCode};
use crate::knock::KnockSpec;
use crate::known_hosts::KnownHostsStore;
use crate::port_forward::tunnel::{is_unix_socket, open_target};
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
    ActivityNote, Canceller, Column, ConnectOptions, CopyPlan, CopyProgress, CopyRequest,
    CopySummary, CopyTarget, CsvFormat, CsvPreview, DataDiffProgress, DataDiffRequest,
    DataDiffSummary, DbError, DbErrorKind, DesignOutcome, DesignPlan, DumpProgress, DumpRequest,
    DumpSummary, EditSource, EditTarget, EndMode, EndOutcome, EndTarget, Engine, ExecOptions,
    ExecSummary, ExportDone, ExportFormat, Grant, ImportProgress, ImportRequest, ImportSummary,
    IncomingKey, ObjectRef, Origin, PrincipalChange, PrincipalId, PrincipalKind, RestoreOptions,
    RestorePreview, RestoreProgress, RestoreScript, RestoreSummary, ResultSink, Risk, RowChange,
    RowFilter, RowValues, RowsChunk, RowsRequest, SchemaDiff, SchemaSnapshot, SchemaTree,
    ServerActivity, ServerLock, ServerSession, Session, SnapshotProgress, TableDesign,
    TableDetails, TableRef, TlsMode, TlsOptions, Transport, TxState, UsersOverview, Value,
    WriteEffects,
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
type DbTarget = (Arc<DbHost>, Option<String>);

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
    pub client_cert_pem: Option<String>,
    #[serde(default)]
    pub client_key_pem: Option<String>,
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
    fn socket(&self) -> bool {
        self.container.is_none() && is_unix_socket(&self.host)
    }

    fn into_connect(self) -> ConnectOptions {
        // A Unix socket carries no TLS; PostgreSQL refuses the request there.
        let tls_mode = if self.socket() {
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
                client_cert_pem: self.client_cert_pem,
                client_key_pem: self.client_key_pem,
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
    backend_id: Option<i64>,
    used: AtomicU64,
    tx: std::sync::Mutex<TxState>,
}

impl DbConn {
    fn new(session: Box<dyn Session>) -> Arc<Self> {
        Arc::new(Self {
            canceller: session.canceller(),
            backend_id: session.backend_id(),
            session: Mutex::new(Some(session)),
            used: AtomicU64::new(0),
            tx: std::sync::Mutex::new(TxState::default()),
        })
    }

    fn tx(&self) -> TxState {
        *self.tx.lock().unwrap_or_else(|e| e.into_inner())
    }

    async fn run<T>(
        &self,
        mut waiting: impl FnMut(bool),
        f: impl for<'s> FnOnce(&'s mut Box<dyn Session>) -> BoxFuture<'s, Result<T, AppError>>,
    ) -> Result<T, AppError> {
        let mut slot = match self.session.try_lock() {
            Ok(slot) => slot,
            Err(_) => {
                waiting(true);
                let slot = self.session.lock().await;
                waiting(false);
                slot
            }
        };
        let result = match live(&mut slot) {
            Ok(session) => f(session).await,
            Err(e) => Err(e),
        };
        if let Some(session) = slot.as_ref() {
            *self.tx.lock().unwrap_or_else(|e| e.into_inner()) = session.transaction();
        }
        result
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

async fn again_if_lost<T, F: Future<Output = Result<T, AppError>>>(
    mut run: impl FnMut() -> F,
) -> Result<T, AppError> {
    let first = run().await;
    if lost(&first) {
        return run().await;
    }
    first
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
                let channel = open_target(last, target, *target_port, 0)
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
    // Outside `conns`: never evicted nor counted, and never behind a query tab's lock.
    monitor: std::sync::Mutex<Option<ConnCell>>,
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
            monitor: std::sync::Mutex::default(),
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

    fn monitor_slot(&self) -> std::sync::MutexGuard<'_, Option<ConnCell>> {
        self.monitor.lock().unwrap_or_else(|e| e.into_inner())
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
        let opened = |cell: &ConnCell| cell.get().is_some_and(|c| Arc::ptr_eq(c, conn));
        if let Some(conns) = self.conns().as_mut() {
            conns.retain(|_, cell| !opened(cell));
        }
        self.monitor_slot().take_if(|cell| opened(cell));
        conn.close().await;
    }

    // A lost transport or a closing cancel shuts the session's gate, so only a dead one fails the probe at once.
    async fn forget_if_closed(&self, conn: &Arc<DbConn>) {
        let closed = match conn.session.lock().await.as_mut() {
            Some(session) => session
                .databases()
                .await
                .is_err_and(|e| e.kind == DbErrorKind::Closed),
            None => true,
        };
        if closed {
            self.forget(conn).await;
        }
    }

    async fn with_session<T>(
        &self,
        database: Option<String>,
        f: impl for<'s> FnOnce(&'s mut Box<dyn Session>) -> BoxFuture<'s, Result<T, AppError>>,
    ) -> Result<T, AppError> {
        self.with_session_probing(database, false, f).await
    }

    // An armed cancel can close the gate under a Cancelled error, so a tool run probes any failure.
    async fn with_session_probing<T>(
        &self,
        database: Option<String>,
        probe: bool,
        f: impl for<'s> FnOnce(&'s mut Box<dyn Session>) -> BoxFuture<'s, Result<T, AppError>>,
    ) -> Result<T, AppError> {
        self.with_session_waiting(database, probe, |_| {}, f).await
    }

    /// `waiting` hears true while something else holds the connection, then false once it is ours.
    async fn with_session_waiting<T>(
        &self,
        database: Option<String>,
        probe: bool,
        waiting: impl FnMut(bool),
        f: impl for<'s> FnOnce(&'s mut Box<dyn Session>) -> BoxFuture<'s, Result<T, AppError>>,
    ) -> Result<T, AppError> {
        let conn = self.conn(database.as_deref()).await?;
        self.on_conn(conn, probe, waiting, f).await
    }

    async fn on_conn<T>(
        &self,
        conn: Arc<DbConn>,
        probe: bool,
        waiting: impl FnMut(bool),
        f: impl for<'s> FnOnce(&'s mut Box<dyn Session>) -> BoxFuture<'s, Result<T, AppError>>,
    ) -> Result<T, AppError> {
        let result = conn.run(waiting, f).await;
        if probe && result.is_err() {
            self.forget_if_closed(&conn).await;
        } else if lost(&result) {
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
        let (names, complete) = match again_if_lost(list).await {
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

    async fn monitor(&self) -> Result<Arc<DbConn>, AppError> {
        if self.conns().is_none() {
            return Err(session_closed());
        }
        let cell = Arc::clone(self.monitor_slot().get_or_insert_with(ConnCell::default));
        let opened = cell.get_or_try_init(|| Box::pin(self.open_conn(None)));
        let conn = Arc::clone(opened.await?);
        let held = matches!(&*self.monitor_slot(), Some(c) if Arc::ptr_eq(c, &cell));
        if held && self.conns().is_some() {
            return Ok(conn);
        }
        conn.close().await;
        Err(session_closed())
    }

    async fn with_monitor<T>(
        &self,
        f: impl for<'s> FnOnce(&'s mut Box<dyn Session>) -> BoxFuture<'s, Result<T, AppError>>,
    ) -> Result<T, AppError> {
        let conn = self.monitor().await?;
        self.on_conn(conn, false, |_| {}, f).await
    }

    fn workspace_ids(&self) -> Vec<i64> {
        let conns = self.conns();
        let cells = conns.iter().flat_map(|conns| conns.values());
        cells.filter_map(|cell| cell.get()?.backend_id).collect()
    }

    async fn server_activity(&self) -> Result<DbServerActivity, AppError> {
        let read = || {
            self.with_monitor(|session| {
                Box::pin(async move { Ok(session.server_activity().await?) })
            })
        };
        let activity = again_if_lost(read).await?;
        Ok(marked(activity, &self.workspace_ids()))
    }

    async fn change_principal(
        &self,
        database: Option<String>,
        change: PrincipalChange,
    ) -> Result<(), AppError> {
        refuse_write(self.read_only, || true)?;
        self.with_session(database, move |session| {
            Box::pin(async move { Ok(session.change_principal(&change).await?) })
        })
        .await
    }

    // The stale-id guard turns a repeat after a lost monitor connection into AlreadyEnded.
    async fn end_session(&self, target: EndTarget, mode: EndMode) -> Result<DbEnded, AppError> {
        refuse_write(self.read_only, || true)?;
        let end = || {
            let target = target.clone();
            self.with_monitor(move |session| {
                Box::pin(async move { Ok(session.end_session(&target, mode).await?) })
            })
        };
        let outcome = again_if_lost(end).await?;
        let workspace = match (outcome, mode) {
            (EndOutcome::Done, EndMode::Terminate) => self.forget_backend(target.id).await,
            _ => None,
        };
        Ok(DbEnded { outcome, workspace })
    }

    async fn forget_backend(&self, id: i64) -> Option<EndedWorkspace> {
        let found = self.conns().as_ref()?.iter().find_map(|(key, cell)| {
            let conn = cell.get().filter(|conn| conn.backend_id == Some(id))?;
            Some((key.clone(), Arc::clone(conn)))
        });
        let (database, conn) = found?;
        self.forget(&conn).await;
        Some(EndedWorkspace { database })
    }

    async fn close_monitor(&self) {
        let cell = self.monitor_slot().take();
        if let Some(conn) = cell.as_ref().and_then(|cell| cell.get()) {
            conn.close().await;
        }
    }

    async fn close(&self) {
        let conns = self.conns().take();
        for (_, cell) in conns.into_iter().flatten() {
            if let Some(conn) = cell.get() {
                conn.close().await;
            }
        }
        self.close_monitor().await;
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OwnSession {
    Monitor,
    Workspace,
}

#[derive(Serialize)]
pub struct DbServerSession {
    #[serde(flatten)]
    session: ServerSession,
    own: Option<OwnSession>,
}

#[derive(Serialize)]
pub struct DbServerActivity {
    sessions: Vec<DbServerSession>,
    locks: Vec<ServerLock>,
    notes: Vec<ActivityNote>,
}

/// `database` is the pool key of the query tabs' connection that ended: None is the host's own.
#[derive(Debug, PartialEq, Serialize)]
pub struct EndedWorkspace {
    database: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct DbEnded {
    outcome: EndOutcome,
    workspace: Option<EndedWorkspace>,
}

fn marked(activity: ServerActivity, workspace: &[i64]) -> DbServerActivity {
    let own = |session: &ServerSession| {
        if session.current {
            Some(OwnSession::Monitor)
        } else if workspace.contains(&session.id) {
            Some(OwnSession::Workspace)
        } else {
            None
        }
    };
    let sessions = activity.sessions.into_iter();
    DbServerActivity {
        sessions: sessions
            .map(|session| DbServerSession {
                own: own(&session),
                session,
            })
            .collect(),
        locks: activity.locks,
        notes: activity.notes,
    }
}

#[derive(Default)]
pub struct DbSessions {
    entries: std::sync::Mutex<HashMap<String, Arc<DbHost>>>,
    tool_runs: std::sync::Mutex<HashMap<String, ToolRun>>,
}

struct ToolRun {
    flag: Arc<AtomicBool>,
    targets: Vec<RunTarget>,
}

/// A connection a run's cancel interrupts while `armed`, which an `Armed` sets only while the run holds it.
#[derive(Clone)]
struct RunTarget {
    target: DbTarget,
    armed: Arc<AtomicBool>,
}

impl RunTarget {
    fn new(target: DbTarget) -> Self {
        Self {
            target,
            armed: Arc::new(AtomicBool::new(false)),
        }
    }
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

    fn register_tool_run<const N: usize>(
        &self,
        id: String,
        targets: [DbTarget; N],
    ) -> (Arc<AtomicBool>, [RunTarget; N], ToolRunRegistration<'_>) {
        let flag = Arc::new(AtomicBool::new(false));
        let targets = targets.map(RunTarget::new);
        let run = ToolRun {
            flag: Arc::clone(&flag),
            targets: Vec::from(targets.clone()),
        };
        self.tool_runs().insert(id.clone(), run);
        (flag, targets, ToolRunRegistration { sessions: self, id })
    }

    // Cancels only set the flag: a late session cancel around COMMIT would misreport the outcome.
    fn write_run(
        &self,
        session_id: &str,
        run_id: String,
    ) -> Result<(Arc<DbHost>, Arc<AtomicBool>, ToolRunRegistration<'_>), AppError> {
        let host = self.get(session_id)?;
        refuse_write(host.read_only, || true)?;
        let (cancel, [], registration) = self.register_tool_run(run_id, []);
        Ok((host, cancel, registration))
    }

    // A cancel racing the run's end can still hit the next query.
    fn cancel_tool_run(&self, id: &str) -> Vec<DbTarget> {
        let runs = self.tool_runs();
        let Some(run) = runs.get(id) else {
            return Vec::new();
        };
        run.flag.store(true, Ordering::SeqCst);
        let armed = run.targets.iter();
        let armed = armed.filter(|held| held.armed.load(Ordering::SeqCst));
        armed.map(|held| held.target.clone()).collect()
    }

    /// `same_scope`: both sides read the same schema, so one database can't be both.
    fn endpoints(
        &self,
        source: &Endpoint,
        target: &Endpoint,
        same_scope: bool,
    ) -> Result<[DbTarget; 2], AppError> {
        let resolve = |endpoint: &Endpoint| -> Result<DbTarget, AppError> {
            let host = self.get(&endpoint.session_id)?;
            let database = host.key(endpoint.database.as_deref())?;
            Ok((host, database))
        };
        let (source, target) = (resolve(source)?, resolve(target)?);
        if same_scope && Arc::ptr_eq(&source.0, &target.0) && source.1 == target.1 {
            return Err(same_database());
        }
        Ok([source, target])
    }

    /// The schema a comparison reads on this endpoint: the picked one, else the engine's default.
    fn scope(&self, endpoint: &Endpoint, schema: &Option<String>) -> Option<String> {
        let engine = self.get(&endpoint.session_id).ok().map(|host| host.engine);
        let fallback = engine.and_then(voltius_db::default_schema);
        schema.as_deref().or(fallback).map(str::to_owned)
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

/// libpq names the socket's directory; the server listens on `.s.PGSQL.<port>` inside it.
pub(crate) fn socket_file(engine: Engine, path: &str, port: u16) -> String {
    let file = path.rsplit('/').next().unwrap_or_default();
    if matches!(engine, Engine::Postgres) && !file.starts_with(".s.PGSQL.") {
        format!("{}/.s.PGSQL.{port}", path.trim_end_matches('/'))
    } else {
        path.to_string()
    }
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
    let socket = options.socket();
    if socket && matches!(options.engine, Engine::Mssql) {
        return Err("SQL Server does not listen on a Unix socket".into());
    }
    let step = progress.step;
    progress.knocking(&route);
    if jumps.is_empty() {
        if options.container.is_some() || socket {
            let target = if socket { "socket" } else { "container" };
            return Err(format!("A {target} target needs the host it runs on as jump host").into());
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
            let at = container_address(Arc::clone(&last), container).await?;
            let detail = format!("{} → {}:{}", at.name, at.ip, container.port);
            (at.ip, container.port, (SshStep::ResolvingContainer, detail))
        }
        None if socket => {
            let path = socket_file(options.engine, &options.host, options.port);
            (path.clone(), options.port, (SshStep::OpeningSocket, path))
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
    explain: Option<bool>,
    on_event: Channel<DbEvent>,
) -> Result<TxState, AppError> {
    let host = sessions.get(&session_id)?;
    let read_only = read_only.unwrap_or(false);
    let explain = explain.unwrap_or(false);
    let forced = host.read_only || read_only;
    refuse_write(!explain && forced, || {
        !voltius_db::is_read_only_statement(host.engine, &sql)
    })?;
    let origin = run_origin(
        forced || generated.unwrap_or(false),
        manual.unwrap_or(false),
    );
    let opts = ExecOptions {
        read_only,
        origin,
        explain,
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
) -> Result<ExportDone, AppError> {
    let host = sessions.get(&session_id)?;
    host.with_session(database, move |session| {
        Box::pin(async move {
            let out = BufWriter::new(File::create(&path)?);
            let progress = sender(on_progress);
            let exported =
                voltius_db::export_table(&mut **session, &table, format, out, progress).await;
            removed_if_failed(Some(path.as_str()), exported)
        })
    })
    .await
}

#[tauri::command]
pub async fn db_export_results(
    engine: Engine,
    title: String,
    columns: Vec<Column>,
    rows: Vec<Vec<Value>>,
    format: ExportFormat,
    path: String,
) -> Result<ExportDone, AppError> {
    let target = path.clone();
    let exported = blocking(move || {
        let out = BufWriter::new(File::create(&target)?);
        voltius_db::export_values(out, format, engine, &title, columns, rows)
    })
    .await;
    removed_if_failed(Some(path.as_str()), exported)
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

fn removed_if_failed<T, E>(path: Option<&str>, result: Result<T, E>) -> Result<T, AppError>
where
    AppError: From<E>,
{
    if let (Err(_), Some(path)) = (&result, path) {
        let _ = std::fs::remove_file(path);
    }
    Ok(result?)
}

#[tauri::command]
pub async fn db_import_inspect(path: String, format: CsvFormat) -> Result<CsvPreview, AppError> {
    blocking(move || voltius_db::inspect(std::path::Path::new(&path), &format)).await
}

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
    let (host, cancel, _registration) = sessions.write_run(&session_id, run_id)?;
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
    for (host, database) in sessions.cancel_tool_run(&run_id) {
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
    let (cancel, [run], _registration) =
        sessions.register_tool_run(run_id, [(Arc::clone(&host), database.clone())]);
    host.with_session_probing(database, true, move |session| {
        Box::pin(async move {
            let _armed = Armed::new(run.armed);
            let out = BufWriter::new(File::create(&path)?);
            let progress = sender(on_progress);
            let dumped = voltius_db::dump(&mut **session, &request, out, &cancel, progress).await;
            removed_if_failed(Some(path.as_str()), dumped)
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
    let (host, cancel, _registration) = sessions.write_run(&session_id, run_id)?;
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Endpoint {
    session_id: String,
    #[serde(default)]
    database: Option<String>,
}

fn same_database() -> AppError {
    "Choose a different database to compare with".into()
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DiffSide {
    Source,
    Target,
}

impl DiffSide {
    fn name(self) -> &'static str {
        match self {
            Self::Source => "source",
            Self::Target => "target",
        }
    }

    fn tagged(self, e: AppError) -> AppError {
        e.with_param("side", self.name())
    }
}

/// `waiting`: the side's connection is busy with something else, so the run waits for it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffProgress<P> {
    side: DiffSide,
    waiting: bool,
    #[serde(flatten)]
    progress: Option<P>,
}

fn emitter<P: Serialize + Send + 'static>(
    channel: &Channel<DiffProgress<P>>,
    side: DiffSide,
) -> impl FnMut(bool, Option<P>) + Send + 'static {
    let mut send = sender(channel.clone());
    move |waiting, progress| {
        send(DiffProgress {
            side,
            waiting,
            progress,
        })
    }
}

/// A side's progress, as the run's own steps report it.
fn reporter<P: Serialize + Send + 'static>(
    channel: &Channel<DiffProgress<P>>,
    side: DiffSide,
) -> impl FnMut(P) + Send + 'static {
    let mut emit = emitter(channel, side);
    move |progress| emit(false, Some(progress))
}

/// One side's turn: only its connection is held and armed, and its failures name the side.
async fn on_side<T: 'static, P: Serialize + Send + 'static>(
    run: &RunTarget,
    side: DiffSide,
    channel: &Channel<DiffProgress<P>>,
    f: impl for<'s> FnOnce(&'s mut Box<dyn Session>) -> BoxFuture<'s, Result<T, AppError>>,
) -> Result<T, AppError> {
    let (host, database) = &run.target;
    let armed = Arc::clone(&run.armed);
    let mut emit = emitter(channel, side);
    let waiting = move |waiting| emit(waiting, None);
    let held = host.with_session_waiting(database.clone(), true, waiting, move |session| {
        let armed = Armed::new(armed);
        let ran = f(session);
        Box::pin(async move {
            let _armed = armed;
            ran.await
        })
    });
    held.await.map_err(|e| side.tagged(e))
}

fn read_snapshot<'s>(
    session: &'s mut Box<dyn Session>,
    schema: Option<String>,
    cancel: Arc<AtomicBool>,
    progress: impl FnMut(SnapshotProgress) + Send + 's,
) -> BoxFuture<'s, Result<SchemaSnapshot, AppError>> {
    Box::pin(async move {
        let snapshot = voltius_db::snapshot(&mut **session, schema.as_deref(), &cancel, progress);
        Ok(snapshot.await?)
    })
}

async fn snapshot_side(
    run: &RunTarget,
    side: DiffSide,
    schema: Option<String>,
    cancel: &Arc<AtomicBool>,
    channel: &Channel<DiffProgress<SnapshotProgress>>,
) -> Result<SchemaSnapshot, AppError> {
    let cancel = Arc::clone(cancel);
    let progress = reporter(channel, side);
    on_side(run, side, channel, move |session| {
        read_snapshot(session, schema, cancel, progress)
    })
    .await
}

#[tauri::command]
pub async fn db_schema_snapshot(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    schema: Option<String>,
    run_id: String,
    on_progress: Channel<SnapshotProgress>,
) -> Result<SchemaSnapshot, AppError> {
    let host = sessions.get(&session_id)?;
    let (cancel, [run], _registration) =
        sessions.register_tool_run(run_id, [(Arc::clone(&host), database.clone())]);
    host.with_session_probing(database, true, move |session| {
        let armed = Armed::new(run.armed);
        let read = read_snapshot(session, schema, cancel, sender(on_progress));
        Box::pin(async move {
            let _armed = armed;
            read.await
        })
    })
    .await
}

/// The source is the wanted state; one side is read, then the other, never both locked at once.
#[tauri::command]
pub async fn db_schema_diff(
    sessions: State<'_, DbSessions>,
    source: Endpoint,
    target: Endpoint,
    source_schema: Option<String>,
    target_schema: Option<String>,
    run_id: String,
    on_progress: Channel<DiffProgress<SnapshotProgress>>,
) -> Result<SchemaDiff, AppError> {
    let same = sessions.scope(&source, &source_schema) == sessions.scope(&target, &target_schema);
    let sides = sessions.endpoints(&source, &target, same)?;
    let (cancel, [source, target], _registration) = sessions.register_tool_run(run_id, sides);
    let progress = &on_progress;
    let wanted = snapshot_side(&source, DiffSide::Source, source_schema, &cancel, progress).await?;
    let current =
        snapshot_side(&target, DiffSide::Target, target_schema, &cancel, progress).await?;
    blocking(move || Ok(voltius_db::compare(&wanted, &current))).await
}

#[tauri::command]
pub async fn db_schema_diff_script(diff: SchemaDiff, picked: Vec<usize>) -> String {
    diff.script(&picked)
}

/// Where a data comparison's alignment script waits for Save or Open; swept at startup.
pub const DIFF_SCRIPTS: &str = "voltius-diff";
const DIFF_SCRIPT_NAME: &str = "data-diff.sql";

#[tauri::command]
pub fn db_diff_script_path(app: AppHandle, run_id: String) -> Result<String, String> {
    let path = crate::scratch::transfer_file(&app, DIFF_SCRIPTS, &run_id, DIFF_SCRIPT_NAME)?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn db_diff_script_clear(app: AppHandle, run_id: String) -> Result<(), String> {
    crate::scratch::remove_transfer_dir(&app, DIFF_SCRIPTS, &run_id)
}

/// `path` gets the statements that make the target's rows match the source's, when the engines
/// allow them. The target is described, the source spooled, then the target merged against it.
#[tauri::command]
pub async fn db_data_diff(
    sessions: State<'_, DbSessions>,
    source: Endpoint,
    target: Endpoint,
    request: DataDiffRequest,
    path: Option<String>,
    run_id: String,
    on_progress: Channel<DiffProgress<DataDiffProgress>>,
) -> Result<DataDiffSummary, AppError> {
    let same = request.source.schema == request.target.schema;
    let sides = sessions.endpoints(&source, &target, same)?;
    let (cancel, [source, target], _registration) = sessions.register_tool_run(run_id, sides);
    let engines = (source.target.0.engine, target.target.0.engine);
    let path = path.filter(|_| voltius_db::no_sql_reason(engines.0, engines.1).is_none());
    let progress = &on_progress;
    let (req, flag) = (request.clone(), Arc::clone(&cancel));
    let found = on_side(&target, DiffSide::Target, progress, move |session| {
        Box::pin(async move {
            let found = voltius_db::data_diff_target(&mut **session, &req, &flag).await;
            Ok(found?)
        })
    })
    .await?;
    let (req, flag) = (request, Arc::clone(&cancel));
    let spooled = on_side(&source, DiffSide::Source, progress, move |session| {
        Box::pin(async move {
            let spooled = voltius_db::data_diff_source(&mut **session, &req, found, &flag).await;
            Ok(spooled?)
        })
    })
    .await?;
    let report = reporter(progress, DiffSide::Target);
    on_side(&target, DiffSide::Target, progress, move |session| {
        Box::pin(async move {
            let out = path.as_ref().map(File::create).transpose()?;
            let out = out.map(BufWriter::new);
            let compared =
                voltius_db::data_diff_merge(&mut **session, spooled, out, &cancel, report).await;
            let summary = removed_if_failed(path.as_deref(), compared)?;
            if let (None, Some(path)) = (summary.script_bytes, &path) {
                let _ = std::fs::remove_file(path);
            }
            Ok(summary)
        })
    })
    .await
}

#[derive(Clone, Copy)]
struct CopyEnds {
    from: Engine,
    to: Engine,
    same_database: bool,
}

impl CopyEnds {
    fn of((source, source_db): &DbTarget, (target, target_db): &DbTarget) -> Self {
        Self {
            from: source.engine,
            to: target.engine,
            same_database: Arc::ptr_eq(source, target) && source_db == target_db,
        }
    }

    fn plan(
        self,
        source: &TableDetails,
        target: Option<&CopyTarget>,
        req: &CopyRequest,
    ) -> CopyPlan {
        voltius_db::plan_copy(self.from, source, self.to, target, req, self.same_database)
    }
}

async fn existing_table(
    run: &RunTarget,
    table: TableRef,
    cancel: Arc<AtomicBool>,
    channel: &Channel<DiffProgress<CopyProgress>>,
) -> Result<Option<CopyTarget>, AppError> {
    on_side(run, DiffSide::Target, channel, move |session| {
        Box::pin(async move {
            let found = voltius_db::copy_target(&mut **session, &table, &cancel).await;
            Ok(found?)
        })
    })
    .await
}

async fn copy_plan(
    sessions: &DbSessions,
    source: &Endpoint,
    target: &Endpoint,
    req: CopyRequest,
    channel: &Channel<DiffProgress<CopyProgress>>,
) -> Result<CopyPlan, AppError> {
    let [source, target] = sessions.endpoints(source, target, false)?;
    let ends = CopyEnds::of(&source, &target);
    let (source, target) = (RunTarget::new(source), RunTarget::new(target));
    let table = req.source.clone();
    let details = on_side(&source, DiffSide::Source, channel, move |session| {
        Box::pin(async move { Ok(session.describe_table(&table).await?) })
    })
    .await?;
    let cancel = Arc::new(AtomicBool::new(false));
    let existing = existing_table(&target, req.target.clone(), cancel, channel).await?;
    Ok(ends.plan(&details, existing.as_ref(), &req))
}

/// Reads the source table, then the target's if it exists, one side at a time.
#[tauri::command]
pub async fn db_copy_plan(
    sessions: State<'_, DbSessions>,
    source: Endpoint,
    target: Endpoint,
    request: CopyRequest,
    on_progress: Channel<DiffProgress<CopyProgress>>,
) -> Result<CopyPlan, AppError> {
    Box::pin(copy_plan(
        &sessions,
        &source,
        &target,
        request,
        &on_progress,
    ))
    .await
}

/// What writing to `table` reaches beyond its rows, for a confirmation to name.
#[tauri::command]
pub async fn db_write_effects(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    table: TableRef,
) -> Result<WriteEffects, AppError> {
    let host = sessions.get(&session_id)?;
    host.with_session(database, move |session| {
        Box::pin(async move {
            let cancel = AtomicBool::new(false);
            let effects = voltius_db::write_effects(&mut **session, &table, &cancel).await;
            Ok(effects?)
        })
    })
    .await
}

fn unchanged(read: &CopyPlan, now: &CopyPlan) -> Result<(), AppError> {
    let read_columns = read.columns.iter().map(|c| &c.source);
    if read_columns.eq(now.columns.iter().map(|c| &c.source)) {
        return Ok(());
    }
    Err("The target table changed while the copy read the source: nothing was written".into())
}

async fn copy_table(
    sessions: &DbSessions,
    source: &Endpoint,
    target: &Endpoint,
    request: CopyRequest,
    run_id: String,
    progress: &Channel<DiffProgress<CopyProgress>>,
) -> Result<CopySummary, AppError> {
    let [source, target] = sessions.endpoints(source, target, false)?;
    refuse_write(target.0.read_only, || true)?;
    let ends = CopyEnds::of(&source, &target);
    let (cancel, [source], _registration) = sessions.register_tool_run(run_id, [source]);
    // Left out of the run: a session cancel around COMMIT would misreport the outcome.
    let target = RunTarget::new(target);
    let table = request.target.clone();
    let existing = existing_table(&target, table, Arc::clone(&cancel), progress).await?;
    let (req, flag) = (request.clone(), Arc::clone(&cancel));
    let report = reporter(progress, DiffSide::Source);
    let (details, read, spool) = on_side(&source, DiffSide::Source, progress, move |session| {
        Box::pin(async move {
            let details = session.describe_table(&req.source).await?;
            let plan = ends.plan(&details, existing.as_ref(), &req);
            let spool = voltius_db::copy_source(&mut **session, &plan, &req, &flag, report);
            let spool = spool.await?;
            Ok((details, plan, spool))
        })
    })
    .await?;
    let report = reporter(progress, DiffSide::Target);
    on_side(&target, DiffSide::Target, progress, move |session| {
        Box::pin(async move {
            let found = voltius_db::copy_target(&mut **session, &request.target, &cancel).await;
            let req = CopyRequest {
                mode: Some(read.mode),
                ..request
            };
            let plan = ends.plan(&details, found?.as_ref(), &req);
            unchanged(&read, &plan)?;
            let copied = voltius_db::copy_into(&mut **session, spool, &plan, &req, &cancel, report);
            Ok(copied.await?)
        })
    })
    .await
}

/// Spools the source, then plans the target again and writes it in one transaction. Only the flag
/// stops the write, between batches, so its rollback and cleanup always run.
#[tauri::command]
pub async fn db_copy_table(
    sessions: State<'_, DbSessions>,
    source: Endpoint,
    target: Endpoint,
    request: CopyRequest,
    run_id: String,
    on_progress: Channel<DiffProgress<CopyProgress>>,
) -> Result<CopySummary, AppError> {
    Box::pin(copy_table(
        &sessions,
        &source,
        &target,
        request,
        run_id,
        &on_progress,
    ))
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
pub async fn db_table_references(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    table: TableRef,
) -> Result<Vec<IncomingKey>, AppError> {
    let host = sessions.get(&session_id)?;
    let cancel = AtomicBool::new(false);
    host.with_session(database, move |session| {
        Box::pin(
            async move { Ok(voltius_db::incoming_keys(&mut **session, &table, &cancel).await?) },
        )
    })
    .await
}

#[tauri::command]
pub async fn db_design_plan(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    design: TableDesign,
) -> Result<DesignPlan, AppError> {
    let host = sessions.get(&session_id)?;
    let cancel = AtomicBool::new(false);
    host.with_session(database, move |session| {
        Box::pin(
            async move { Ok(voltius_db::design_plan(&mut **session, &design, &cancel).await?) },
        )
    })
    .await
}

#[tauri::command]
pub async fn db_design_apply(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    design: TableDesign,
    statements: Vec<String>,
    run_id: String,
) -> Result<DesignOutcome, AppError> {
    let (host, cancel, _registration) = sessions.write_run(&session_id, run_id)?;
    host.with_session(database, move |session| {
        Box::pin(async move {
            let outcome = voltius_db::design_apply(&mut **session, &design, &statements, &cancel);
            Ok(outcome.await?)
        })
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
pub async fn db_server_activity(
    sessions: State<'_, DbSessions>,
    session_id: String,
) -> Result<DbServerActivity, AppError> {
    let host = sessions.get(&session_id)?;
    host.server_activity().await
}

#[tauri::command]
pub async fn db_end_session(
    sessions: State<'_, DbSessions>,
    session_id: String,
    target: EndTarget,
    mode: EndMode,
) -> Result<DbEnded, AppError> {
    let host = sessions.get(&session_id)?;
    host.end_session(target, mode).await
}

#[tauri::command]
pub async fn db_users(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
) -> Result<UsersOverview, AppError> {
    let host = sessions.get(&session_id)?;
    host.with_session(database, |session| {
        Box::pin(async move { Ok(session.principals().await?) })
    })
    .await
}

#[tauri::command]
pub async fn db_user_grants(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    principal: PrincipalId,
    kind: PrincipalKind,
) -> Result<Vec<Grant>, AppError> {
    let host = sessions.get(&session_id)?;
    host.with_session(database, move |session| {
        Box::pin(async move { Ok(session.principal_grants(&principal, kind).await?) })
    })
    .await
}

#[tauri::command]
pub async fn db_user_statements(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    change: PrincipalChange,
) -> Result<Vec<String>, AppError> {
    let host = sessions.get(&session_id)?;
    host.with_session(database, move |session| {
        Box::pin(async move { Ok(session.principal_statements(&change).await?) })
    })
    .await
}

#[tauri::command]
pub async fn db_user_change(
    sessions: State<'_, DbSessions>,
    session_id: String,
    database: Option<String>,
    change: PrincipalChange,
) -> Result<(), AppError> {
    let host = sessions.get(&session_id)?;
    host.change_principal(database, change).await
}

#[tauri::command]
pub async fn db_monitor_close(
    sessions: State<'_, DbSessions>,
    session_id: String,
) -> Result<(), AppError> {
    if let Ok(host) = sessions.get(&session_id) {
        host.close_monitor().await;
    }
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

#[derive(Serialize)]
pub struct DbStatement {
    range: [usize; 2],
    risks: Vec<Risk>,
}

#[tauri::command]
pub async fn db_split(engine: Engine, sql: String) -> Vec<DbStatement> {
    let (ranges, risks): (Vec<_>, Vec<_>) = voltius_db::split_with_risks(engine, &sql)
        .into_iter()
        .unzip();
    utf16_ranges(&sql, &ranges)
        .into_iter()
        .zip(risks)
        .map(|(range, risks)| DbStatement { range, risks })
        .collect()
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

    #[tokio::test]
    async fn a_socket_target_opens_streamlocal_on_the_last_hop() {
        use crate::port_forward::test_ssh::{serve_one, Recorder};
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let jump_port = serve_one(Default::default(), Recorder(Arc::clone(&seen))).await;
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

        let (transport, redial, tunnel) = dial(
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
        let mut answer = [0; 2];
        stream.read_exact(&mut answer).await.unwrap();

        assert_eq!(&answer, b"OK");
        assert_eq!(tunnel.len(), 1);

        // Every further database on the host goes through the same socket.
        let (again, _) = redial
            .dial(&options.host, options.port, &options.username)
            .await
            .unwrap();
        assert!(matches!(again, Transport::Stream(_)));
        assert_eq!(
            *seen.lock().unwrap(),
            [
                "streamlocal /run/mysqld/mysqld.sock",
                "streamlocal /run/mysqld/mysqld.sock"
            ]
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
    fn a_postgres_socket_directory_opens_its_port_file() {
        let pg = |path| socket_file(Engine::Postgres, path, 5433);
        let file = "/var/run/postgresql/.s.PGSQL.5433";
        assert_eq!(pg("/var/run/postgresql"), file);
        assert_eq!(pg("/var/run/postgresql/"), file);
        assert_eq!(pg("/tmp/.s.PGSQL.5432"), "/tmp/.s.PGSQL.5432");
        let mariadb = socket_file(Engine::Mariadb, "/run/mysqld/mysqld.sock", 3306);
        assert_eq!(mariadb, "/run/mysqld/mysqld.sock");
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
    fn a_tool_run_flag_is_cancelled_by_id_and_dropped_with_its_registration() {
        let sessions = DbSessions::default();
        let (flag, [], registration) = sessions.register_tool_run("a".into(), []);
        let (other, [], _other_registration) = sessions.register_tool_run("b".into(), []);
        assert!(sessions.cancel_tool_run("a").is_empty());
        assert!(sessions.cancel_tool_run("missing").is_empty());
        assert!(flag.load(Ordering::SeqCst));
        assert!(!other.load(Ordering::SeqCst));
        drop(registration);
        assert!(!sessions.tool_runs().contains_key("a"));
        assert!(sessions.tool_runs().contains_key("b"));
    }

    #[tokio::test]
    async fn a_cancel_interrupts_each_connection_only_while_the_run_holds_it() {
        let host = Arc::new(direct_host().await.0);
        let sessions = DbSessions::default();
        let targets = [(Arc::clone(&host), None), (host, Some("other".to_owned()))];
        let (flag, [source, target], _registration) =
            sessions.register_tool_run("d".into(), targets);
        let interrupted = || -> Vec<String> {
            let killed = sessions.cancel_tool_run("d").into_iter();
            killed
                .map(|(_, database)| database.unwrap_or_default())
                .collect()
        };

        assert!(interrupted().is_empty());
        assert!(flag.load(Ordering::SeqCst));

        let source = Armed::new(source.armed);
        assert_eq!(interrupted(), [""]);
        let target = Armed::new(target.armed);
        assert_eq!(interrupted(), ["", "other"]);
        drop(source);
        assert_eq!(interrupted(), ["other"]);
        drop(target);
        assert!(interrupted().is_empty());
    }

    async fn sessions_with_one_host() -> (DbSessions, Arc<DbHost>) {
        let host = Arc::new(direct_host().await.0);
        (sessions_with(&[("s", &host)]), host)
    }

    fn endpoint(session_id: &str, database: Option<&str>) -> Endpoint {
        serde_json::from_value(serde_json::json!({
            "sessionId": session_id, "database": database,
        }))
        .unwrap()
    }

    #[tokio::test]
    async fn one_database_is_compared_with_itself_only_across_schemas() {
        let (sessions, host) = sessions_with_one_host().await;
        let default = host.default.clone().unwrap();
        let same = |a: Option<&str>, b: Option<&str>, scope: bool| {
            let compared = sessions.endpoints(&endpoint("s", a), &endpoint("s", b), scope);
            compared.err().map(|e| e.to_string())
        };
        let refused = Some("Choose a different database to compare with".to_owned());
        assert_eq!(same(None, None, true), refused);
        assert_eq!(same(None, Some(default.as_str()), true), refused);
        assert_eq!(same(Some("other"), Some("other"), true), refused);
        assert_eq!(same(None, Some("other"), true), None);
        assert_eq!(same(None, None, false), None);

        let [source, target] = sessions
            .endpoints(
                &endpoint("s", Some(default.as_str())),
                &endpoint("s", Some("other")),
                true,
            )
            .unwrap();
        assert_eq!((source.1, target.1), (None, Some("other".to_owned())));
        let missing = sessions.endpoints(&endpoint("s", None), &endpoint("gone", None), false);
        assert!(missing.is_err());

        let scope = |schema: Option<&str>| {
            let schema = schema.map(str::to_owned);
            sessions.scope(&endpoint("s", None), &schema)
        };
        assert_eq!(scope(None).as_deref(), Some("public"));
        assert_eq!(scope(None), scope(Some("public")));
        assert_ne!(scope(None), scope(Some("app")));
    }

    fn recording_progress<P>() -> (
        Channel<DiffProgress<P>>,
        tokio::sync::mpsc::UnboundedReceiver<serde_json::Value>,
    ) {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                let _ = tx.send(serde_json::from_str(&json).unwrap());
            }
            Ok(())
        });
        (channel, rx)
    }

    #[tokio::test]
    async fn each_side_is_held_and_armed_alone_and_a_busy_one_is_waited_for() {
        let (sessions, host) = sessions_with_one_host().await;
        let sides = sessions.endpoints(&endpoint("s", None), &endpoint("s", Some("x")), true);
        let (_, [source, target], _registration) =
            sessions.register_tool_run("d".into(), sides.unwrap());
        let (channel, mut events) = recording_progress::<SnapshotProgress>();
        let other = host.conn(Some("x")).await.unwrap();

        let (watched, flags) = (
            Arc::clone(&other),
            [&source, &target].map(|r| Arc::clone(&r.armed)),
        );
        let during = on_side(&source, DiffSide::Source, &channel, move |_| {
            Box::pin(async move {
                let armed = flags.map(|flag| flag.load(Ordering::SeqCst));
                Ok((watched.session.try_lock().is_ok(), armed))
            })
        });
        assert_eq!(during.await.unwrap(), (true, [true, false]));
        assert!(!source.armed.load(Ordering::SeqCst));

        let held = other.session.lock().await;
        let run = on_side(&target, DiffSide::Target, &channel, |_| {
            Box::pin(async { Ok(()) })
        });
        let release = async {
            let first = events.recv().await.unwrap();
            drop(held);
            first
        };
        let (ran, first) = tokio::time::timeout(Duration::from_secs(10), async {
            tokio::join!(run, release)
        })
        .await
        .expect("the run waits for the busy side, then takes it");
        ran.unwrap();
        let waiting = |on: bool| serde_json::json!({ "side": "target", "waiting": on });
        assert_eq!(first, waiting(true));
        assert_eq!(events.recv().await.unwrap(), waiting(false));

        let failed = on_side(&source, DiffSide::Source, &channel, |_| {
            Box::pin(async { Err::<(), _>(AppError::coded(ErrorCode::DbClosed, "closed")) })
        });
        let failed = serde_json::to_value(failed.await.unwrap_err()).unwrap();
        assert_eq!(failed["params"]["side"], "source");
    }

    async fn sqlite_host(path: &std::path::Path, read_only_session: bool) -> DbHost {
        let options = serde_json::json!({ "engine": "sqlite", "sqlitePath": path });
        let open: Opener = Arc::new(move |options: ConnectOptions, transport: Transport| {
            let read_only = options.read_only || read_only_session;
            Box::pin(voltius_db::connect(
                ConnectOptions {
                    read_only,
                    ..options
                },
                transport,
            ))
        });
        let options = serde_json::from_value(options).unwrap();
        let started = DbHost::start(options, Transport::Tcp, Redial::Direct, Vec::new(), open);
        started.await.unwrap()
    }

    fn sessions_with(hosts: &[(&str, &Arc<DbHost>)]) -> DbSessions {
        let sessions = DbSessions::default();
        for (id, host) in hosts {
            sessions.entries().insert((*id).into(), Arc::clone(host));
        }
        sessions
    }

    async fn run_sql(host: &DbHost, sql: &str) -> Vec<Vec<Value>> {
        let sql = sql.to_owned();
        let ran = host.with_session(None, move |session| {
            Box::pin(async move {
                let mut found = voltius_db::Collected::default();
                let opts = ExecOptions::rows(1000, 1000);
                session.execute(&sql, &opts, &mut found).await?;
                Ok(found.into_first_rows())
            })
        });
        ran.await.unwrap()
    }

    async fn seeded(host: &DbHost) {
        run_sql(host, "CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)").await;
        run_sql(
            host,
            "INSERT INTO t (id, name) VALUES (1, 'ann'), (2, 'bo')",
        )
        .await;
    }

    fn copy_request(from: &str, to: &str) -> CopyRequest {
        serde_json::from_value(serde_json::json!({
            "source": { "schema": "main", "table": from },
            "target": { "schema": "main", "table": to },
        }))
        .unwrap()
    }

    fn sides_and_phases(
        events: &mut tokio::sync::mpsc::UnboundedReceiver<serde_json::Value>,
    ) -> Vec<(String, String)> {
        let mut seen = Vec::new();
        while let Ok(event) = events.try_recv() {
            if let Some(phase) = event["phase"].as_str() {
                seen.push((event["side"].as_str().unwrap().to_owned(), phase.to_owned()));
            }
        }
        seen
    }

    async fn source_waits(events: &mut tokio::sync::mpsc::UnboundedReceiver<serde_json::Value>) {
        let waiting = serde_json::json!({ "side": "source", "waiting": true });
        while events.recv().await.unwrap() != waiting {}
    }

    async fn copy_between(
        sessions: &DbSessions,
        from: &str,
        to: &str,
        request: CopyRequest,
        channel: &Channel<DiffProgress<CopyProgress>>,
    ) -> Result<CopySummary, AppError> {
        let (from, to) = (endpoint(from, None), endpoint(to, None));
        copy_table(sessions, &from, &to, request, "r".into(), channel).await
    }

    struct Pair {
        dir: tempfile::TempDir,
        source: Arc<DbHost>,
        target: Arc<DbHost>,
        sessions: DbSessions,
    }

    async fn seeded_pair() -> Pair {
        let dir = tempfile::tempdir().unwrap();
        let source = Arc::new(sqlite_host(&dir.path().join("a.db"), false).await);
        let target = Arc::new(sqlite_host(&dir.path().join("b.db"), false).await);
        seeded(&source).await;
        let sessions = sessions_with(&[("a", &source), ("b", &target)]);
        Pair {
            dir,
            source,
            target,
            sessions,
        }
    }

    /// Copies `t` while the source is held, running `meanwhile` once the copy waits for it.
    async fn copy_while_source_held(
        pair: &Pair,
        meanwhile: impl Future<Output = ()>,
    ) -> Result<CopySummary, AppError> {
        let (channel, mut events) = recording_progress::<CopyProgress>();
        let conn = pair.source.conn(None).await.unwrap();
        let held = conn.session.lock().await;
        let copied = copy_between(&pair.sessions, "a", "b", copy_request("t", "t"), &channel);
        let release = async {
            source_waits(&mut events).await;
            meanwhile.await;
            drop(held);
        };
        let both = async { tokio::join!(copied, release) };
        let (copied, ()) = tokio::time::timeout(Duration::from_secs(10), both)
            .await
            .unwrap();
        copied
    }

    #[tokio::test]
    async fn a_read_only_target_is_refused_before_the_source_is_read() {
        let dir = tempfile::tempdir().unwrap();
        let source = Arc::new(sqlite_host(&dir.path().join("a.db"), false).await);
        let mut target = sqlite_host(&dir.path().join("b.db"), false).await;
        target.read_only = true;
        let sessions = sessions_with(&[("a", &source), ("b", &Arc::new(target))]);
        let conn = source.conn(None).await.unwrap();
        let _held = conn.session.lock().await;
        let (channel, _events) = recording_progress::<CopyProgress>();

        let copied = copy_between(&sessions, "a", "b", copy_request("t", "t"), &channel);
        let refused = tokio::time::timeout(Duration::from_secs(10), copied)
            .await
            .expect("refused without waiting for the source");

        assert_eq!(refused.unwrap_err().code(), Some(ErrorCode::DbReadOnly));
        assert!(sessions.tool_runs().is_empty());
    }

    #[tokio::test]
    async fn a_copy_on_one_connection_releases_the_source_before_writing() {
        let dir = tempfile::tempdir().unwrap();
        let host = Arc::new(sqlite_host(&dir.path().join("a.db"), false).await);
        seeded(&host).await;
        let sessions = sessions_with(&[("s", &host)]);
        let here = endpoint("s", None);
        let (channel, mut events) = recording_progress::<CopyProgress>();

        let plan = |to: &str| copy_plan(&sessions, &here, &here, copy_request("t", to), &channel);
        let itself = plan("t").await.unwrap();
        assert_eq!(itself.refused, Some(voltius_db::CopyRefusal::SameTable));
        let fresh = plan("t_copy").await;
        let fresh = fresh.unwrap();
        assert!(!fresh.target_exists && fresh.refused.is_none());

        let copied = copy_between(&sessions, "s", "s", copy_request("t", "t_copy"), &channel);
        let summary = tokio::time::timeout(Duration::from_secs(10), copied)
            .await
            .expect("the source's lock is released before the target takes it")
            .unwrap();

        assert_eq!(
            (summary.rows, summary.mode),
            (2, voltius_db::CopyMode::Create)
        );
        let rows = run_sql(&host, "SELECT id, name FROM t_copy ORDER BY id").await;
        let row = |id, name: &str| vec![Value::Int(id), Value::Text(name.into())];
        assert_eq!(rows, [row(1, "ann"), row(2, "bo")]);
        let seen = sides_and_phases(&mut events);
        let at = |side: &str, phase: &str| (side.to_owned(), phase.to_owned());
        assert_eq!(seen.first(), Some(&at("source", "read")));
        assert_eq!(seen.last(), Some(&at("target", "write")));
        assert!(plan("t_copy").await.unwrap().target_exists);
    }

    #[tokio::test]
    async fn the_target_is_planned_again_once_the_source_is_read() {
        let pair = seeded_pair().await;
        let created = async {
            run_sql(&pair.target, "CREATE TABLE t (id INTEGER PRIMARY KEY)").await;
        };

        let refused = copy_while_source_held(&pair, created).await.unwrap_err();

        let expected = "This copy can't run: the target table already exists";
        assert_eq!(refused.to_string(), expected);
        assert!(run_sql(&pair.target, "SELECT id FROM t").await.is_empty());
        let json = serde_json::to_value(refused).unwrap();
        assert_eq!(json["code"], "db-copy-refused");
        assert_eq!(json["params"]["side"], "target");
        let refusal = json["params"]["refusal"].as_str().unwrap();
        let refusal: serde_json::Value = serde_json::from_str(refusal).unwrap();
        assert_eq!(refusal, serde_json::json!({ "kind": "tableExists" }));
    }

    #[tokio::test]
    async fn copy_failures_name_their_side() {
        let pair = seeded_pair().await;
        let cancel = async {
            assert!(pair.sessions.cancel_tool_run("r").is_empty());
        };
        let cancelled = copy_while_source_held(&pair, cancel).await.unwrap_err();
        let cancelled = serde_json::to_value(cancelled).unwrap();
        assert_eq!(cancelled["code"], "db-cancelled");
        assert_eq!(cancelled["params"]["side"], "source");
        let tables = run_sql(&pair.target, "SELECT name FROM sqlite_master").await;
        assert!(tables.is_empty());

        let locked = pair.dir.path().join("c.db");
        std::fs::File::create(&locked).unwrap();
        let read_only = Arc::new(sqlite_host(&locked, true).await);
        let sessions = sessions_with(&[("a", &pair.source), ("c", &read_only)]);
        let (channel, _events) = recording_progress::<CopyProgress>();
        let copied = copy_between(&sessions, "a", "c", copy_request("t", "t"), &channel);
        let refused = serde_json::to_value(copied.await.unwrap_err()).unwrap();
        assert_eq!(refused["code"], "db-read-only");
        assert_eq!(refused["params"]["side"], "target");
    }

    #[test]
    fn a_table_a_failed_copy_left_is_named_for_the_ui() {
        let message = "Copy failed on rows 1–3: duplicate key";
        let err = AppError::from(DbError {
            kept_table: Some("shop.t".into()),
            ..DbError::new(DbErrorKind::Other, message)
        });
        let json = serde_json::to_value(DiffSide::Target.tagged(err)).unwrap();
        assert_eq!(json["code"], "db-copy-table-kept");
        assert_eq!(json["params"]["table"], "shop.t");
        assert_eq!(json["params"]["details"], message);
        assert_eq!(json["params"]["side"], "target");
        let missing = AppError::from(DbError::new(
            DbErrorKind::NotFound,
            "Table main.t not found",
        ));
        assert_eq!(
            serde_json::to_value(missing).unwrap(),
            "Table main.t not found"
        );
    }

    #[tokio::test]
    async fn a_plan_waits_for_a_busy_side_and_says_so() {
        let pair = seeded_pair().await;
        let (channel, mut events) = recording_progress::<CopyProgress>();
        let (from, to) = (endpoint("a", None), endpoint("b", None));
        let conn = pair.source.conn(None).await.unwrap();
        let held = conn.session.lock().await;
        let planned = copy_plan(&pair.sessions, &from, &to, copy_request("t", "t"), &channel);
        let release = async {
            source_waits(&mut events).await;
            drop(held);
        };
        let both = async { tokio::join!(planned, release) };
        let (planned, ()) = tokio::time::timeout(Duration::from_secs(10), both)
            .await
            .unwrap();
        assert!(!planned.unwrap().target_exists);
    }

    #[tokio::test]
    async fn write_effects_name_the_tables_a_delete_cascades_to() {
        let dir = tempfile::tempdir().unwrap();
        let host = Arc::new(sqlite_host(&dir.path().join("a.db"), false).await);
        seeded(&host).await;
        run_sql(
            &host,
            "CREATE TABLE kid (id INTEGER PRIMARY KEY, t INTEGER REFERENCES t (id) ON DELETE CASCADE)",
        )
        .await;
        let sessions = sessions_with(&[("s", &host)]);
        let table = copy_request("t", "t").source;
        let (channel, _events) = recording_progress::<CopyProgress>();
        let request = serde_json::from_value(serde_json::json!({
            "source": { "schema": "main", "table": "kid" },
            "target": { "schema": "main", "table": "t" },
            "mode": "replace",
        }))
        .unwrap();
        let here = endpoint("s", None);
        let plan = copy_plan(&sessions, &here, &here, request, &channel)
            .await
            .unwrap();
        let cascades = voltius_db::CopyNote::DeleteCascades {
            tables: vec!["kid".into()],
        };
        assert!(plan.notes.contains(&cascades), "{:?}", plan.notes);
        let effects = host.with_session(None, move |session| {
            Box::pin(async move {
                let cancel = AtomicBool::new(false);
                Ok(voltius_db::write_effects(&mut **session, &table, &cancel).await?)
            })
        });
        assert_eq!(effects.await.unwrap().cascades, ["kid"]);
    }

    #[tokio::test]
    async fn a_failed_tool_run_drops_its_connection_only_when_dead() {
        let (host, _) = direct_host().await;
        let failing = |probe| {
            host.with_session_probing(Some("x".into()), probe, |_| {
                Box::pin(async { Err::<(), _>(AppError::from("failed")) })
            })
        };
        let held = || {
            host.conns()
                .as_ref()
                .unwrap()
                .contains_key(&Some("x".to_owned()))
        };

        failing(true).await.unwrap_err();
        assert!(held());

        let conn = host.conn(Some("x")).await.unwrap();
        let session = conn.session.lock().await.take().unwrap();
        session.close().await;
        failing(false).await.unwrap_err();
        assert!(held());
        failing(true).await.unwrap_err();
        assert!(!held());
    }

    async fn conn_with_id(id: i64) -> ConnCell {
        let options = ConnectOptions {
            engine: Engine::Sqlite,
            sqlite_path: Some(":memory:".into()),
            ..postgres_options(0).into_connect()
        };
        let session = voltius_db::connect(options, Transport::Tcp).await.unwrap();
        let mut conn = DbConn::new(session);
        Arc::get_mut(&mut conn).unwrap().backend_id = Some(id);
        Arc::new(OnceCell::new_with(Some(conn)))
    }

    fn end_target(id: i64) -> EndTarget {
        EndTarget {
            id,
            started: None,
            user: None,
            host: None,
        }
    }

    #[test]
    fn activity_rows_say_which_are_the_monitor_and_the_query_tabs() {
        let row = |id: i64, current: bool| {
            serde_json::json!({
                "id": id, "state": "idle", "blockedBy": [], "current": current,
            })
        };
        let activity = serde_json::from_value(serde_json::json!({
            "sessions": [row(7, true), row(9, false), row(11, false), row(5, true)],
            "locks": [{ "session": 9, "object": "public.t", "mode": "RowExclusiveLock",
                        "granted": false, "blockedBy": [11] }],
            "notes": [{ "kind": "queryTextHidden" }],
        }))
        .unwrap();

        let json = serde_json::to_value(marked(activity, &[9, 5])).unwrap();

        let own: Vec<_> = json["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| (row["id"].as_i64().unwrap(), row["own"].clone()))
            .collect();
        let (monitor, workspace) = (serde_json::json!("monitor"), serde_json::json!("workspace"));
        assert_eq!(
            own,
            [
                (7, monitor.clone()),
                (9, workspace),
                (11, serde_json::Value::Null),
                (5, monitor),
            ]
        );
        assert_eq!(json["sessions"][1]["blockedBy"], serde_json::json!([]));
        assert_eq!(json["sessions"][1]["current"], false);
        assert_eq!(json["locks"][0]["blockedBy"], serde_json::json!([11]));
        assert_eq!(json["notes"][0]["kind"], "queryTextHidden");
    }

    #[test]
    fn end_requests_read_the_frontend_shape() {
        let target: EndTarget = serde_json::from_value(serde_json::json!({
            "id": 42, "started": "2026-12-05T10:00:00.000000Z",
            "user": "app", "host": "10.0.0.2:5000",
        }))
        .unwrap();
        assert_eq!(target.id, 42);
        assert_eq!(target.host.as_deref(), Some("10.0.0.2:5000"));
        let modes: [EndMode; 2] = serde_json::from_str(r#"["cancel", "terminate"]"#).unwrap();
        assert_eq!(modes, [EndMode::Cancel, EndMode::Terminate]);
        assert_eq!(
            serde_json::to_value(EndOutcome::AlreadyEnded).unwrap(),
            "alreadyEnded"
        );
    }

    #[tokio::test]
    async fn query_tabs_lend_their_backend_ids_and_the_monitor_does_not() {
        let (host, _) = direct_host().await;
        let (tab, monitor) = (conn_with_id(5).await, conn_with_id(6).await);
        if let Some(conns) = host.conns().as_mut() {
            conns.insert(Some("x".into()), tab);
        }
        *host.monitor_slot() = Some(monitor);
        assert_eq!(host.workspace_ids(), [5]);
    }

    #[tokio::test]
    async fn the_monitor_answers_while_a_query_tab_holds_its_connection() {
        let (host, opened) = direct_host().await;
        let own = host.conn(None).await.unwrap();
        let _busy = own.session.lock().await;

        let read = tokio::time::timeout(Duration::from_secs(10), host.server_activity());
        let unsupported = read.await.expect("the monitor never waits for a query tab");

        assert!(unsupported.is_err_and(|e| e.to_string().contains("SQLite")));
        assert_eq!(
            *opened.lock().unwrap(),
            [Some("shop".to_owned()), Some("shop".to_owned())]
        );
    }

    #[tokio::test]
    async fn the_monitor_is_neither_counted_nor_evicted_by_the_pool() {
        let (host, opened) = direct_host().await;
        let monitor = host.monitor().await.unwrap();
        for i in 0..MAX_DATABASE_CONNS {
            host.conn(Some(format!("db{i}").as_str())).await.unwrap();
        }
        let held = |name: &str| {
            host.conns()
                .as_ref()
                .unwrap()
                .contains_key(&Some(name.to_owned()))
        };
        assert!((0..MAX_DATABASE_CONNS).all(|i| held(&format!("db{i}"))));

        host.conn(Some("extra")).await.unwrap();
        host.conn(Some("more")).await.unwrap();

        assert!(monitor.session.lock().await.is_some());
        assert!(Arc::ptr_eq(&monitor, &host.monitor().await.unwrap()));
        assert_eq!(opened.lock().unwrap().len(), 2 + MAX_DATABASE_CONNS + 2);
        let conns = host.conns();
        let cells = conns.as_ref().unwrap().values();
        let mut pooled = cells.filter_map(|cell| cell.get());
        assert!(!pooled.any(|conn| Arc::ptr_eq(conn, &monitor)));
    }

    #[tokio::test]
    async fn the_monitor_closes_alone_or_with_its_host() {
        let (host, opened) = direct_host().await;
        let first = host.monitor().await.unwrap();

        host.close_monitor().await;

        assert!(first.session.lock().await.is_none());
        let own = host.conn(None).await.unwrap();
        assert!(own.session.lock().await.is_some());
        let second = host.monitor().await.unwrap();
        assert!(!Arc::ptr_eq(&first, &second));

        host.close().await;

        assert!(second.session.lock().await.is_none());
        assert!(host.monitor_slot().is_none());
        assert!(host.monitor().await.is_err());
        assert_eq!(opened.lock().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn a_lost_monitor_connection_is_reopened_once() {
        let (host, opened) = direct_host().await;
        let first = host.monitor().await.unwrap();
        let tries = AtomicU64::new(0);
        let read = || {
            tries.fetch_add(1, Ordering::Relaxed);
            host.with_monitor(|_| {
                Box::pin(async { Err::<(), _>(AppError::coded(ErrorCode::DbClosed, "lost")) })
            })
        };

        assert!(lost(&again_if_lost(read).await));

        assert_eq!(tries.load(Ordering::Relaxed), 2);
        assert!(first.session.lock().await.is_none());
        assert!(host.monitor_slot().is_none());
        assert_eq!(opened.lock().unwrap().len(), 1 + 2);

        let failing =
            || host.with_monitor(|_| Box::pin(async { Err::<(), _>(AppError::from("failed")) }));
        again_if_lost(failing).await.unwrap_err();
        assert_eq!(opened.lock().unwrap().len(), 1 + 3);
    }

    #[tokio::test]
    async fn a_read_only_host_refuses_to_end_a_session_before_opening_the_monitor() {
        let (mut host, opened) = direct_host().await;
        host.read_only = true;
        let own = host.conn(None).await.unwrap();
        let _busy = own.session.lock().await;

        for mode in [EndMode::Cancel, EndMode::Terminate] {
            let refused = host.end_session(end_target(42), mode).await.unwrap_err();
            assert_eq!(refused.code(), Some(ErrorCode::DbReadOnly));
        }
        assert!(host.monitor_slot().is_none());
        assert_eq!(opened.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_read_only_host_refuses_a_user_change_before_opening_a_connection() {
        let (mut host, opened) = direct_host().await;
        host.read_only = true;
        let own = host.conn(None).await.unwrap();
        let _busy = own.session.lock().await;

        let change = PrincipalChange::Drop {
            id: PrincipalId {
                name: "app".into(),
                host: None,
            },
            principal: PrincipalKind::User,
        };
        let refused = host.change_principal(None, change).await.unwrap_err();
        assert_eq!(refused.code(), Some(ErrorCode::DbReadOnly));
        assert_eq!(opened.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn an_ended_query_tab_connection_is_dropped_and_reopens_on_next_use() {
        let (host, opened) = direct_host().await;
        let (own, other) = (conn_with_id(5).await, conn_with_id(6).await);
        if let Some(conns) = host.conns().as_mut() {
            conns.insert(None, own);
            conns.insert(Some("x".into()), Arc::clone(&other));
        }

        assert_eq!(host.forget_backend(99).await, None);
        let ended = host.forget_backend(5).await;

        assert_eq!(ended, Some(EndedWorkspace { database: None }));
        assert_eq!(host.workspace_ids(), [6]);
        let reopened = host.conn(None).await.unwrap();
        assert!(reopened.session.lock().await.is_some());
        assert_eq!(
            *opened.lock().unwrap(),
            [Some("shop".to_owned()), Some("shop".to_owned())]
        );
        let named = host.forget_backend(6).await;
        assert_eq!(
            named,
            Some(EndedWorkspace {
                database: Some("x".into())
            })
        );
        assert!(other.get().unwrap().session.lock().await.is_none());
    }

    #[test]
    fn an_end_says_which_query_tab_connection_it_closed() {
        let json = |ended: DbEnded| serde_json::to_value(ended).unwrap();
        let own = DbEnded {
            outcome: EndOutcome::Done,
            workspace: Some(EndedWorkspace { database: None }),
        };
        assert_eq!(
            json(own),
            serde_json::json!({ "outcome": "done", "workspace": { "database": null } })
        );
        let other = DbEnded {
            outcome: EndOutcome::AlreadyEnded,
            workspace: None,
        };
        assert_eq!(
            json(other),
            serde_json::json!({ "outcome": "alreadyEnded", "workspace": null })
        );
    }

    #[test]
    fn diff_endpoints_and_progress_keep_the_ui_shape() {
        let endpoint = endpoint("s", None);
        assert_eq!(
            (endpoint.session_id.as_str(), endpoint.database),
            ("s", None)
        );
        let progress = DiffProgress {
            side: DiffSide::Target,
            waiting: false,
            progress: Some(SnapshotProgress {
                objects_done: 1,
                objects: 3,
                current: Some("users".into()),
            }),
        };
        assert_eq!(
            serde_json::to_value(progress).unwrap(),
            serde_json::json!({
                "side": "target", "waiting": false, "objectsDone": 1, "objects": 3,
                "current": "users",
            })
        );
        let waiting = DiffProgress::<DataDiffProgress> {
            side: DiffSide::Source,
            waiting: true,
            progress: None,
        };
        assert_eq!(
            serde_json::to_value(waiting).unwrap(),
            serde_json::json!({ "side": "source", "waiting": true })
        );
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

    #[tokio::test]
    async fn split_names_each_statements_risks_for_the_ui() {
        let split = db_split(Engine::Postgres, "SELECT 1; DELETE FROM t".into()).await;
        assert_eq!(
            serde_json::to_value(split).unwrap(),
            serde_json::json!([
                { "range": [0, 8], "risks": [] },
                { "range": [10, 23], "risks": ["delete_all"] },
            ])
        );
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
            "clientCertPem": "CERT",
            "clientKeyPem": "KEY",
            "readOnly": true,
        }))
        .unwrap();
        assert!(matches!(options.engine, Engine::Postgres));
        assert!(matches!(options.tls_mode, TlsMode::NoVerify));
        assert!(options.read_only);
        let connect = options.into_connect();
        assert_eq!(connect.port, 5432);
        assert_eq!(connect.connect_timeout, CONNECT_TIMEOUT);
        assert_eq!(connect.tls.client_cert_pem.as_deref(), Some("CERT"));
        assert_eq!(connect.tls.client_key_pem.as_deref(), Some("KEY"));
    }
}
