mod batches;
mod export;
mod jdbc;
pub(crate) mod profiles;
mod settings;
mod sqlite;
pub(crate) mod store;

use profiles::Target;
use rusqlite::{Connection, InterruptHandle};
use serde::Serialize;
use serde_json::{json, Value};
pub use settings::ServerProfile;
use settings::{Address, Login};
use sqlite::{Cell, Limits};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State, Webview};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

const MAX_SESSIONS: usize = 8;
const SESSION_LIMIT: &str = "Close a connection before opening another";

enum Driver {
    Sqlite(Connection),
    Jdbc(jdbc::Worker),
}
enum Stop {
    Sqlite(InterruptHandle),
    Jdbc(Arc<jdbc::Process>),
}
struct Session {
    driver: Mutex<Driver>,
    stop: Stop,
    closed: AtomicBool,
    /// A request or export is executing; only then does `cancel` act.
    running: AtomicBool,
}

impl Session {
    fn new(driver: Driver, stop: Stop) -> Self {
        Self {
            driver: Mutex::new(driver),
            stop,
            closed: AtomicBool::new(false),
            running: AtomicBool::new(false),
        }
    }

    fn sqlite(db: Connection) -> Self {
        let stop = Stop::Sqlite(db.get_interrupt_handle());
        Self::new(Driver::Sqlite(db), stop)
    }

    fn close(&self) {
        self.closed.store(true, Ordering::Release);
        match &self.stop {
            Stop::Sqlite(handle) => handle.interrupt(),
            Stop::Jdbc(process) => process.stop(),
        }
    }

    /// Stops the statement in flight. The connection stays open.
    fn cancel(&self) -> Result<(), String> {
        if !self.running.load(Ordering::Acquire) {
            return Ok(());
        }
        match &self.stop {
            Stop::Sqlite(handle) => {
                handle.interrupt();
                Ok(())
            }
            Stop::Jdbc(process) => process.cancel(),
        }
    }
}

/// Marks a session as executing for the guard's lifetime.
struct Running<'a>(&'a AtomicBool);
impl<'a> Running<'a> {
    fn start(flag: &'a AtomicBool) -> Self {
        flag.store(true, Ordering::Release);
        Self(flag)
    }
}
impl Drop for Running<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[derive(Default)]
pub struct Sessions {
    sessions: Mutex<HashMap<String, Arc<Session>>>,
    generation: AtomicU64,
    opening: AtomicUsize,
}

struct Opening<'a>(&'a AtomicUsize);
impl Drop for Opening<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Sessions {
    pub fn close_all(&self) {
        let sessions = {
            let mut active = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            self.generation.fetch_add(1, Ordering::SeqCst);
            std::mem::take(&mut *active)
        };
        for session in sessions.into_values() {
            session.close();
        }
    }

    fn active(&self) -> Result<MutexGuard<'_, HashMap<String, Arc<Session>>>, String> {
        self.sessions
            .lock()
            .map_err(|_| "Database service unavailable".into())
    }

    /// Counts a connection attempt (or test) against the session limit while it runs.
    fn reserve(&self) -> Result<Opening<'_>, String> {
        let active = self.active()?;
        if active.len() + self.opening.load(Ordering::SeqCst) >= MAX_SESSIONS {
            return Err(SESSION_LIMIT.into());
        }
        self.opening.fetch_add(1, Ordering::SeqCst);
        Ok(Opening(&self.opening))
    }

    fn find(&self, id: &str) -> Result<Arc<Session>, String> {
        self.active()?
            .get(id)
            .cloned()
            .ok_or_else(|| "Database connection closed".into())
    }
}

/// Prefixes of the encrypted-store keys the workbench owns (profiles with their
/// passwords and client keys, saved queries, history). Only `profiles` and
/// `store` may touch them, behind `access()`; the generic `secrets_*` commands
/// refuse them so a script in any webview cannot read or rewrite credentials.
const SECRET_PREFIXES: [&str; 3] = [
    "database-profiles:",
    "database-queries:",
    "database-history:",
];

