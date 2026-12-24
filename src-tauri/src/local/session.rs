use crate::local::flatpak;
use crate::shell_integration;
use crate::terminal_output::{emit_closed, emit_output, TerminalOutputs};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tokio::sync;

pub struct LocalSession {
    pub input_tx: std::sync::mpsc::SyncSender<Vec<u8>>,
    pub master: SharedMaster,
    pub child: SharedChild,
    pub tempfiles: Vec<PathBuf>,
}

type SharedChild = Arc<Mutex<Box<dyn portable_pty::Child + Send + Sync>>>;
type SharedMaster = Arc<Mutex<Option<Box<dyn portable_pty::MasterPty + Send>>>>;

const EXIT_REAP_WAIT: Duration = Duration::from_secs(2);
/// A silent shell gets its startup command after this long even with no output.
const STARTUP_COMMAND_FALLBACK: Duration = Duration::from_millis(1500);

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
    trimmed.replace("${HOME}", home).replace("$HOME", home)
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

/// The bytes typed into the shell for a startup command. Enter in a terminal is `\r`.
fn startup_command_input(command: &str) -> Vec<u8> {
    let mut bytes = command.as_bytes().to_vec();
    bytes.push(b'\r');
    bytes
}

/// Type the startup command once the shell has produced its first output, so it
/// is not dropped while the shell is still setting up its terminal. A shell that
/// stays silent still gets it after `wait`.
fn send_startup_command(
    input_tx: std::sync::mpsc::SyncSender<Vec<u8>>,
    first_output: Arc<(Mutex<bool>, Condvar)>,
    command: String,
    wait: Duration,
) {
    std::thread::spawn(move || {
        let (lock, wake) = &*first_output;
        let mut seen = lock.lock().unwrap();
        let deadline = Instant::now() + wait;
        while !*seen {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let (guard, outcome) = wake.wait_timeout(seen, remaining).unwrap();
            seen = guard;
            if outcome.timed_out() {
                break;
            }
        }
        drop(seen);
        let _ = input_tx.try_send(startup_command_input(&command));
    });
}

/// Replaced with the path of the temporary key file when a local command tab
/// (e.g. a local sftp client) needs a vault-held key passed to an external executable.
const KEY_FILE_PLACEHOLDER: &str = "{keyFile}";
const KEY_FILE_PREFIX: &str = "voltius-local-key-";

fn replace_key_placeholder(args: &mut [String], key_path: &str) {
    for arg in args {
        if arg.contains(KEY_FILE_PLACEHOLDER) {
            *arg = arg.replace(KEY_FILE_PLACEHOLDER, key_path);
        }
    }
}

/// Writes vault-held key material to a private temp file passed to the local command.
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
}

/// Boot the default WSL distro before attaching so an interactive session doesn't
/// race its cold start. Runs hidden (no console window) and ignores failures and hangs.
#[cfg(windows)]
async fn prewarm_wsl(wsl_path: &str) {
    use crate::commands::{win_proc, wsl};
    let mut cmd = tokio::process::Command::new(wsl_path);
    cmd.args(["--", "true"]);
    win_proc::prevent_visible_child_window(&mut cmd);
    wsl::output_within(cmd, wsl::BOOT_TIMEOUT).await;
}

