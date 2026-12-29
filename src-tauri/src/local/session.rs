use crate::commands::wsl;
use crate::error::{AppError, ErrorCode};
use crate::local::flatpak;
use crate::shell_integration;
use crate::terminal_output::{emit_closed, emit_output, TerminalOutputs};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync;

pub struct LocalSession {
    pub input_tx: std::sync::mpsc::SyncSender<Vec<u8>>,
    pub master: SharedMaster,
    pub child: SharedChild,
    pub tempfiles: Vec<PathBuf>,
    pub(crate) startup_gate: SharedStartupGate,
    startup_done: Option<sync::watch::Receiver<()>>,
}

/// Prompt readiness shared by the reader thread and the startup-command thread.
/// Any user input also wakes the waiter so a pending startup command is skipped.
#[derive(Default)]
pub(crate) struct StartupGate {
    ready: bool,
    user_typed: bool,
}

type SharedStartupGate = Arc<(Mutex<StartupGate>, Condvar)>;
/// The spawn each open session id currently belongs to.
type Generations = Arc<Mutex<HashMap<String, u64>>>;

type SharedChild = Arc<Mutex<Box<dyn portable_pty::Child + Send + Sync>>>;
type SharedMaster = Arc<Mutex<Option<Box<dyn portable_pty::MasterPty + Send>>>>;

const EXIT_REAP_WAIT: Duration = Duration::from_secs(2);
/// A shell without a prompt marker still gets its startup command after its first output.
const STARTUP_COMMAND_FALLBACK: Duration = Duration::from_millis(5000);
/// A shell that is expected to send a prompt marker may be waiting on rc input
/// (e.g. an ssh-add passphrase), so wait much longer before falling back.
const STARTUP_COMMAND_MARKER_WAIT: Duration = Duration::from_secs(300);
static NEXT_GENERATION: AtomicU64 = AtomicU64::new(1);

fn replace_home_var(input: &str, var: &str, home: &str) -> String {
    let mut out = String::with_capacity(input.len() + home.len());
    let mut rest = input;
    while let Some(pos) = rest.find(var) {
        out.push_str(&rest[..pos]);
        let after = &rest[pos + var.len()..];
        // Only a path boundary after the variable; `$HOMEBREW_PREFIX` stays intact.
        let boundary = after.is_empty() || after.starts_with('/') || after.starts_with('\\');
        if boundary {
            out.push_str(home);
        } else {
            out.push_str(var);
        }
        rest = after;
    }
    out.push_str(rest);
    out
}

/// `~`, `$HOME` and `${HOME}` in a configured working directory.
fn expand_home(path: &str, home: Option<&str>) -> String {
    let Some(home) = home.filter(|h| !h.is_empty()) else {
        return path.to_string();
    };
    let trimmed = path.trim();
    if trimmed == "~" {
        return home.to_string();
    }
    if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        return format!("{}/{}", home.trim_end_matches(['/', '\\']), rest);
    }
    let after_braced = replace_home_var(trimmed, "${HOME}", home);
    replace_home_var(&after_braced, "$HOME", home)
}

fn home_dir() -> Option<String> {
    #[cfg(windows)]
    {
        std::env::var("USERPROFILE")
            .ok()
            .or_else(|| std::env::var("HOME").ok())
    }
    #[cfg(not(windows))]
    {
        std::env::var("HOME").ok()
    }
}

fn is_wsl_shell(shell: &str) -> bool {
    cfg!(windows)
        && std::path::Path::new(shell)
            .file_stem()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case("wsl"))
}

/// `~`, `$HOME` and `/` paths belong to the distro; anything else is a Windows path.
fn is_distro_path(dir: &str) -> bool {
    dir.starts_with(['/', '~', '$'])
}

/// Expands `dir` and checks it where the shell will run: the distro, the Flatpak host or here.
async fn resolve_dir(dir: &str, in_wsl: bool) -> (String, bool) {
    let dir = dir.trim();
    if in_wsl && is_distro_path(dir) {
        let home = wsl::exec_in_default(&["printenv", "HOME"])
            .await
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
        let dir = expand_home(dir, home.as_deref());
        let exists = wsl::exec_in_default(&["test", "-d", &dir]).await.is_some();
        return (dir, exists);
    }
    let dir = expand_home(dir, home_dir().as_deref());
    let exists = if flatpak::spawns_on_host() {
        flatpak::host_test("-d", &dir).await
    } else {
        std::path::Path::new(&dir).is_dir()
    };
    (dir, exists)
}