pub(crate) fn is_reserved_secret_key(key: &str) -> bool {
    SECRET_PREFIXES.iter().any(|prefix| key.starts_with(prefix))
}

fn access(app: &AppHandle, caller: &Webview) -> Result<(), String> {
    if cfg!(any(target_os = "android", target_os = "ios")) {
        return Err("The database workbench requires a desktop build".into());
    }
    if caller.label() != "main" || crate::app_lock::is_locked(app) {
        return Err("Unlock the main Voltius window to use the database".into());
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    id: String,
    name: String,
    database: String,
    server_version: String,
    writable: bool,
}

/// What a connection attempt reaches, resolved before any driver starts.
struct Plan {
    name: Option<String>,
    /// `None` asks the user for a SQLite file.
    target: Option<Target>,
    read_only: bool,
}

fn plan(
    app: &AppHandle,
    profile: Option<ServerProfile>,
    saved: Option<profiles::Reference>,
    ssh_host: Option<String>,
    database_override: Option<String>,
) -> Result<Plan, String> {
    let database = settings::database_override(database_override)?;
    if let Some(saved) = saved {
        let route = ssh_host.as_deref().unwrap_or("");
        let resolved = profiles::resolve(app, &saved, profile, route, database)?;
        return Ok(Plan {
            name: Some(resolved.name),
            target: Some(resolved.target),
            read_only: resolved.read_only,
        });
    }
    let target = profile
        .map(|p| Login::from_profile(p, database).map(|login| Target::Server(Box::new(login))))
        .transpose()?;
    Ok(Plan {
        name: None,
        target,
        read_only: false,
    })
}

fn query_request(sql: &str, parameters: &[Cell], limits: Limits) -> Value {
    json!({
        "op": "query",
        "sql": sql,
        "parameters": parameters,
        "maxRows": limits.rows,
        "maxBytes": limits.bytes,
    })
}

/// Runs the profile's init SQL once after login, split like editor scripts.
fn run_init_sql(worker: &mut jdbc::Worker, address: &Address) -> Result<(), String> {
    let Some(sql) = address.init_sql.as_deref() else {
        return Ok(());
    };
    let batches = batches::split(&address.engine, sql).map_err(|e| format!("Init SQL: {e}"))?;
    for (index, batch) in batches.iter().enumerate() {
        worker
            .request(query_request(batch, &[], Limits::new(Some(1))))
            .map_err(|e| format!("Init SQL statement {} failed: {e}", index + 1))?;
    }
    Ok(())
}

/// Starts the JDBC worker, logs in (read-only unless `writable`) and runs init SQL.
fn connect_server(
    app: &AppHandle,
    mut login: Login,
    writable: bool,
) -> Result<(jdbc::Worker, Arc<jdbc::Process>, String), String> {
    login.read_only = !writable;
    let resources = app
        .path()
        .resource_dir()
        .map_err(|_| "Missing application resources")?
        .join("database");
    let (mut worker, process, version) = jdbc::Worker::connect(&resources, json!(login))?;
    run_init_sql(&mut worker, &login.address)?;
    Ok((worker, process, version))
}

struct Connected {
    session: Session,
    name: String,
    database: String,
    server_version: String,
    writable: bool,
}

fn open_file(path: PathBuf, name: Option<String>, writable: bool) -> Result<Connected, String> {
    let db = sqlite::open(&path, writable)?;
    let server_version = sqlite::version(&db)?;
    let name = name.unwrap_or_else(|| {
        path.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    });
    Ok(Connected {
        session: Session::sqlite(db),
        name,
        database: "main".into(),
        server_version,
        writable,
    })
}

fn open_session(app: &AppHandle, plan: Plan, writable: bool) -> Result<Option<Connected>, String> {
    // A read-only saved profile wins over the caller. SQL Server cannot enforce it at the
    // driver, so the UI guard relies on the returned flag there.
    let writable = writable && !plan.read_only;
    match plan.target {
        Some(Target::Server(login)) => {
            let address = &login.address;
            let name = plan
                .name
                .unwrap_or_else(|| format!("{} · {}", address.database, address.host));
            let database = address.database.clone();
            let (worker, process, server_version) = connect_server(app, *login, writable)?;
            Ok(Some(Connected {
                session: Session::new(Driver::Jdbc(worker), Stop::Jdbc(process)),
                name,
                database,
                server_version,
                writable,
            }))
        }
        Some(Target::File(path)) => open_file(path, plan.name, writable).map(Some),
        None => {
            let Some(file) = app
                .dialog()
                .file()
                .set_title(if writable {
                    "Open SQLite database for editing"
                } else {
                    "Open read-only SQLite database"
                })
                .blocking_pick_file()
            else {
                return Ok(None);
            };
            let path = file
                .into_path()
                .map_err(|_| "Choose a local database file")?;
            open_file(path, None, writable).map(Some)
        }
    }
}

#[tauri::command]
pub async fn database_open(
    app: AppHandle,
    webview: Webview,
    profile: Option<ServerProfile>,
    writable: bool,
    saved: Option<profiles::Reference>,
    ssh_host: Option<String>,
    database_override: Option<String>,
) -> Result<Option<Opened>, String> {
    access(&app, &webview)?;
    let state = app.state::<Sessions>();
    let generation = state.generation.load(Ordering::SeqCst);
    let _opening = state.reserve()?;
    let owner = app.clone();
    let opened = tauri::async_runtime::spawn_blocking(move || {
        let plan = plan(&owner, profile, saved, ssh_host, database_override)?;
        open_session(&owner, plan, writable)
    })
    .await
    .map_err(|_| "Database connection task failed")??;
    let Some(opened) = opened else {
        return Ok(None);
    };
    let mut connections = state.active()?;
    access(&app, &webview)?;
    if generation != state.generation.load(Ordering::SeqCst) {
        return Err("The workspace locked while connecting".into());
    }
    if connections.len() >= MAX_SESSIONS {
        return Err(SESSION_LIMIT.into());
    }
    let id = Uuid::new_v4().to_string();
    connections.insert(id.clone(), Arc::new(opened.session));
    Ok(Some(Opened {
        id,
        name: opened.name,
        database: opened.database,
        server_version: opened.server_version,
        writable: opened.writable,
    }))
}

/// Logs in and out again without registering a session. Returns the server version.
#[tauri::command]
pub async fn database_test(
    app: AppHandle,
    webview: Webview,
    profile: Option<ServerProfile>,
    saved: Option<profiles::Reference>,
    ssh_host: Option<String>,
    database_override: Option<String>,
) -> Result<String, String> {
    access(&app, &webview)?;
    let state = app.state::<Sessions>();
    let _opening = state.reserve()?;
    let owner = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let plan = plan(&owner, profile, saved, ssh_host, database_override)?;
        match plan.target {
            // Dropping the worker stops its process.
            Some(Target::Server(login)) => {
                connect_server(&owner, *login, false).map(|(_, _, version)| version)
            }
            Some(Target::File(path)) => sqlite::version(&sqlite::open(&path, false)?),
            None => Ok(format!("SQLite {}", rusqlite::version())),
        }
    })
    .await
    .map_err(|_| "Database connection test failed")?
}

