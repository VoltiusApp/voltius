use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[cfg(desktop)]
pub const SSH_LINK_EVENT: &str = "ssh-link";
const MAX_LINK_LEN: usize = 1024;

/// The deep-link plugin only forwards tauri.conf schemes, so `ssh://` is read from argv here.
/// Any password in the link is dropped before anything else sees it.
pub fn ssh_url_arg<S: AsRef<str>>(args: &[S]) -> Option<String> {
    let [_, url] = args else { return None };
    let url = url.as_ref().trim();
    let scheme_ok = url
        .get(..6)
        .is_some_and(|s| s.eq_ignore_ascii_case("ssh://"));
    if !scheme_ok || url.len() > MAX_LINK_LEN || url.chars().any(char::is_control) {
        return None;
    }
    let rest = &url[6..];
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (authority, tail) = rest.split_at(authority_end);
    let authority = match authority.rsplit_once('@') {
        Some((userinfo, host)) => {
            let user = userinfo.split(':').next().unwrap_or_default();
            format!("{user}@{host}")
        }
        None => authority.to_string(),
    };
    Some(format!("ssh://{authority}{tail}"))
}

static LAUNCH_LINK: Mutex<Option<String>> = Mutex::new(None);

pub fn capture_launch_args() {
    let args: Vec<String> = std::env::args().collect();
    if let Some(url) = ssh_url_arg(&args) {
        *LAUNCH_LINK.lock().unwrap_or_else(|e| e.into_inner()) = Some(url);
    }
}

#[cfg(desktop)]
pub fn forward_second_instance(app: &tauri::AppHandle, argv: &[String]) {
    use tauri::Emitter;
    if let Some(url) = ssh_url_arg(argv) {
        let _ = app.emit(SSH_LINK_EVENT, url);
    }
}

#[tauri::command]
pub fn ssh_link_take() -> Option<String> {
    LAUNCH_LINK.lock().unwrap_or_else(|e| e.into_inner()).take()
}

#[derive(serde::Serialize, Debug, PartialEq)]
pub struct SshHandlerState {
    pub registered: bool,
    pub overridden: bool,
    pub unsupported: Option<&'static str>,
}

#[cfg(not(target_os = "linux"))]
fn unsupported(reason: &'static str) -> SshHandlerState {
    SshHandlerState {
        registered: false,
        overridden: false,
        unsupported: Some(reason),
    }
}

fn exe() -> Result<PathBuf, String> {
    std::env::current_exe().map_err(|e| e.to_string())
}

#[cfg(windows)]
mod handler {
    // Only HKCU, never another program's machine-wide entry; hooks.nsh mirrors `set(false)`.
    use super::SshHandlerState;
    use windows_registry::CURRENT_USER;

    const KEY: &str = r"Software\Classes\ssh";
    const COMMAND: &str = r"Software\Classes\ssh\shell\open\command";
    const PREVIOUS: &str = "VoltiusPreviousCommand";
    const USER_CHOICE: &str =
        r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\ssh\UserChoice";

    fn ours() -> Result<String, String> {
        Ok(format!("\"{}\" \"%1\"", super::exe()?.display()))
    }

    fn current() -> Option<String> {
        CURRENT_USER.open(COMMAND).ok()?.get_string("").ok()
    }

    // MSIX redirects HKCU writes into a private per-package hive no browser reads.
    fn store_install() -> Result<bool, String> {
        Ok(crate::updater::is_windows_store_path(&super::exe()?))
    }

    pub fn state() -> Result<SshHandlerState, String> {
        if store_install()? {
            return Ok(super::unsupported("store"));
        }
        let registered = current().as_deref() == Some(ours()?.as_str());
        // A default the user picked in Windows Settings wins over Classes.
        let overridden = registered
            && CURRENT_USER
                .open(USER_CHOICE)
                .and_then(|k| k.get_string("ProgId"))
                .is_ok_and(|prog| !prog.eq_ignore_ascii_case("ssh"));
        Ok(SshHandlerState {
            registered,
            overridden,
            unsupported: None,
        })
    }

    fn err(e: impl std::fmt::Display) -> String {
        e.to_string()
    }