/// Expand and check a saved host's configured working directory. A missing
/// configured directory stops the spawn; an absent configured directory falls
/// back to the tracked one when it exists, else to home.
async fn saved_host_cwd(
    configured: Option<String>,
    tracked: Option<String>,
    in_wsl: bool,
) -> Result<Option<String>, AppError> {
    let set = |dir: &String| !dir.trim().is_empty();
    if let Some(dir) = configured.filter(set) {
        let (dir, exists) = resolve_dir(&dir, in_wsl).await;
        if !exists {
            return Err(AppError::coded(
                ErrorCode::LocalHostWorkingDirectoryNotFound,
                format!("The local host's working directory does not exist: {dir}"),
            )
            .with_param("path", dir));
        }
        return Ok(Some(dir));
    }
    if let Some(dir) = tracked.filter(set) {
        let (dir, exists) = resolve_dir(&dir, in_wsl).await;
        if exists {
            return Ok(Some(dir));
        }
    }
    let (home, exists) = resolve_dir("~", in_wsl).await;
    Ok(exists.then_some(home))
}

/// Generation-aware guard so a stale reader thread of a replaced session never
/// emits output or a close event for the new one.
fn is_current(generations: &Generations, session_id: &str, generation: u64) -> bool {
    generations
        .lock()
        .map(|g| g.get(session_id) == Some(&generation))
        .unwrap_or(false)
}

/// Feed a chunk into `probe` and report whether `marker` has now appeared,
/// possibly split across chunks. Keeps just enough tail for the next chunk.
fn saw_marker(probe: &mut Vec<u8>, chunk: &[u8], marker: &[u8]) -> bool {
    probe.extend_from_slice(chunk);
    if probe.windows(marker.len()).any(|w| w == marker) {
        return true;
    }
    if probe.len() >= marker.len() {
        let keep = marker.len().saturating_sub(1);
        let drop = probe.len() - keep;
        probe.drain(..drop);
    }
    false
}

/// The bytes typed into the shell for a startup command. Enter in a terminal is `\r`.
fn startup_command_input(command: &str) -> Vec<u8> {
    let mut bytes = command.as_bytes().to_vec();
    bytes.push(b'\r');
    bytes
}

/// Record input that waited on the startup command. Terminal replies (cursor
/// position, focus reports) also arrive here, but start with ESC and must not
/// count as the user typing.
fn note_user_input(gate: &SharedStartupGate, data: &[u8]) {
    if data.first() == Some(&0x1b) {
        return;
    }
    cancel_startup(gate);
}

/// Drops a startup command that has not been typed yet and ends its waiter.
fn cancel_startup(gate: &SharedStartupGate) {
    let (lock, wake) = &**gate;
    lock.lock().unwrap().user_typed = true;
    wake.notify_all();
}

/// Type the startup command once the shell is ready for input: its real prompt
/// marker when shell integration provides one, else its first output. A shell
/// without a marker hook still gets it after `wait`. With a marker expected,
/// a timeout drops the command (it could land in an editor or password prompt)
/// and calls `on_skipped`; any user input before then also skips the command.
/// The returned channel gets a value once the command was typed and closes either way.
fn send_startup_command(
    input_tx: std::sync::mpsc::SyncSender<Vec<u8>>,
    gate: SharedStartupGate,
    command: String,
    expect_marker: bool,
    wait: Duration,
    on_skipped: impl FnOnce() + Send + 'static,
) -> sync::watch::Receiver<()> {
    let (done_tx, done_rx) = sync::watch::channel(());
    std::thread::spawn(move || {
        let (lock, wake) = &*gate;
        let mut state = lock.lock().unwrap();
        let deadline = Instant::now() + wait;
        while !state.ready && !state.user_typed {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let (guard, outcome) = wake.wait_timeout(state, remaining).unwrap();
            state = guard;
            if outcome.timed_out() {
                break;
            }
        }
        let ready = state.ready;
        let typed = state.user_typed;
        drop(state);
        if typed {
            return;
        }
        if ready || !expect_marker {
            if input_tx.try_send(startup_command_input(&command)).is_ok() {
                let _ = done_tx.send(());
            }
        } else {
            on_skipped();
        }
    });
    done_rx
}

/// False when the startup command was dropped during this wait; an earlier drop no longer matters.
/// Closing the session is no drop. `generations` tells that from a reconnect, which has
/// no entry in the session map while it replaces the old session.
async fn startup_not_dropped(
    mut done: sync::watch::Receiver<()>,
    generations: &Generations,
    id: &str,
) -> bool {
    done.has_changed().is_err()
        || done.changed().await.is_ok()
        || !generations.lock().unwrap().contains_key(id)
}

/// Replaced with the path of the temporary key file when a local command tab
/// (e.g. a local sftp client) needs a key passed to an external executable.
const KEY_FILE_PLACEHOLDER: &str = "{keyFile}";
const KEY_FILE_PREFIX: &str = "voltius-local-key-";

fn replace_key_placeholder(args: &mut [String], key_path: &str) {
    for arg in args {
        if arg.contains(KEY_FILE_PLACEHOLDER) {
            *arg = arg.replace(KEY_FILE_PLACEHOLDER, key_path);
        }
    }
}