/// Aborts long SQLite work when the session closes or the deadline passes.
fn watch(db: &Connection, session: &Arc<Session>, deadline: Option<Instant>) -> Result<(), String> {
    let active = Arc::downgrade(session);
    db.progress_handler(
        2000,
        Some(move || {
            deadline.is_some_and(|d| Instant::now() >= d)
                || active
                    .upgrade()
                    .is_none_or(|s| s.closed.load(Ordering::Acquire))
        }),
    )
    .map_err(|e| e.to_string())
}

fn execute(
    session: &Arc<Session>,
    op: &str,
    sql: &str,
    parameters: &[Cell],
    limits: Limits,
) -> Result<Value, String> {
    let mut driver = session.driver.try_lock().map_err(|_| "Connection busy")?;
    if session.closed.load(Ordering::Acquire) {
        return Err("Database connection closed".into());
    }
    let _running = Running::start(&session.running);
    match &mut *driver {
        Driver::Sqlite(db) => {
            watch(db, session, Some(Instant::now() + Duration::from_secs(60)))?;
            match op {
                "query" => sqlite::run(db, sql, parameters, limits).map(|set| json!([set])),
                "script" => sqlite::script(db, sql).map(|count| json!(count)),
                "begin" | "commit" | "rollback" => {
                    let command = match op {
                        "begin" => "BEGIN IMMEDIATE",
                        "commit" => "COMMIT",
                        _ => "ROLLBACK",
                    };
                    db.execute_batch(command)
                        .map(|_| Value::Null)
                        .map_err(|e| e.to_string())
                }
                _ => Err("Invalid database operation".into()),
            }
        }
        Driver::Jdbc(worker) => match op {
            "query" => worker.request(query_request(sql, parameters, limits)),
            "begin" | "commit" | "rollback" => jdbc::transaction(worker, op).map(|_| Value::Null),
            _ => Err("Invalid database operation".into()),
        },
    }
}