    pub fn set(on: bool) -> Result<(), String> {
        let ours = ours()?;
        let previous = current();
        if on {
            if store_install()? {
                return Err("not available in the Microsoft Store version".into());
            }
            if previous.as_deref() == Some(ours.as_str()) {
                return Ok(());
            }
            // Another Voltius copy's command is nothing to give back to.
            let previous = previous.filter(|p| !p.to_ascii_lowercase().contains("voltius"));
            let key = CURRENT_USER.create(KEY).map_err(err)?;
            key.set_string("", "URL:SSH Protocol").map_err(err)?;
            key.set_string("URL Protocol", "").map_err(err)?;
            let command = CURRENT_USER.create(COMMAND).map_err(err)?;
            if let Some(previous) = previous {
                command.set_string(PREVIOUS, &previous).map_err(err)?;
            }
            command.set_string("", &ours).map_err(err)?;
            return Ok(());
        }
        if previous.as_deref() != Some(ours.as_str()) {
            return Ok(());
        }
        let command = CURRENT_USER.create(COMMAND).map_err(err)?;
        match command.get_string(PREVIOUS) {
            Ok(before) => {
                command.set_string("", &before).map_err(err)?;
                command.remove_value(PREVIOUS).map_err(err)?;
            }
            Err(_) => CURRENT_USER.remove_tree(KEY).map_err(err)?,
        }
        Ok(())
    }
}

#[cfg(target_os = "linux")]
mod handler {
    use super::SshHandlerState;
    use std::process::Command;

    const MIME: &str = "x-scheme-handler/ssh";

    fn previous_file() -> std::path::PathBuf {
        crate::storage::config::config_dir()
            .join("local")
            .join("ssh_handler_previous")
    }

    fn default_handler() -> Option<String> {
        let out = Command::new("xdg-mime")
            .args(["query", "default", MIME])
            .output()
            .ok()?;
        let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
        (!name.is_empty()).then_some(name)
    }

    pub fn state(app: &tauri::AppHandle) -> Result<SshHandlerState, String> {
        use tauri_plugin_deep_link::DeepLinkExt;
        let registered = app
            .deep_link()
            .is_registered("ssh")
            .map_err(|e| e.to_string())?;
        Ok(SshHandlerState {
            registered,
            overridden: false,
            unsupported: None,
        })
    }

    pub fn set(app: &tauri::AppHandle, on: bool) -> Result<(), String> {
        use tauri_plugin_deep_link::DeepLinkExt;
        let links = app.deep_link();
        let ours = links.is_registered("ssh").unwrap_or(false);
        if on {
            if ours {
                return Ok(());
            }
            if let Some(before) = default_handler() {
                let path = previous_file();
                if let Some(dir) = path.parent() {
                    let _ = std::fs::create_dir_all(dir);
                }
                let _ = std::fs::write(&path, before);
            }
            return links.register("ssh").map_err(|e| e.to_string());
        }
        if !ours {
            return Ok(());
        }
        links.unregister("ssh").map_err(|e| e.to_string())?;
        if let Ok(before) = std::fs::read_to_string(previous_file()) {
            let before = before.trim();
            if before.ends_with(".desktop") && !before.contains(['/', '\n']) {
                let _ = Command::new("xdg-mime")
                    .args(["default", before, MIME])
                    .status();
            }
            let _ = std::fs::remove_file(previous_file());
        }
        Ok(())
    }
}

#[cfg(windows)]
#[tauri::command]
pub async fn ssh_link_handler_get() -> Result<SshHandlerState, String> {
    handler::state()
}

#[cfg(windows)]
#[tauri::command]
pub async fn ssh_link_handler_set(on: bool) -> Result<(), String> {
    handler::set(on)
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn ssh_link_handler_get(app: tauri::AppHandle) -> Result<SshHandlerState, String> {
    handler::state(&app)
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn ssh_link_handler_set(app: tauri::AppHandle, on: bool) -> Result<(), String> {
    handler::set(&app, on)
}

#[cfg(not(any(windows, target_os = "linux")))]
#[tauri::command]
pub async fn ssh_link_handler_get() -> Result<SshHandlerState, String> {
    Ok(unsupported("platform"))
}

#[cfg(not(any(windows, target_os = "linux")))]
#[tauri::command]
pub async fn ssh_link_handler_set(_on: bool) -> Result<(), String> {
    Err("not available on this platform".into())
}

fn valid_host_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn parse_key(text: &str) -> Option<Vec<u8>> {
    hex_decode(text.trim()).ok().filter(|key| key.len() == 32)
}

fn read_link_key(path: &Path) -> Option<Vec<u8>> {
    parse_key(&std::fs::read_to_string(path).ok()?)
}

/// Replaces only a missing or damaged key: an unreadable one would orphan every shortcut.
fn link_key_or_create(path: &Path) -> Result<Vec<u8>, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => {
            if let Some(key) = parse_key(&text) {
                return Ok(key);
            }
        }
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
        Err(_) => {}
    }
    let key: [u8; 32] = rand::random();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    crate::storage::secrets::write_atomic(path, hex_encode(&key).as_bytes())
        .map_err(String::from)?;
    Ok(key.to_vec())
}