/// Writes the key a local command is given to a private temp file: vault-held key material,
/// or the public key of one the SSH agent holds.
fn write_key_file(
    dir: &std::path::Path,
    session_id: &str,
    content: &str,
) -> Result<PathBuf, String> {
    use std::io::Write;
    let path = dir.join(format!("{KEY_FILE_PREFIX}{session_id}"));
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts
        .open(&path)
        .map_err(|e| format!("Failed to create key file: {e}"))?;
    if let Err(e) = file.write_all(content.as_bytes()).and_then(|_| {
        // OpenSSH rejects a key file without a trailing newline.
        if content.ends_with('\n') {
            Ok(())
        } else {
            file.write_all(b"\n")
        }
    }) {
        drop(file);
        let _ = std::fs::remove_file(&path);
        return Err(format!("Failed to write key file: {e}"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // The open-mode is filtered by umask; enforce the exact 0600 afterwards.
        if let Err(e) = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)) {
            let _ = std::fs::remove_file(&path);
            return Err(format!("Failed to secure key file: {e}"));
        }
    }
    Ok(path)
}

/// Removes any key files a previous run left behind (crash, force-quit).
fn sweep_key_files_in(dir: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if !entry
            .file_name()
            .to_string_lossy()
            .starts_with(KEY_FILE_PREFIX)
        {
            continue;
        }
        let path = entry.path();
        let _ = if path.is_dir() {
            std::fs::remove_dir_all(&path)
        } else {
            std::fs::remove_file(&path)
        };
    }
}

pub fn sweep_stale_key_files(app: &AppHandle) {
    if let Some(dir) = flatpak::host_visible_temp_dir() {
        sweep_key_files_in(&dir);
    }
    if let Ok(dir) = crate::scratch::app_scratch_dir(app) {
        sweep_key_files_in(&dir);
    }
}