#[tauri::command]
pub async fn database_request(
    app: AppHandle,
    webview: Webview,
    id: String,
    op: String,
    sql: String,
    parameters: Vec<Cell>,
    max_rows: Option<u32>,
) -> Result<Value, String> {
    access(&app, &webview)?;
    if sql.len() > 1024 * 1024 || parameters.len() > 2048 {
        return Err("Database request is too large".into());
    }
    let session = app.state::<Sessions>().find(&id)?;
    let limits = Limits::new(max_rows);
    let result = tauri::async_runtime::spawn_blocking(move || {
        execute(&session, &op, &sql, &parameters, limits)
    })
    .await
    .map_err(|_| "Database query task failed")??;
    access(&app, &webview)?;
    Ok(result)
}

/// Cancels the statement running on a session without closing the connection.
#[tauri::command]
pub async fn database_cancel(app: AppHandle, webview: Webview, id: String) -> Result<(), String> {
    access(&app, &webview)?;
    let session = app.state::<Sessions>().find(&id)?;
    tauri::async_runtime::spawn_blocking(move || session.cancel())
        .await
        .map_err(|_| "Database cancel failed")?
}

#[tauri::command]
pub async fn database_export_table(
    app: AppHandle,
    webview: Webview,
    id: String,
    path: std::path::PathBuf,
    schema: String,
    table: String,
    format: String,
) -> Result<u64, String> {
    access(&app, &webview)?;
    if !matches!(format.as_str(), "csv" | "ndjson")
        || !path.is_absolute()
        || !path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case(&format))
        || [&schema, &table]
            .iter()
            .any(|name| name.is_empty() || name.len() > 1024 || name.contains('\0'))
    {
        return Err(
            "Choose a database table and an export file with the matching extension".into(),
        );
    }
    let session = app
        .state::<Sessions>()
        .find(&id)
        .map_err(|_| "Connection closed")?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut driver=session.driver.try_lock().map_err(|_|"Connection busy")?;
        if session.closed.load(Ordering::Acquire) {return Err("Connection closed".into());}
        let _running = Running::start(&session.running);
        let parent=path.parent().ok_or("Export directory required")?;
        let mut temp=tempfile::NamedTempFile::new_in(parent).map_err(|e|e.to_string())?;
        let count=match &mut *driver {
            Driver::Sqlite(db)=>{
                if let (Ok(dest),Some(database))=(path.canonicalize(),db.path()) {
                    if std::path::Path::new(database).canonicalize().ok().as_ref()==Some(&dest) {return Err("Choose a different file from the open database".into());}
                }
                watch(db, &session, None)?;
                let mut out=std::io::BufWriter::new(temp.as_file_mut());
                let n=export::sqlite(db,&mut out,&schema,&table,&format)?;
                std::io::Write::flush(&mut out).map_err(|e|e.to_string())?;
                n
            }
            Driver::Jdbc(worker)=>worker.request(json!({"op":"export","path":temp.path(),"schema":schema,"table":table,"format":format}))?.as_u64().ok_or("Invalid export result")?,
        };
        access(&app,&webview)?;
        if session.closed.load(Ordering::Acquire) { return Err("Export cancelled".into()); }
        temp.as_file().sync_all().map_err(|e|e.to_string())?;
        temp.persist(path).map_err(|e|e.error.to_string())?;
        Ok(count)
    }).await.map_err(|_|"Database export task failed")?
}