fn key_file() -> PathBuf {
    crate::storage::config::config_dir()
        .join("local")
        .join("host_link_key")
}

fn hex_encode(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn hex_decode(text: &str) -> Result<Vec<u8>, ()> {
    if !text.is_ascii() || !text.len().is_multiple_of(2) {
        return Err(());
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).map_err(|_| ()))
        .collect()
}

fn host_mac(key: &[u8], host_id: &str) -> Hmac<Sha256> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(b"voltius-host-link\0");
    mac.update(host_id.as_bytes());
    mac
}

fn proof(key: &[u8], host_id: &str) -> String {
    hex_encode(&host_mac(key, host_id).finalize().into_bytes())
}

fn proof_matches(key: &[u8], host_id: &str, given: &str) -> bool {
    hex_decode(given).is_ok_and(|given| host_mac(key, host_id).verify_slice(&given).is_ok())
}

#[tauri::command]
pub async fn host_link_verify(host_id: String, proof: String) -> bool {
    valid_host_id(&host_id)
        && read_link_key(&key_file()).is_some_and(|key| proof_matches(&key, &host_id, &proof))
}

const WINDOWS_DEVICES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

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
    let mut stem: String = trimmed.chars().take(60).collect();
    stem = stem.trim_end_matches(['.', ' ']).to_string();
    if stem.is_empty() {
        return "Voltius host".into();
    }
    // Windows reads the device name from the part before the first dot.
    let base_len = stem.find('.').unwrap_or(stem.len());
    if WINDOWS_DEVICES
        .iter()
        .any(|d| d.eq_ignore_ascii_case(&stem[..base_len]))
    {
        stem.insert(base_len, '_');
    }
    stem
}

fn shortcut_file(stem: &str, link: &str, exe: &Path) -> (String, String) {
    if cfg!(windows) {
        // .url files are read as ANSI INI: an icon path outside ASCII would be mangled.
        let exe = exe.display().to_string();
        let icon = if exe.is_ascii() {
            format!("IconFile={exe}\r\nIconIndex=0\r\n")
        } else {
            String::new()
        };
        (
            format!("{stem}.url"),
            format!("[InternetShortcut]\r\nURL={link}\r\n{icon}"),
        )
    } else if cfg!(target_os = "macos") {
        let link = link.replace('&', "&amp;");
        (
            format!("{stem}.webloc"),
            format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\">\n<dict>\n\t<key>URL</key>\n\t<string>{link}</string>\n</dict>\n</plist>\n"
            ),
        )
    } else {
        let name = stem.replace('\\', "\\\\");
        (
            format!("{stem}.desktop"),
            format!(
                "[Desktop Entry]\nType=Application\nName={name}\nExec=xdg-open \"{link}\"\nIcon=voltius\nTerminal=false\n"
            ),
        )
    }
}

/// `create_new` never follows or replaces an existing file or symlink.
fn create_new(dir: &Path, file: &str, body: &str) -> Result<PathBuf, String> {
    let (stem, ext) = file.rsplit_once('.').unwrap_or((file, ""));
    for n in 1..1000 {
        let path = if n == 1 {
            dir.join(file)
        } else {
            dir.join(format!("{stem} ({n}).{ext}"))
        };
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut f) => {
                f.write_all(body.as_bytes())
                    .map_err(|e| format!("{}: {e}", path.display()))?;
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("{}: {e}", path.display())),
        }
    }
    Err("too many shortcuts with this name".into())
}

fn write_shortcut(
    dir: &Path,
    host_id: &str,
    name: &str,
    exe: &Path,
    key: &[u8],
) -> Result<PathBuf, String> {
    if !valid_host_id(host_id) {
        return Err("not a host id".into());
    }
    let link = format!("voltius://connect?host={host_id}&k={}", proof(key, host_id));
    let (file, body) = shortcut_file(&file_stem(name), &link, exe);
    let path = create_new(dir, &file, &body)?;
    #[cfg(target_os = "linux")]
    {
        // GNOME and KDE launch only an executable entry; GNOME also wants it trusted.
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755));
        let _ = std::process::Command::new("gio")
            .arg("set")
            .arg(&path)
            .args(["metadata::trusted", "true"])
            .status();
    }
    Ok(path)
}

