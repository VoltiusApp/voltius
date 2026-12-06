use crate::error::AppError;
use serde::Serialize;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::str::Chars;
use std::sync::{Mutex, MutexGuard};
use tauri::State;
use tokio::io::AsyncReadExt;

const MAX_BYTES: u64 = 256 * 1024;

/// One `.pgpass` line without its password; `None` is libpq's `*` wildcard.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct PgpassEntry {
    pub host: Option<String>,
    pub port: Option<u16>,
    pub database: Option<String>,
    pub user: Option<String>,
}

#[derive(Serialize)]
pub struct PgpassFile {
    pub path: String,
    pub found: bool,
    pub entries: Vec<PgpassEntry>,
}

/// The entries last shown to the picker: a password is only read for one of them.
#[derive(Default)]
pub struct PgpassListing(Mutex<Vec<PgpassEntry>>);

impl PgpassListing {
    fn listed(&self) -> MutexGuard<'_, Vec<PgpassEntry>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[derive(Default)]
struct Unescaped {
    text: String,
    escaped: bool,
    closed: bool,
}

/// Up to the next unescaped `:` or the end of the line.
fn unescape(chars: &mut Chars<'_>) -> Unescaped {
    let mut out = Unescaped::default();
    while let Some(c) = chars.next() {
        match c {
            ':' => {
                out.closed = true;
                break;
            }
            '\\' => {
                out.escaped = true;
                out.text.push(chars.next().unwrap_or('\\'));
            }
            c => out.text.push(c),
        }
    }
    out
}

fn field(chars: &mut Chars<'_>) -> Option<Option<String>> {
    let Unescaped {
        text,
        escaped,
        closed,
    } = unescape(chars);
    closed.then(|| (escaped || text != "*").then_some(text))
}

fn parse_line(line: &str) -> Option<(PgpassEntry, String)> {
    if line.trim().is_empty() || line.starts_with('#') {
        return None;
    }
    let mut chars = line.chars();
    let host = field(&mut chars)?;
    let port = match field(&mut chars)? {
        None => None,
        Some(port) => Some(port.parse::<u16>().ok().filter(|p| *p != 0)?),
    };
    let database = field(&mut chars)?;
    let user = field(&mut chars)?;
    let entry = PgpassEntry {
        host,
        port,
        database,
        user,
    };
    Some((entry, unescape(&mut chars).text))
}

fn parse(text: &str) -> Vec<(PgpassEntry, String)> {
    let text = text.trim_start_matches('\u{feff}');
    text.lines().filter_map(parse_line).collect()
}

// libpq stops at the first matching line, so a later duplicate is never used.
fn entries(text: &str) -> Vec<PgpassEntry> {
    let mut out: Vec<PgpassEntry> = Vec::new();
    for (entry, _) in parse(text) {
        if !out.contains(&entry) {
            out.push(entry);
        }
    }
    out
}

fn password_of(text: &str, entry: &PgpassEntry) -> Option<String> {
    parse(text)
        .into_iter()
        .find(|(e, _)| e == entry)
        .map(|(_, password)| password)
}

fn location(pgpassfile: Option<OsString>, default: Option<PathBuf>) -> Option<PathBuf> {
    pgpassfile
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .or(default)
}

fn default_location() -> Option<PathBuf> {
    if cfg!(windows) {
        let appdata = dirs::config_dir()?;
        Some(appdata.join("postgresql").join("pgpass.conf"))
    } else {
        Some(dirs::home_dir()?.join(".pgpass"))
    }
}

fn context(path: &Path) -> String {
    format!("Couldn't read {}", path.display())
}

fn refused(path: &Path, why: &str) -> AppError {
    format!("{}: {why}", context(path)).into()
}

// libpq ignores a password file that other users can read.
#[cfg(unix)]
fn refuse_shared(path: &Path, meta: &std::fs::Metadata) -> Result<(), AppError> {
    use std::os::unix::fs::PermissionsExt;
    if meta.permissions().mode() & 0o077 == 0 {
        return Ok(());
    }
    Err(refused(path, "readable by others, run chmod 600"))
}

#[cfg(not(unix))]
fn refuse_shared(_: &Path, _: &std::fs::Metadata) -> Result<(), AppError> {
    Ok(())
}

async fn read(path: &Path) -> Result<Option<String>, AppError> {
    let io = |e: std::io::Error| AppError::caused(context(path), &e);
    let file = match tokio::fs::File::open(path).await {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(io(e)),
    };
    let meta = file.metadata().await.map_err(io)?;
    if !meta.is_file() {
        return Err(refused(path, "not a file"));
    }
    refuse_shared(path, &meta)?;
    let mut bytes = Vec::new();
    let mut limited = file.take(MAX_BYTES + 1);
    limited.read_to_end(&mut bytes).await.map_err(io)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(refused(path, "larger than 256 KiB"));
    }
    Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
}

async fn load() -> Result<(PathBuf, Option<String>), AppError> {
    let path = location(std::env::var_os("PGPASSFILE"), default_location())
        .ok_or_else(|| AppError::from("Couldn't locate the PostgreSQL password file"))?;
    let text = read(&path).await?;
    Ok((path, text))
}

#[tauri::command]
pub async fn db_pgpass_entries(shown: State<'_, PgpassListing>) -> Result<PgpassFile, AppError> {
    let (path, text) = load().await?;
    let entries = text.as_deref().map(entries).unwrap_or_default();
    *shown.listed() = entries.clone();
    Ok(PgpassFile {
        path: path.display().to_string(),
        found: text.is_some(),
        entries,
    })
}