// The pty can hit EOF just before the child is reaped; an unknown status counts
// as unclean so the tab stays open with whatever the shell printed.
pub(crate) fn exited_cleanly(child: &SharedChild, wait: Duration) -> bool {
    let deadline = Instant::now() + wait;
    loop {
        match child.lock().unwrap().try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if Instant::now() < deadline => {}
            _ => return false,
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

// ConPTY keeps the output pipe open after the shell exits, so the reader never
// sees EOF until the pseudoconsole is closed by dropping the master.
#[cfg(windows)]
fn close_console_on_exit(child: &SharedChild, master: SharedMaster) {
    use std::os::windows::io::{AsRawHandle, BorrowedHandle};
    use windows_sys::Win32::System::Threading::{WaitForSingleObject, INFINITE};
    let Some(raw) = child.lock().unwrap().as_raw_handle() else {
        return;
    };
    let Ok(process) = unsafe { BorrowedHandle::borrow_raw(raw) }.try_clone_to_owned() else {
        return;
    };
    std::thread::spawn(move || {
        unsafe { WaitForSingleObject(process.as_raw_handle() as _, INFINITE) };
        master.lock().unwrap().take();
    });
}

pub struct LocalSessionManager {
    sessions: Arc<sync::Mutex<HashMap<String, LocalSession>>>,
    generations: Generations,
}

/// Boot the default WSL distro before attaching so an interactive session doesn't
/// race its cold start. Runs hidden (no console window) and ignores failures and hangs.
#[cfg(windows)]
async fn prewarm_wsl(wsl_path: &str) {
    use crate::commands::win_proc;
    let mut cmd = tokio::process::Command::new(wsl_path);
    cmd.args(["--", "true"]);
    win_proc::prevent_visible_child_window(&mut cmd);
    wsl::output_within(cmd, wsl::BOOT_TIMEOUT).await;
}

impl LocalSessionManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(sync::Mutex::new(HashMap::new())),
            generations: Arc::new(std::sync::Mutex::new(HashMap::new())),
        }
    }

    pub async fn spawn(
        &self,
        app: AppHandle,
        session_id: String,
        cols: u16,
        rows: u16,
        shell: Option<String>,
        cwd: Option<String>,
        fallback_cwd: Option<String>,
        shell_integration_enabled: bool,
        args: Option<Vec<String>>,
        env_extra: Option<HashMap<String, String>>,
        key_content: Option<String>,
        startup_command: Option<String>,
        saved_host: bool,
    ) -> Result<(), AppError> {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| AppError::Msg(format!("Failed to open PTY: {e}")))?;

        let shell = shell.unwrap_or_else(|| {
            #[cfg(windows)]
            {
                std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".to_string())
            }
            #[cfg(not(windows))]
            {
                flatpak::spawns_on_host()
                    .then(flatpak::host_login_shell)
                    .flatten()
                    .or_else(|| std::env::var("SHELL").ok())
                    .unwrap_or_else(|| "/bin/bash".to_string())
            }
        });

        // A Stopped WSL distro cold-boots on its first invocation; the
        // interactive `</dev/tty` attach can race that boot and hang with a
        // blank terminal. Pre-warm the default distro with a throwaway command
        // (the equivalent of a manual `wsl -- true`) so the PTY session below
        // attaches to an already-running distro. Best-effort: a failure here is
        // surfaced by the real launch instead.
        let in_wsl = is_wsl_shell(&shell);
        #[cfg(windows)]
        if in_wsl {
            prewarm_wsl(&shell).await;
        }
        let cwd = if saved_host {
            saved_host_cwd(cwd, fallback_cwd, in_wsl).await?
        } else {
            cwd
        };

        // Optional invisible OSC 7 injection via per-shell rcfile + custom
        // args. Falls back silently if the rcfile can't be written. A custom
        // command (args given) is not a shell, so it is spawned as-is.
        let command_mode = args.is_some();
        let wants_startup = startup_command
            .as_deref()
            .is_some_and(|c| !c.trim().is_empty());
        let integration = if shell_integration_enabled && !command_mode {
            shell_integration::prepare_local(&shell, &session_id, wants_startup)
                .ok()
                .flatten()
        } else {
            None
        };

        let mut tempfiles: Vec<PathBuf> = integration
            .as_ref()
            .map(|i| i.tempfiles.clone())
            .unwrap_or_default();
        let startup_marker: Option<Vec<u8>> = integration
            .as_ref()
            .and_then(|i| i.prompt_marker.map(|m| m.to_vec()));
        let (program, mut args, mut env) = match integration {
            Some(ref info) => (info.program.clone(), info.args.clone(), info.env.clone()),
            None => (shell, args.unwrap_or_default(), Vec::new()),
        };
        if saved_host && in_wsl {
            if let Some(dir) = cwd.as_deref().filter(|d| is_distro_path(d)) {
                args.splice(0..0, ["--cd".to_string(), dir.to_string()]);
            }
        }
        let uses_key = args.iter().any(|a| a.contains(KEY_FILE_PLACEHOLDER));
        let key_path = if uses_key {
            match key_content.filter(|c| !c.is_empty()) {
                Some(content) => {
                    let dir = match flatpak::host_visible_temp_dir() {
                        Some(dir) => dir,
                        None => crate::scratch::app_scratch_dir(&app).map_err(|e| {
                            AppError::Msg(format!("Failed to resolve the key temp dir: {e}"))
                        })?,
                    };
                    std::fs::create_dir_all(&dir).map_err(|e| {
                        AppError::Msg(format!("Failed to create the key temp dir: {e}"))
                    })?;
                    let path = write_key_file(&dir, &session_id, &content)?;
                    tempfiles.push(path.clone());
                    Some(path.to_string_lossy().into_owned())
                }
                None => None,
            }
        } else {
            None
        };
        if let Some(key_path) = key_path {
            replace_key_placeholder(&mut args, &key_path);
        }
        env.push(("TERM".into(), "xterm-256color".into()));
        if let Some(extra) = env_extra {
            for (k, v) in extra {
                env.push((k, v));
            }
        }

        let cmd = if flatpak::spawns_on_host() {
            flatpak::host_command(&program, &args, &env, cwd.as_deref())
        } else {
            let mut c = CommandBuilder::new(&program);
            c.args(&args);
            for (k, v) in &env {
                c.env(k, v);
            }
            // A directory that has since been removed would fail the spawn outright;
            // starting in the default one beats not starting at all.
            if let Some(dir) = cwd.filter(|d| std::path::Path::new(d).is_dir()) {
                c.cwd(dir);
            }
            c
        };

        let mut child = match pair.slave.spawn_command(cmd) {
            Ok(child) => child,
            Err(e) => {
                shell_integration::cleanup(&tempfiles);
                return Err(AppError::Msg(format!("Failed to spawn shell: {e}")));
            }
        };

        // Drop slave in parent so EOF propagates when child exits
        drop(pair.slave);

        let mut reader = match pair.master.try_clone_reader() {
            Ok(reader) => reader,
            Err(e) => {
                let _ = child.kill();
                shell_integration::cleanup(&tempfiles);
                return Err(AppError::Msg(format!("Failed to clone PTY reader: {e}")));
            }
        };

        let mut writer = match pair.master.take_writer() {
            Ok(writer) => writer,
            Err(e) => {
                let _ = child.kill();
                shell_integration::cleanup(&tempfiles);
                return Err(AppError::Msg(format!("Failed to take PTY writer: {e}")));
            }
        };

        let master = Arc::new(Mutex::new(Some(pair.master)));
        let child = Arc::new(Mutex::new(child));
        #[cfg(windows)]
        close_console_on_exit(&child, Arc::clone(&master));

        let (input_tx, input_rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(256);
        let generation = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
        self.generations
            .lock()
            .unwrap()
            .insert(session_id.clone(), generation);
        // The new PTY is up: now replace any old session for this id. Its reader
        // sees the new generation and drops stale output/close events.
        let previous = self.sessions.lock().await.remove(&session_id);
        if let Some(s) = previous {
            cancel_startup(&s.startup_gate);
            let _ = s.child.lock().unwrap().kill();
            // A retry reuses the session id, so the new spawn's temp files live at
            // the same paths; only remove files the new session does not own.
            let stale: Vec<PathBuf> = s
                .tempfiles
                .into_iter()
                .filter(|f| !tempfiles.contains(f))
                .collect();
            shell_integration::cleanup(&stale);
        }

        // The banner and first prompt arrive before the terminal has subscribed.
        app.state::<TerminalOutputs>().gate(&session_id);
        let startup_gate: SharedStartupGate =
            Arc::new((Mutex::new(StartupGate::default()), Condvar::new()));
        let startup_gate_r = Arc::clone(&startup_gate);
        let app_r = app.clone();
        let id_r = session_id.clone();
        let child_r = Arc::clone(&child);
        let cleanup_files = tempfiles.clone();
        let generations_r = Arc::clone(&self.generations);
        let marker_expected = startup_marker.is_some();
        // Writer thread — channel input → PTY
        std::thread::spawn(move || {
            while let Ok(data) = input_rx.recv() {
                if writer.write_all(&data).is_err() {
                    break;
                }
            }
        });

        // Type the startup command once the real prompt is ready, not on the
        // first escape sequence an rc file may print.
        let startup_done = startup_command
            .map(|c| c.trim().to_string())
            .filter(|c| !c.is_empty())
            .map(|command| {
                let app_skipped = app.clone();
                let id_skipped = session_id.clone();
                send_startup_command(
                    input_tx.clone(),
                    Arc::clone(&startup_gate),
                    command,
                    marker_expected,
                    if marker_expected {
                        STARTUP_COMMAND_MARKER_WAIT
                    } else {
                        STARTUP_COMMAND_FALLBACK
                    },
                    move || {
                        let _ =
                            app_skipped.emit(&format!("local-startup-skipped-{id_skipped}"), ());
                    },
                )
            });

        let session = LocalSession {
            input_tx,
            master,
            child,
            tempfiles,
            startup_gate,
            startup_done,
        };
        self.sessions.lock().await.insert(session_id, session);

        // Last: an answer to the first output needs the session registered.
        std::thread::spawn(move || {
            let mut buf = vec![0u8; 8192];
            let mut probe = Vec::new();
            loop {
                if !is_current(&generations_r, &id_r, generation) {
                    break;
                }
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => {
                        cancel_startup(&startup_gate_r);
                        // A stale reader shares temp paths with its replacement and
                        // must not remove them.
                        if is_current(&generations_r, &id_r, generation) {
                            emit_closed(&app_r, &id_r, exited_cleanly(&child_r, EXIT_REAP_WAIT));
                            // The child is gone: remove its key file even if the tab stays open.
                            shell_integration::cleanup(&cleanup_files);
                        }
                        break;
                    }
                    Ok(n) => {
                        if !is_current(&generations_r, &id_r, generation) {
                            break;
                        }
                        emit_output(&app_r, &id_r, &buf[..n]);
                        let (lock, wake) = &*startup_gate_r;
                        let mut state = lock.lock().unwrap();
                        if !state.ready {
                            let ready = match startup_marker.as_deref() {
                                Some(marker) => saw_marker(&mut probe, &buf[..n], marker),
                                // Shells without a prompt hook use their first output.
                                None => true,
                            };
                            if ready {
                                state.ready = true;
                                wake.notify_all();
                            }
                        }
                    }
                }
            }
        });
        Ok(())
    }

    /// Resolves once no startup command is waiting to be typed: false when this
    /// wait ended because an open session dropped it.
    pub async fn startup_settled(&self, id: &str) -> bool {
        let done = self
            .sessions
            .lock()
            .await
            .get(id)
            .and_then(|s| s.startup_done.clone());
        match done {
            Some(done) => startup_not_dropped(done, &self.generations, id).await,
            None => true,
        }
    }

    pub async fn send_data(&self, id: &str, data: Vec<u8>) -> Result<(), String> {
        let sessions = self.sessions.lock().await;
        let session = sessions.get(id).ok_or("Session not found")?;
        note_user_input(&session.startup_gate, &data);
        session
            .input_tx
            .try_send(data)
            .map_err(|e| format!("Send failed: {e}"))
    }

    pub async fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let master = {
            let sessions = self.sessions.lock().await;
            let session = sessions.get(id).ok_or("Session not found")?;
            Arc::clone(&session.master)
        };
        let guard = master.lock().unwrap();
        let Some(pty) = guard.as_ref() else {
            return Ok(());
        };
        pty.resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())
    }

    pub async fn disconnect(&self, app: &AppHandle, id: &str) -> Result<(), String> {
        let removed = {
            let mut sessions = self.sessions.lock().await;
            sessions.remove(id)
        };
        self.generations.lock().unwrap().remove(id);
        app.state::<TerminalOutputs>().remove(id);
        if let Some(s) = removed {
            cancel_startup(&s.startup_gate);
            let _ = s.child.lock().unwrap().kill();
            shell_integration::cleanup(&s.tempfiles);
        }
        Ok(())
    }
}