#[tauri::command]
pub async fn database_close(
    webview: Webview,
    state: State<'_, Sessions>,
    id: String,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("Main window required".into());
    }
    let entry = state.active()?.remove(&id);
    if let Some(session) = entry {
        tauri::async_runtime::spawn_blocking(move || session.close())
            .await
            .map_err(|_| "Database disconnect failed")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;

    #[test]
    fn every_workbench_store_key_is_reserved_from_the_generic_secrets_commands() {
        let scope = r#"["personal"]"#;
        let owned = [
            profiles::scoped_key("database-profiles", scope).unwrap(),
            profiles::scoped_key("database-queries", scope).unwrap(),
            profiles::scoped_key("database-history", scope).unwrap(),
        ];
        for key in owned {
            assert!(is_reserved_secret_key(&key), "{key}");
        }
        for other in [
            "password:host-1",
            "key:k:private",
            "database-notes",
            "proxy_password",
        ] {
            assert!(!is_reserved_secret_key(other), "{other}");
        }
    }

    #[test]
    fn cancel_interrupts_a_running_sqlite_statement_and_keeps_the_connection() {
        let session = Arc::new(Session::sqlite(sqlite::open_memory()));
        session.cancel().unwrap();
        let done = Arc::new(AtomicBool::new(false));
        let canceller = {
            let (session, done) = (Arc::clone(&session), Arc::clone(&done));
            thread::spawn(move || {
                while !done.load(Ordering::Acquire) {
                    session.cancel().unwrap();
                    thread::sleep(Duration::from_millis(20));
                }
            })
        };
        let endless =
            "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c) SELECT max(x) FROM c";
        let started = Instant::now();
        let error = execute(&session, "query", endless, &[], Limits::default()).unwrap_err();
        done.store(true, Ordering::Release);
        canceller.join().unwrap();
        assert!(error.contains("interrupt"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(30));
        assert!(!session.closed.load(Ordering::Acquire));
        assert!(!session.running.load(Ordering::Acquire));
        let after = execute(&session, "query", "SELECT 1", &[], Limits::default()).unwrap();
        assert_eq!(after[0]["rows"][0][0]["value"], "1");
    }

    #[test]
    fn requests_honor_the_row_limit_and_reject_unknown_operations() {
        let session = Arc::new(Session::sqlite(sqlite::open_memory()));
        let sql = "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<20) SELECT i FROM n";
        let out = execute(&session, "query", sql, &[], Limits::new(Some(5))).unwrap();
        assert_eq!(out[0]["rows"].as_array().unwrap().len(), 5);
        assert_eq!(out[0]["truncated"], true);
        assert!(execute(&session, "export", sql, &[], Limits::default()).is_err());
    }

    #[test]
    fn init_sql_requests_ask_for_one_row() {
        let request = query_request("SET x = 1", &[Cell::Null], Limits::new(Some(1)));
        assert_eq!(request["maxRows"], 1);
        assert_eq!(request["maxBytes"], 4 << 20);
        assert_eq!(request["parameters"][0]["type"], "null");
    }
}