#[tauri::command]
pub async fn db_pgpass_password(
    shown: State<'_, PgpassListing>,
    index: usize,
) -> Result<Option<String>, AppError> {
    let entry = shown.listed().get(index).cloned();
    let entry = entry.ok_or("That .pgpass entry is no longer listed")?;
    let (_, text) = load().await?;
    Ok(text.and_then(|text| password_of(&text, &entry)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn some(field: &str) -> Option<String> {
        (field != "*").then(|| field.to_string())
    }

    fn entry(host: &str, port: u16, database: &str, user: &str) -> PgpassEntry {
        PgpassEntry {
            host: some(host),
            port: (port != 0).then_some(port),
            database: some(database),
            user: some(user),
        }
    }

    #[test]
    fn reads_fields_wildcards_and_passwords() {
        let text = "\u{feff}# note\r\nh:5432:db:u:s3cret\r\n*:*:*:admin:pw\n\nh:5433:*:*:\n";
        let parsed = parse(text);
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0], (entry("h", 5432, "db", "u"), "s3cret".into()));
        assert_eq!(parsed[1], (entry("*", 0, "*", "admin"), "pw".into()));
        assert_eq!(parsed[2], (entry("h", 5433, "*", "*"), String::new()));
    }

    #[test]
    fn unescapes_colons_and_backslashes() {
        let line = r"fe80\:\:1:5432:my\\db:\*:pa\:ss\\word:ignored";
        let (e, password) = parse_line(line).unwrap();
        assert_eq!(e.host.as_deref(), Some("fe80::1"));
        assert_eq!(e.database.as_deref(), Some(r"my\db"));
        assert_eq!(e.user.as_deref(), Some("*"));
        assert_eq!(password, r"pa:ss\word");
    }

    #[test]
    fn skips_malformed_lines() {
        assert!(parse_line("host:5432:db:user").is_none());
        assert!(parse_line("host:notaport:db:user:pw").is_none());
        assert!(parse_line("host:0:db:user:pw").is_none());
        assert!(parse_line("host:70000:db:user:pw").is_none());
        assert!(parse_line("#host:5432:db:user:pw").is_none());
        assert!(parse_line("   ").is_none());
    }

    #[test]
    fn lists_an_entry_once_and_answers_with_its_first_password() {
        let text = "h:5432:db:u:first\nh:5432:db:u:second\nh:*:db:u:third\n";
        let exact = entry("h", 5432, "db", "u");
        let any_port = entry("h", 0, "db", "u");
        assert_eq!(entries(text), [exact.clone(), any_port.clone()]);
        assert_eq!(password_of(text, &exact).as_deref(), Some("first"));
        assert_eq!(password_of(text, &any_port).as_deref(), Some("third"));
        assert_eq!(password_of(text, &entry("x", 0, "*", "*")), None);
    }

    #[test]
    fn only_a_listed_entry_can_be_asked_for() {
        let shown = PgpassListing::default();
        assert_eq!(shown.listed().first(), None);
        *shown.listed() = entries("h:5432:db:u:pw\n");
        assert_eq!(shown.listed().first(), Some(&entry("h", 5432, "db", "u")));
        assert_eq!(shown.listed().get(1), None);
    }

    #[test]
    fn pgpassfile_overrides_the_default_unless_empty() {
        let home = Some(PathBuf::from("/home/me/.pgpass"));
        let set = location(Some("/etc/pgpass".into()), home.clone());
        assert_eq!(set, Some(PathBuf::from("/etc/pgpass")));
        assert_eq!(location(Some("".into()), home.clone()), home);
        assert_eq!(location(None, None), None);
    }

    #[test]
    fn the_wire_shape_keeps_wildcards_as_null() {
        let json = serde_json::to_value(entry("*", 5432, "db", "*")).unwrap();
        let expected = serde_json::json!({
            "host": null, "port": 5432, "database": "db", "user": null,
        });
        assert_eq!(json, expected);
    }

    fn private_file(dir: &Path, text: &[u8]) -> PathBuf {
        let path = dir.join(".pgpass");
        std::fs::write(&path, text).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let private = std::fs::Permissions::from_mode(0o600);
            std::fs::set_permissions(&path, private).unwrap();
        }
        path
    }

    #[tokio::test]
    async fn a_missing_file_reads_as_none() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read(&dir.path().join(".pgpass")).await.unwrap(), None);
        let path = private_file(dir.path(), b"h:5432:db:u:pw\n");
        let text = read(&path).await.unwrap();
        assert_eq!(text.as_deref(), Some("h:5432:db:u:pw\n"));
        assert!(read(dir.path()).await.is_err());
    }

    #[tokio::test]
    async fn refuses_an_oversized_file() {
        let dir = tempfile::tempdir().unwrap();
        let big = "#".repeat(MAX_BYTES as usize + 1);
        let path = private_file(dir.path(), big.as_bytes());
        assert!(read(&path).await.is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn refuses_a_file_other_users_can_read() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = private_file(dir.path(), b"h:5432:db:u:pw\n");
        let shared = std::fs::Permissions::from_mode(0o640);
        std::fs::set_permissions(&path, shared).unwrap();
        let err = read(&path).await.unwrap_err();
        assert!(err.to_string().contains("chmod 600"));
    }
}