#[cfg(test)]
mod rule_tests {
    use super::*;

    #[test]
    fn expands_home_in_working_directory() {
        assert_eq!(expand_home("~", Some("/Users/me")), "/Users/me");
        assert_eq!(expand_home("~/work", Some("/Users/me")), "/Users/me/work");
        assert_eq!(
            expand_home("$HOME/work", Some("/Users/me")),
            "/Users/me/work"
        );
        assert_eq!(
            expand_home("${HOME}/work", Some("/Users/me")),
            "/Users/me/work"
        );
        assert_eq!(expand_home("/tmp", Some("/Users/me")), "/tmp");
        assert_eq!(expand_home("~/work", None), "~/work");
    }

    #[test]
    fn home_expansion_stops_at_a_path_boundary() {
        assert_eq!(
            expand_home("$HOMEBREW_PREFIX/bin", Some("/Users/me")),
            "$HOMEBREW_PREFIX/bin"
        );
        assert_eq!(
            expand_home("${HOME_BREW}/bin", Some("/Users/me")),
            "${HOME_BREW}/bin"
        );
        assert_eq!(
            expand_home("$HOME/bin/$HOME", Some("/Users/me")),
            "/Users/me/bin//Users/me"
        );
    }

    #[test]
    fn startup_command_ends_with_enter() {
        assert_eq!(startup_command_input("tmux attach"), b"tmux attach\r");
    }