#[tauri::command]
pub async fn host_shortcut_create(host_id: String, name: String) -> Result<String, String> {
    if cfg!(any(target_os = "android", target_os = "ios")) {
        return Err("not available on this platform".into());
    }
    let dir = dirs::desktop_dir().ok_or("no desktop folder")?;
    let key = link_key_or_create(&key_file())?;
    write_shortcut(&dir, &host_id, &name, &exe()?, &key).map(|p| p.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[allow(clippy::disallowed_methods)] // tests run on desktop
    fn scratch() -> PathBuf {
        std::env::temp_dir().join(format!("voltius-links-{}", uuid::Uuid::new_v4()))
    }

    #[test]
    fn only_a_lone_ssh_url_argument_counts_and_loses_its_password() {
        assert_eq!(
            ssh_url_arg(&["voltius", "ssh://root@nas:2222"]).as_deref(),
            Some("ssh://root@nas:2222")
        );
        assert_eq!(
            ssh_url_arg(&["voltius", "ssh://root:hunter2@nas:2222/"]).as_deref(),
            Some("ssh://root@nas:2222/")
        );
        assert_eq!(
            ssh_url_arg(&["voltius", "SSH://nas"]).as_deref(),
            Some("ssh://nas")
        );
        assert!(ssh_url_arg(&["voltius"]).is_none());
        assert!(ssh_url_arg(&["voltius", "voltius://connect?host=a"]).is_none());
        assert!(ssh_url_arg(&["voltius", "ssh://a", "--flag"]).is_none());
        assert!(ssh_url_arg(&["voltius", "ssh://a\nb"]).is_none());
        let long = format!("ssh://{}", "a".repeat(MAX_LINK_LEN));
        assert!(ssh_url_arg(&["voltius", long.as_str()]).is_none());
    }

    #[test]
    fn a_shortcut_link_opens_only_with_this_devices_proof() {
        let dir = scratch();
        let key = link_key_or_create(&dir.join("local").join("k")).unwrap();
        assert_eq!(
            key,
            link_key_or_create(&dir.join("local").join("k")).unwrap(),
            "the key is kept"
        );
        let good = proof(&key, "host-1");
        assert!(proof_matches(&key, "host-1", &good));
        assert!(!proof_matches(&key, "host-2", &good), "bound to its host");
        assert!(!proof_matches(&key, "host-1", ""));
        assert!(!proof_matches(&key, "host-1", "zz"));
        assert!(
            !proof_matches(&key, "host-1", "ää"),
            "non-ASCII never panics"
        );
        let other_device: [u8; 32] = rand::random();
        assert!(!proof_matches(&other_device, "host-1", &good));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn checking_a_link_never_makes_or_replaces_the_key() {
        let dir = scratch();
        let path = dir.join("local").join("k");
        assert!(read_link_key(&path).is_none());
        assert!(!path.exists(), "a check alone creates no key");

        std::fs::create_dir_all(&path).unwrap();
        assert!(
            link_key_or_create(&path).is_err(),
            "an unreadable key is never overwritten"
        );
        std::fs::remove_dir_all(&path).unwrap();

        std::fs::write(&path, "damaged").unwrap();
        assert!(read_link_key(&path).is_none());
        let fresh = link_key_or_create(&path).unwrap();
        assert_eq!(read_link_key(&path), Some(fresh));
        let _ = std::fs::remove_dir_all(dir);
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
        assert_eq!(file_stem("con"), "con_");
        assert_eq!(file_stem("NUL.local"), "NUL_.local");
        assert_eq!(file_stem("console"), "console");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_webloc_is_valid_xml() {
        let (_, body) = shortcut_file("NAS", "voltius://connect?host=a&k=b", Path::new("/x"));
        assert!(
            body.contains("<string>voltius://connect?host=a&amp;k=b</string>"),
            "{body}"
        );
    }

    #[test]
    fn writes_the_shortcut_without_overwriting_one_there() {
        let dir = scratch();
        std::fs::create_dir_all(&dir).unwrap();
        let exe = Path::new("/opt/voltius/voltius");
        let key = [7u8; 32];
        let first = write_shortcut(&dir, "host-1", "NAS", exe, &key).unwrap();
        let second = write_shortcut(&dir, "host-1", "NAS", exe, &key).unwrap();
        assert_ne!(first, second);
        let body = std::fs::read_to_string(&first).unwrap();
        let link = format!("voltius://connect?host=host-1&k={}", proof(&key, "host-1"));
        assert!(body.contains(&link), "{body}");
        assert!(write_shortcut(&dir, "../etc", "NAS", exe, &key).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }
}

/// Pinned from the crypto crates this format was written with: an upgrade that changes the
/// bytes on disk or on the wire fails here.
#[cfg(test)]
mod known_answers {
    use super::*;

    #[test]
    fn host_link_proof_is_stable() {
        let proof = proof(&[17; 32], "host-1");
        assert_eq!(
            proof,
            "c37d6bf2b50eb4e2c2c4f16af639d2f5f50407e90672d3c406d4e35892b8a140"
        );
        assert!(proof_matches(&[17; 32], "host-1", &proof));
    }
}