impl LocalSessionManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(sync::Mutex::new(HashMap::new())),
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
        shell_integration_enabled: bool,
        args: Option<Vec<String>>,
        env_extra: Option<HashMap<String, String>>,
        key_content: Option<String>,
        startup_command: Option<String>,
    ) -> Result<(), String> {
        let cwd = cwd
            .map(|dir| expand_home(&dir, home_dir().as_deref()))
            .filter(|dir| !dir.is_empty());
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Failed to open PTY: {e}"))?;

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
        #[cfg(windows)]
        {
            let is_wsl = std::path::Path::new(&shell)
                .file_stem()
                .and_then(|s| s.to_str())
                .map(|s| s.eq_ignore_ascii_case("wsl"))
                .unwrap_or(false);
            if is_wsl {
                prewarm_wsl(&shell).await;
            }
        }

        // Optional invisible OSC 7 injection via per-shell rcfile + custom
        // args. Falls back silently if the rcfile can't be written. A custom
        // command (args given) is not a shell, so it is spawned as-is.
        let command_mode = args.is_some();
        let integration = if shell_integration_enabled && !command_mode {
            shell_integration::prepare_local(&shell, &session_id)
                .ok()
                .flatten()
        } else {
            None
        };

        let mut tempfiles: Vec<PathBuf> = integration
            .as_ref()
            .map(|i| i.tempfiles.clone())
            .unwrap_or_default();
        let (program, mut args, mut env) = match integration {
            Some(ref info) => (info.program.clone(), info.args.clone(), info.env.clone()),
            None => (shell, args.unwrap_or_default(), Vec::new()),
        };
        let uses_key = args.iter().any(|a| a.contains(KEY_FILE_PLACEHOLDER));
        let key_path = if uses_key {
            match key_content.filter(|c| !c.is_empty()) {
                Some(content) => {
                    let dir = match flatpak::host_visible_temp_dir() {
                        Some(dir) => dir,
                        None => crate::scratch::app_scratch_dir(&app)
                            .map_err(|e| format!("Failed to resolve the key temp dir: {e}"))?,
                    };
                    std::fs::create_dir_all(&dir)
                        .map_err(|e| format!("Failed to create the key temp dir: {e}"))?;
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
                return Err(format!("Failed to spawn shell: {e}"));
            }
        };

        // Drop slave in parent so EOF propagates when child exits
        drop(pair.slave);

        let mut reader = match pair.master.try_clone_reader() {
            Ok(reader) => reader,
            Err(e) => {
                let _ = child.kill();
                shell_integration::cleanup(&tempfiles);
                return Err(format!("Failed to clone PTY reader: {e}"));
            }
        };

        let mut writer = match pair.master.take_writer() {
            Ok(writer) => writer,
            Err(e) => {
                let _ = child.kill();
                shell_integration::cleanup(&tempfiles);
                return Err(format!("Failed to take PTY writer: {e}"));
            }
        };

        let master = Arc::new(Mutex::new(Some(pair.master)));
        let child = Arc::new(Mutex::new(child));
        #[cfg(windows)]
        close_console_on_exit(&child, Arc::clone(&master));

        let (input_tx, input_rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(256);

        // The banner and first prompt arrive before the terminal has subscribed.
        app.state::<TerminalOutputs>().gate(&session_id);
        let first_output = Arc::new((Mutex::new(false), Condvar::new()));
        let first_output_r = Arc::clone(&first_output);
        let app_r = app.clone();
        let id_r = session_id.clone();
        let child_r = Arc::clone(&child);
        let cleanup_files = tempfiles.clone();
        std::thread::spawn(move || {
            let mut buf = vec![0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => {
                        emit_closed(&app_r, &id_r, exited_cleanly(&child_r, EXIT_REAP_WAIT));
                        // The child is gone: remove its key file even if the tab stays open.
                        shell_integration::cleanup(&cleanup_files);
                        break;
                    }
                    Ok(n) => {
                        emit_output(&app_r, &id_r, &buf[..n]);
                        let (lock, wake) = &*first_output_r;
                        let mut seen = lock.lock().unwrap();
                        if !*seen {
                            *seen = true;
                            wake.notify_all();
                        }
                    }
                }
            }
        });

        // Writer thread — channel input → PTY
        std::thread::spawn(move || {
            while let Ok(data) = input_rx.recv() {
                if writer.write_all(&data).is_err() {
                    break;
                }
            }
        });

        // Type the startup command once the shell has produced its first output, so
        // it is not dropped while the shell is still setting up its terminal.
        if let Some(command) = startup_command
            .map(|c| c.trim().to_string())
            .filter(|c| !c.is_empty())
        {
            send_startup_command(
                input_tx.clone(),
                Arc::clone(&first_output),
                command,
                STARTUP_COMMAND_FALLBACK,
            );
        }

        let session = LocalSession {
            input_tx,
            master,
            child,
            tempfiles,
        };
        self.sessions.lock().await.insert(session_id, session);
        Ok(())
    }

    pub async fn send_data(&self, id: &str, data: Vec<u8>) -> Result<(), String> {
        let sessions = self.sessions.lock().await;
        let session = sessions.get(id).ok_or("Session not found")?;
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
        app.state::<TerminalOutputs>().remove(id);
        if let Some(s) = removed {
            let _ = s.child.lock().unwrap().kill();
            shell_integration::cleanup(&s.tempfiles);
        }
        Ok(())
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
    fn startup_command_ends_with_enter() {
        assert_eq!(startup_command_input("tmux attach"), b"tmux attach\r");
    }

    #[test]
    fn startup_command_waits_for_first_output() {
        let (tx, rx) = std::sync::mpsc::sync_channel(4);
        let signal = Arc::new((Mutex::new(false), Condvar::new()));
        send_startup_command(
            tx,
            Arc::clone(&signal),
            "tmux attach -t first".into(),
            Duration::from_secs(5),
        );
        std::thread::sleep(Duration::from_millis(50));
        assert!(rx.try_recv().is_err());

        let (lock, wake) = &*signal;
        *lock.lock().unwrap() = true;
        wake.notify_all();

        assert_eq!(
            rx.recv_timeout(Duration::from_secs(2)).unwrap(),
            b"tmux attach -t first\r"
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