    #[test]
    fn startup_command_waits_for_prompt_ready() {
        let (tx, rx) = std::sync::mpsc::sync_channel(4);
        let gate: SharedStartupGate =
            Arc::new((Mutex::new(StartupGate::default()), Condvar::new()));
        send_startup_command(
            tx,
            Arc::clone(&gate),
            "tmux attach -t first".into(),
            true,
            Duration::from_secs(5),
            || {},
        );
        std::thread::sleep(Duration::from_millis(50));
        assert!(rx.try_recv().is_err());

        let (lock, wake) = &*gate;
        lock.lock().unwrap().ready = true;
        wake.notify_all();

        assert_eq!(
            rx.recv_timeout(Duration::from_secs(2)).unwrap(),
            b"tmux attach -t first\r"
        );
    }

    #[test]
    fn startup_command_is_dropped_when_the_marker_times_out() {
        let (tx, rx) = std::sync::mpsc::sync_channel(4);
        let gate: SharedStartupGate =
            Arc::new((Mutex::new(StartupGate::default()), Condvar::new()));
        let skipped = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let skipped_c = Arc::clone(&skipped);
        send_startup_command(
            tx,
            gate,
            "tmux attach -t first".into(),
            true,
            Duration::from_millis(30),
            move || skipped_c.store(true, std::sync::atomic::Ordering::SeqCst),
        );
        std::thread::sleep(Duration::from_millis(150));
        assert!(rx.try_recv().is_err());
        assert!(skipped.load(std::sync::atomic::Ordering::SeqCst));
    }

    #[test]
    fn startup_command_is_skipped_once_the_user_types() {
        let (tx, rx) = std::sync::mpsc::sync_channel(4);
        let gate: SharedStartupGate =
            Arc::new((Mutex::new(StartupGate::default()), Condvar::new()));
        let skipped = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let skipped_c = Arc::clone(&skipped);
        send_startup_command(
            tx,
            Arc::clone(&gate),
            "tmux attach -t first".into(),
            true,
            Duration::from_secs(5),
            move || skipped_c.store(true, std::sync::atomic::Ordering::SeqCst),
        );
        std::thread::sleep(Duration::from_millis(30));
        note_user_input(&gate, b"a");
        std::thread::sleep(Duration::from_millis(80));
        assert!(rx.try_recv().is_err());
        assert!(!skipped.load(std::sync::atomic::Ordering::SeqCst));
    }

