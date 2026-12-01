mod export;
mod jdbc;
pub(crate) mod profiles;
mod sqlite;

use rusqlite::{Connection, InterruptHandle};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State, Webview};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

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
}

impl Session {
    fn close(&self) {
        self.closed.store(true, Ordering::Release);
        match &self.stop {
            Stop::Sqlite(handle) => handle.interrupt(),
            Stop::Jdbc(process) => process.stop(),
        }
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

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ServerProfile {
    engine: String,
    host: String,
    port: u16,
    database: String,
    user: String,
    password: String,
    tunnel: bool,
    #[serde(default)]
    ca_pem: Option<String>,
    #[serde(default)]
    tls_server_name: Option<String>,
    #[serde(default)]
    disable_tls: bool,
}

#[derive(Serialize)]
pub struct Opened {
    id: String,
    name: String,
}

#[tauri::command]
pub async fn database_open(
    app: AppHandle,
    webview: Webview,
    profile: Option<ServerProfile>,
    writable: bool,
    saved: Option<profiles::Reference>,
    ssh_host: Option<String>,
) -> Result<Option<Opened>, String> {
    access(&app, &webview)?;
    let state = app.state::<Sessions>();
    let generation = state.generation.load(Ordering::SeqCst);
    let _opening = {
        let active = state
            .sessions
            .lock()
            .map_err(|_| "Database service unavailable")?;
        if active.len() + state.opening.load(Ordering::SeqCst) >= 8 {
            return Err("Close a connection before opening another".into());
        }
        state.opening.fetch_add(1, Ordering::SeqCst);
        Opening(&state.opening)
    };
    let owner = app.clone();
    let opened = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
        let (name, profile, file) = if let Some(saved) = saved {
            let (name, target) =
                profiles::resolve(&owner, &saved, profile, ssh_host.as_deref().unwrap_or(""))?;
            match target {
                profiles::Target::Server(p) => (Some(name), Some(*p), None),
                profiles::Target::File(path) => (Some(name), None, Some(path)),
            }
        } else {
            (None, profile, None)
        };
        if let Some(profile) = profile {
            if !["postgresql", "sqlserver", "mysql", "mariadb"].contains(&profile.engine.as_str())
                || profile.host.len() > 253
                || profile
                    .tls_server_name
                    .as_ref()
                    .is_some_and(|s| s.len() > 253)
                || profile.password.len() > 16_384
                || profile.database.len() > 512
                || profile.user.len() > 512
                || profile
                    .ca_pem
                    .as_ref()
                    .is_some_and(|cert| cert.len() > 128 * 1024)
            {
                return Err("Invalid server profile".into());
            }
            let name = name.unwrap_or_else(|| format!("{} · {}", profile.database, profile.host));
            let resources = owner
                .path()
                .resource_dir()
                .map_err(|_| "Missing application resources")?
                .join("database");
            let (worker, stop) = jdbc::Worker::connect(&resources, json!(profile))?;
            Ok(Some((name, Driver::Jdbc(worker), Stop::Jdbc(stop))))
        } else {
            let path = if let Some(path) = file {
                path
            } else {
                let Some(file) = owner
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
                file.into_path()
                    .map_err(|_| "Choose a local database file")?
            };
            let db = sqlite::open(&path, writable)?;
            let stop = Stop::Sqlite(db.get_interrupt_handle());
            Ok(Some((
                name.unwrap_or_else(|| {
                    path.file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned()
                }),
                Driver::Sqlite(db),
                stop,
            )))
        }
    })
    .await
    .map_err(|_| "Database connection task failed")??;
    let Some((name, driver, stop)) = opened else {
        return Ok(None);
    };
    let state = app.state::<Sessions>();
    let mut connections = state
        .sessions
        .lock()
        .map_err(|_| "Database service unavailable")?;
    access(&app, &webview)?;
    if generation != state.generation.load(Ordering::SeqCst) {
        return Err("The workspace locked while connecting".into());
    }
    if connections.len() >= 8 {
        return Err("Close a connection before opening another".into());
    }
    let id = Uuid::new_v4().to_string();
    connections.insert(
        id.clone(),
        Arc::new(Session {
            driver: Mutex::new(driver),
            stop,
            closed: AtomicBool::new(false),
        }),
    );
    Ok(Some(Opened { id, name }))
}

