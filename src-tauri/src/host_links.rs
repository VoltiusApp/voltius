//! Links into the app from outside it.
//!
//! - `ssh://user@host:port`: Voltius only becomes the handler when the user turns
//!   it on (Settings › Hosts), never at install, since that would take the scheme
//!   from the client the user picked. The deep-link plugin passes on only the
//!   schemes in tauri.conf, so these arrive here, and only ever fill the quick
//!   connect prompt: a link from a web page never connects by itself.
//! - Desktop shortcuts: a file on the desktop that opens
//!   `voltius://connect?host=<id>`, a host already saved on this device.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

/// The event a warm `ssh://` link reaches the frontend with.
pub const SSH_LINK_EVENT: &str = "ssh-link";
const MAX_LINK_LEN: usize = 1024;

/// An `ssh://` URL given as the only argument, as the OS launches a handler.
pub fn ssh_url_arg<S: AsRef<str>>(args: &[S]) -> Option<String> {
    let [_, url] = args else { return None };
    let url = url.as_ref().trim();
    let scheme_ok = url
        .get(..6)
        .is_some_and(|s| s.eq_ignore_ascii_case("ssh://"));
    (scheme_ok && url.len() <= MAX_LINK_LEN && !url.chars().any(char::is_control))
        .then(|| url.to_string())
}

/// A link the app was started with, kept until the frontend is ready for it.
static LAUNCH_LINK: Mutex<Option<String>> = Mutex::new(None);

pub fn capture_launch_args() {
    let args: Vec<String> = std::env::args().collect();
    if let Some(url) = ssh_url_arg(&args) {
        *LAUNCH_LINK.lock().unwrap_or_else(|e| e.into_inner()) = Some(url);
    }
}

/// A second launch (the OS opening a link while the app runs) hands its link over.
pub fn forward_second_instance(app: &AppHandle, argv: &[String]) {
    if let Some(url) = ssh_url_arg(argv) {
        let _ = app.emit(SSH_LINK_EVENT, url);
    }
}

#[tauri::command]
pub fn ssh_link_take() -> Option<String> {
    LAUNCH_LINK.lock().unwrap_or_else(|e| e.into_inner()).take()
}

// ─── ssh:// handler, opt-in ──────────────────────────────────────────────────

#[cfg(any(windows, target_os = "linux"))]
#[tauri::command]
pub fn ssh_link_handler_get(app: AppHandle) -> Result<bool, String> {
    use tauri_plugin_deep_link::DeepLinkExt;
    app.deep_link()
        .is_registered("ssh")
        .map_err(|e| e.to_string())
}

#[cfg(any(windows, target_os = "linux"))]
#[tauri::command]
pub fn ssh_link_handler_set(app: AppHandle, on: bool) -> Result<(), String> {
    use tauri_plugin_deep_link::DeepLinkExt;
    let links = app.deep_link();
    if on {
        links.register("ssh")
    } else if links.is_registered("ssh").unwrap_or(false) {
        // Only ever remove our own registration, never another client's.
        links.unregister("ssh")
    } else {
        Ok(())
    }
    .map_err(|e| e.to_string())
}

/// macOS keeps the handler choice in Launch Services, decided by the user, and
/// mobile has no such handler: nothing to switch here.
#[cfg(not(any(windows, target_os = "linux")))]
#[tauri::command]
pub fn ssh_link_handler_get() -> Result<bool, String> {
    Err("not available on this platform".into())
}

#[cfg(not(any(windows, target_os = "linux")))]
#[tauri::command]
pub fn ssh_link_handler_set(_on: bool) -> Result<(), String> {
    Err("not available on this platform".into())
}

// ─── Desktop shortcuts ───────────────────────────────────────────────────────

/// A saved host id: an opaque lookup key, as the deep-link parser accepts it.
fn valid_host_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// The host's name as a file name every desktop accepts.
fn file_stem(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                ' '
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    let stem: String = trimmed.chars().take(60).collect();
    if stem.is_empty() {
        "Voltius host".into()
    } else {
        stem
    }
}

fn link_of(host_id: &str) -> String {
    format!("voltius://connect?host={host_id}")
}