    #[test]
    fn terminal_replies_do_not_skip_the_startup_command() {
        let (tx, rx) = std::sync::mpsc::sync_channel(4);
        let gate: SharedStartupGate =
            Arc::new((Mutex::new(StartupGate::default()), Condvar::new()));
        send_startup_command(
            tx,
            Arc::clone(&gate),
            "tmux attach -t first".into(),
            true,
            Duration::from_secs(5),
            || panic!("terminal replies are not user input"),
        );
        // ConPTY sends ESC[6n before the shell starts and xterm.js answers
        // ESC[1;1R; focus reports arrive as ESC[I.
        note_user_input(&gate, b"\x1b[1;1R");
        note_user_input(&gate, b"\x1b[I");
        {
            let (lock, wake) = &*gate;
            lock.lock().unwrap().ready = true;
            wake.notify_all();
        }
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(2)).unwrap(),
            b"tmux attach -t first\r"
        );
    }

    #[test]
    fn startup_command_without_a_marker_still_gets_its_fallback() {
        let (tx, rx) = std::sync::mpsc::sync_channel(4);
        let gate: SharedStartupGate =
            Arc::new((Mutex::new(StartupGate::default()), Condvar::new()));
        send_startup_command(
            tx,
            gate,
            "tmux attach -t first".into(),
            false,
            Duration::from_millis(30),
            || panic!("a shell without a marker should still get the command"),
        );
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(2)).unwrap(),
            b"tmux attach -t first\r"
        );
    }

    /// An open session "s" whose startup command still waits for the prompt.
    fn pending_startup() -> (
        SharedStartupGate,
        std::sync::mpsc::Receiver<Vec<u8>>,
        sync::watch::Receiver<()>,
        Generations,
    ) {
        let (tx, rx) = std::sync::mpsc::sync_channel(4);
        let gate: SharedStartupGate =
            Arc::new((Mutex::new(StartupGate::default()), Condvar::new()));
        let done = send_startup_command(
            tx,
            Arc::clone(&gate),
            "tmux attach".into(),
            true,
            Duration::from_secs(30),
            || panic!("the marker wait must not time out"),
        );
        let generations = Arc::new(Mutex::new(HashMap::from([("s".to_string(), 1u64)])));
        (gate, rx, done, generations)
    }

    /// A snippet that is already waiting for the startup command when this returns.
    async fn waiting_snippet(
        done: &sync::watch::Receiver<()>,
        generations: &Generations,
    ) -> tokio::task::JoinHandle<bool> {
        let (done, generations) = (done.clone(), Arc::clone(generations));
        let waiting =
            tokio::spawn(async move { startup_not_dropped(done, &generations, "s").await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!waiting.is_finished());
        waiting
    }

    #[tokio::test]
    async fn startup_is_settled_only_after_the_command_is_queued() {
        let (gate, rx, done, generations) = pending_startup();
        let waiting = waiting_snippet(&done, &generations).await;

        gate.0.lock().unwrap().ready = true;
        gate.1.notify_all();
        assert!(waiting.await.unwrap());
        assert_eq!(rx.try_recv().unwrap(), b"tmux attach\r");
        assert!(startup_not_dropped(done, &generations, "s").await);
    }

    #[tokio::test]
    async fn only_a_wait_that_saw_the_drop_reports_it() {
        let (gate, rx, done, generations) = pending_startup();
        let waiting = waiting_snippet(&done, &generations).await;

        cancel_startup(&gate);
        assert!(!waiting.await.unwrap());
        assert!(rx.try_recv().is_err());
        assert!(startup_not_dropped(done, &generations, "s").await);
    }

    #[tokio::test]
    async fn a_reconnect_drops_a_waiting_snippet_but_a_close_does_not() {
        // Same order as `spawn` and `disconnect`: the generation first, then the cancel.
        for (next, sent) in [(Some(2), false), (None, true)] {
            let (gate, _rx, done, generations) = pending_startup();
            let waiting = waiting_snippet(&done, &generations).await;
            {
                let mut generations = generations.lock().unwrap();
                match next {
                    Some(generation) => generations.insert("s".to_string(), generation),
                    None => generations.remove("s"),
                };
            }
            cancel_startup(&gate);
            assert_eq!(waiting.await.unwrap(), sent, "{next:?}");
        }
    }

    #[test]
    fn distro_paths_are_told_from_windows_paths() {
        for dir in ["/home/me/work", "~", "~/work", "$HOME/work", "${HOME}/work"] {
            assert!(is_distro_path(dir), "{dir}");
        }
        for dir in [r"C:\work", r"\\wsl.localhost\Ubuntu\home\me"] {
            assert!(!is_distro_path(dir), "{dir}");
        }
    }

    #[tokio::test]
    #[allow(clippy::disallowed_methods)]
    async fn saved_host_cwd_must_exist() {
        let missing =
            std::env::temp_dir().join(format!("voltius-missing-cwd-{}", uuid::Uuid::new_v4()));
        let err = saved_host_cwd(Some(missing.to_string_lossy().into_owned()), None, false)
            .await
            .unwrap_err();
        assert_eq!(
            err.code(),
            Some(ErrorCode::LocalHostWorkingDirectoryNotFound)
        );

        let dir = std::env::temp_dir();
        let dir_str = dir.to_string_lossy().into_owned();
        // A configured directory wins and must exist.
        assert_eq!(
            saved_host_cwd(
                Some(dir_str.clone()),
                Some("/definitely/missing".into()),
                false
            )
            .await
            .unwrap(),
            Some(dir_str.clone())
        );
        // Without a configured directory the tracked one is used when it exists.
        assert_eq!(
            saved_host_cwd(None, Some(dir_str.clone()), false)
                .await
                .unwrap(),
            Some(dir_str)
        );
    }

    #[test]
    fn stale_generation_is_not_current() {
        let generations = Arc::new(Mutex::new(HashMap::from([("s".to_string(), 2u64)])));
        assert!(is_current(&generations, "s", 2));
        assert!(!is_current(&generations, "s", 1));
        assert!(!is_current(&generations, "other", 2));
    }

    #[test]
    fn prompt_marker_may_split_across_reads() {
        let marker = shell_integration::PROMPT_READY_MARKER;
        let mut probe = Vec::new();
        assert!(!saw_marker(&mut probe, b"rc output \x1b]133;A\x07", marker));
        let split = marker.len() / 2;
        assert!(!saw_marker(&mut probe, &marker[..split], marker));
        assert!(saw_marker(&mut probe, &marker[split..], marker));
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    // The master is returned so it outlives the child: dropping it hangs the
    // pty up and the child dies of SIGHUP before running its script.
    fn spawn_sh(script: &str) -> (Box<dyn portable_pty::MasterPty + Send>, SharedChild) {
        let pair = native_pty_system()
            .openpty(PtySize::default())
            .expect("openpty");
        let mut cmd = CommandBuilder::new("sh");
        cmd.args(["-c", script]);
        let child = pair.slave.spawn_command(cmd).expect("spawn sh");
        (pair.master, Arc::new(Mutex::new(child)))
    }

    #[test]
    fn replaces_the_key_placeholder_in_args() {
        let mut args = vec![
            "-i".to_string(),
            KEY_FILE_PLACEHOLDER.to_string(),
            "host".to_string(),
        ];
        replace_key_placeholder(&mut args, "/tmp/key");
        assert_eq!(
            args,
            ["-i", "/tmp/key", "host"]
                .iter()
                .map(|s| s.to_string())
                .collect::<Vec<_>>()
        );
    }

    #[cfg(unix)]
    #[test]
    fn writes_the_key_file_private_and_removes_it_on_cleanup() {
        use std::os::unix::fs::PermissionsExt;
        #[allow(clippy::disallowed_methods)] // tests run on desktop
        let dir = std::env::temp_dir();
        let id = format!("test-{}", std::process::id());
        let path = write_key_file(&dir, &id, "PRIVATE KEY").expect("key file");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "PRIVATE KEY\n");
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        shell_integration::cleanup(std::slice::from_ref(&path));
        assert!(!path.exists());
    }

    #[test]
    fn key_file_gets_exactly_one_trailing_newline() {
        #[allow(clippy::disallowed_methods)] // tests run on desktop
        let dir = std::env::temp_dir().join(format!("voltius-key-nl-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let added = write_key_file(&dir, "added", "KEY").unwrap();
        let kept = write_key_file(&dir, "kept", "KEY\n").unwrap();
        assert_eq!(std::fs::read_to_string(&added).unwrap(), "KEY\n");
        assert_eq!(std::fs::read_to_string(&kept).unwrap(), "KEY\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sweep_removes_stale_key_files_only() {
        #[allow(clippy::disallowed_methods)] // tests run on desktop
        let dir = std::env::temp_dir().join(format!("voltius-key-sweep-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let stale = write_key_file(&dir, "stale", "KEY").unwrap();
        let other = dir.join("keep-me");
        std::fs::write(&other, "x").unwrap();
        sweep_key_files_in(&dir);
        assert!(!stale.exists());
        assert!(other.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_zero_exit_is_clean() {
        let (_master, child) = spawn_sh("exit 0");
        assert!(exited_cleanly(&child, Duration::from_secs(5)));
    }

    #[test]
    fn a_failing_shell_is_not_clean() {
        let (_master, child) = spawn_sh("exit 3");
        assert!(!exited_cleanly(&child, Duration::from_secs(5)));
    }

    #[test]
    fn a_child_still_running_when_the_wait_ends_is_not_clean() {
        let (_master, child) = spawn_sh("sleep 5");
        assert!(!exited_cleanly(&child, Duration::from_millis(100)));
        let _ = child.lock().unwrap().kill();
    }
}