#[tauri::command]
pub async fn database_request(
    app: AppHandle,
    webview: Webview,
    id: String,
    op: String,
    sql: String,
    parameters: Vec<sqlite::Cell>,
) -> Result<Value, String> {
    access(&app, &webview)?;
    if sql.len() > 1024 * 1024 || parameters.len() > 2048 {
        return Err("Database request is too large".into());
    }
    let state = app.state::<Sessions>();
    let session = state
        .sessions
        .lock()
        .map_err(|_| "Database service unavailable")?
        .get(&id)
        .cloned()
        .ok_or("Database connection closed")?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut driver = session.driver.try_lock().map_err(|_| "Connection busy")?;
        if session.closed.load(Ordering::Acquire) {
            return Err("Database connection closed".into());
        }
        match &mut *driver {
            Driver::Sqlite(db) => {
                let deadline = Instant::now() + Duration::from_secs(60);
                let active = Arc::downgrade(&session);
                db.progress_handler(
                    2000,
                    Some(move || {
                        Instant::now() >= deadline
                            || active
                                .upgrade()
                                .is_none_or(|s| s.closed.load(Ordering::Acquire))
                    }),
                )
                .map_err(|e| e.to_string())?;
                match op.as_str() {
                    "query" => sqlite::run(db, &sql, &parameters).map(|set| json!([set])),
                    "script" => sqlite::script(db, &sql).map(|count| json!(count)),
                    "begin" | "commit" | "rollback" => {
                        let command = match op.as_str() {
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
            Driver::Jdbc(worker) => match op.as_str() {
                "query" => worker.request(&json!({"op":"query","sql":sql,"parameters":parameters})),
                "begin" | "commit" | "rollback" => {
                    jdbc::transaction(worker, &op).map(|_| Value::Null)
                }
                _ => Err("Invalid database operation".into()),
            },
        }
    })
    .await
    .map_err(|_| "Database query task failed")??;
    access(&app, &webview)?;
    Ok(result)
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
        .sessions
        .lock()
        .map_err(|_| "Database service unavailable")?
        .get(&id)
        .cloned()
        .ok_or("Connection closed")?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut driver=session.driver.try_lock().map_err(|_|"Connection busy")?;
        if session.closed.load(Ordering::Acquire) {return Err("Connection closed".into());}
        let parent=path.parent().ok_or("Export directory required")?;
        let mut temp=tempfile::NamedTempFile::new_in(parent).map_err(|e|e.to_string())?;
        let count=match &mut *driver {
            Driver::Sqlite(db)=>{
                if let (Ok(dest),Some(database))=(path.canonicalize(),db.path()) {
                    if std::path::Path::new(database).canonicalize().ok().as_ref()==Some(&dest) {return Err("Choose a different file from the open database".into());}
                }
                let active=Arc::downgrade(&session);
                db.progress_handler(2000,Some(move ||active.upgrade().is_none_or(|s|s.closed.load(Ordering::Acquire)))).map_err(|e|e.to_string())?;
                let mut out=std::io::BufWriter::new(temp.as_file_mut());
                let n=export::sqlite(db,&mut out,&schema,&table,&format)?;
                std::io::Write::flush(&mut out).map_err(|e|e.to_string())?;
                n
            }
            Driver::Jdbc(worker)=>worker.request(&json!({"op":"export","path":temp.path(),"schema":schema,"table":table,"format":format}))?.as_u64().ok_or("Invalid export result")?,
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
    let entry = state
        .sessions
        .lock()
        .map_err(|_| "Database service unavailable")?
        .remove(&id);
    if let Some(session) = entry {
        tauri::async_runtime::spawn_blocking(move || session.close())
            .await
            .map_err(|_| "Database disconnect failed")?;
    }
    Ok(())
}