/// What the shortcut file holds on this desktop.
fn shortcut_file(stem: &str, host_id: &str, exe: &Path) -> (String, String) {
    let link = link_of(host_id);
    if cfg!(windows) {
        (
            format!("{stem}.url"),
            format!(
                "[InternetShortcut]\r\nURL={link}\r\nIconFile={}\r\nIconIndex=0\r\n",
                exe.display()
            ),
        )
    } else if cfg!(target_os = "macos") {
        (
            format!("{stem}.webloc"),
            format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\">\n<dict>\n\t<key>URL</key>\n\t<string>{link}</string>\n</dict>\n</plist>\n"
            ),
        )
    } else {
        // Desktop entry values escape `\` and a few others; the stem has none of the
        // characters Exec would need quoted beyond the quotes themselves.
        let name = stem.replace('\\', "\\\\");
        (
            format!("{stem}.desktop"),
            format!(
                "[Desktop Entry]\nType=Application\nName={name}\nExec=xdg-open \"{link}\"\nIcon=voltius\nTerminal=false\n"
            ),
        )
    }
}

/// The first free `<stem>.<ext>`, `<stem> (2).<ext>`, … in `dir`.
fn free_path(dir: &Path, file: &str) -> PathBuf {
    let path = dir.join(file);
    if !path.exists() {
        return path;
    }
    let (stem, ext) = file.rsplit_once('.').unwrap_or((file, ""));
    (2..1000)
        .map(|n| dir.join(format!("{stem} ({n}).{ext}")))
        .find(|p| !p.exists())
        .unwrap_or(path)
}

fn write_shortcut(dir: &Path, host_id: &str, name: &str, exe: &Path) -> Result<PathBuf, String> {
    if !valid_host_id(host_id) {
        return Err("not a host id".into());
    }
    let (file, body) = shortcut_file(&file_stem(name), host_id, exe);
    let path = free_path(dir, &file);
    std::fs::write(&path, body).map_err(|e| format!("{}: {e}", path.display()))?;
    #[cfg(target_os = "linux")]
    {
        // GNOME and KDE only launch a desktop entry marked executable.
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755));
    }
    Ok(path)
}

/// Puts a shortcut that opens the host on the user's desktop; returns its path.
#[tauri::command]
pub fn host_shortcut_create(host_id: String, name: String) -> Result<String, String> {
    if cfg!(any(target_os = "android", target_os = "ios")) {
        return Err("not available on this platform".into());
    }
    let dir = dirs::desktop_dir().ok_or("no desktop folder")?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    write_shortcut(&dir, &host_id, &name, &exe).map(|p| p.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_lone_ssh_url_argument_counts() {
        assert_eq!(
            ssh_url_arg(&["voltius", "ssh://root@nas:2222"]).as_deref(),
            Some("ssh://root@nas:2222")
        );
        assert_eq!(
            ssh_url_arg(&["voltius", "SSH://nas"]).as_deref(),
            Some("SSH://nas")
        );
        assert!(ssh_url_arg(&["voltius"]).is_none());
        assert!(ssh_url_arg(&["voltius", "voltius://connect?host=a"]).is_none());
        assert!(ssh_url_arg(&["voltius", "ssh://a", "--flag"]).is_none());
        assert!(ssh_url_arg(&["voltius", "ssh://a\nb"]).is_none());
        let long = format!("ssh://{}", "a".repeat(MAX_LINK_LEN));
        assert!(ssh_url_arg(&["voltius", long.as_str()]).is_none());
    }

    #[test]
    fn a_shortcut_opens_only_a_saved_host_by_its_id() {
        for bad in ["", "../x", "a b", "a?x=1", "a&b", &"a".repeat(65)] {
            assert!(!valid_host_id(bad), "{bad:?}");
        }
        assert!(valid_host_id("0d6c1a2e-7f3b-4c1d-9e2a-1b2c3d4e5f60"));
    }

    #[test]
    fn file_names_lose_what_desktops_refuse() {
        assert_eq!(file_stem("db/prod: main?"), "db prod  main");
        assert_eq!(file_stem("..."), "Voltius host");
        assert_eq!(file_stem("a\nb"), "a b");
        assert_eq!(file_stem(&"x".repeat(80)).len(), 60);
    }

    #[test]
    fn writes_the_shortcut_without_overwriting_one_there() {
        #[allow(clippy::disallowed_methods)] // tests run on desktop
        let dir = std::env::temp_dir().join(format!("voltius-shortcut-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = Path::new("/opt/voltius/voltius");
        let first = write_shortcut(&dir, "host-1", "NAS", exe).unwrap();
        let second = write_shortcut(&dir, "host-1", "NAS", exe).unwrap();
        assert_ne!(first, second);
        let body = std::fs::read_to_string(&first).unwrap();
        assert!(body.contains("voltius://connect?host=host-1"), "{body}");
        assert!(write_shortcut(&dir, "../etc", "NAS", exe).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }
}
