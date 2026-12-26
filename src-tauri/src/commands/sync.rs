use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

use crate::storage::config::{config_dir, plain_leaf};
use crate::storage::secrets::{write_atomic, SecretsStore};

// ─── encrypt_payload ──────────────────────────────────────────────────────────

/// Encrypt an arbitrary files+secrets payload with the provided 32-byte XChaCha20-Poly1305 key.
/// Uses the same binary format as backup_export (4-byte LE header len + header JSON + 24-byte nonce + ciphertext)
/// but with a minimal header (no account/device id needed for team blobs).
///
/// This command is used by the TypeScript team-vault-sync layer to encrypt the merged
/// CRDT payload before uploading it to the server's team_sync_blobs table.
#[tauri::command]
pub fn encrypt_payload(
    enc_key: Vec<u8>,
    files: HashMap<String, String>,
    secrets: HashMap<String, String>,
) -> Result<Vec<u8>, String> {
    let key = blob_key(&enc_key)?;

    // Minimal header so decrypt_blob can strip it out
    let header = serde_json::json!({ "version": BLOB_VERSION });
    let header_json = serde_json::to_vec(&header).map_err(|e| e.to_string())?;

    // Team-vault blobs are server-authoritative per record and don't participate
    // in the per-secret clock merge, so no clocks are attached here.
    let payload = BlobPayload {
        files,
        secrets,
        secret_clocks: HashMap::new(),
    };
    let payload_json = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;

    seal_blob(key, &header_json, &payload_json)
}

const BLOB_VERSION: u32 = 2;

#[derive(Serialize, Deserialize)]
struct BlobHeader {
    version: u32,
    account_id: String,
    device_id: String,
    created_at: String,
}

#[derive(Serialize, Deserialize)]
pub struct BlobPayload {
    /// All JSON files from config_dir(), keyed by filename (e.g. "connections.json")
    files: HashMap<String, String>,
    secrets: HashMap<String, String>,
    /// Per-secret last-write timestamps (RFC3339). A key present here but absent
    /// from `secrets` is a tombstone (deletion) that must keep propagating.
    /// `#[serde(default)]` keeps older blobs (which lack this field) readable.
    #[serde(default)]
    secret_clocks: HashMap<String, String>,
}

/// The sync key as XChaCha20-Poly1305 takes it; the frontend hands it over as a byte list.
fn blob_key(enc_key: &[u8]) -> Result<&[u8; 32], String> {
    enc_key
        .try_into()
        .map_err(|_| "enc_key must be 32 bytes".to_string())
}

/// Blob layout: header_len(4, LE) || header JSON || nonce(24) || ciphertext+tag.
fn seal_blob(key: &[u8; 32], header_json: &[u8], payload_json: &[u8]) -> Result<Vec<u8>, String> {
    let sealed = voltius_crypto::seal(key, payload_json)?;
    let mut blob = Vec::with_capacity(4 + header_json.len() + sealed.len());
    blob.extend_from_slice(&(header_json.len() as u32).to_le_bytes());
    blob.extend_from_slice(header_json);
    blob.extend_from_slice(&sealed);
    Ok(blob)
}

/// Split a blob into its header JSON and the sealed payload behind it.
fn split_blob(blob: &[u8]) -> Result<(&[u8], &[u8]), String> {
    let (header_len, rest) = blob
        .split_first_chunk::<4>()
        .ok_or_else(|| "Blob too short".to_string())?;
    let header_len = u32::from_le_bytes(*header_len) as usize;
    if rest.len() < header_len {
        return Err("Blob malformed".to_string());
    }
    Ok(rest.split_at(header_len))
}

fn decrypt_blob(enc_key: &[u8], blob: &[u8]) -> Result<BlobPayload, String> {
    let key = blob_key(enc_key)?;
    let (_, sealed) = split_blob(blob)?;
    let plaintext = voltius_crypto::open(key, sealed).map_err(|e| match e {
        voltius_crypto::OpenError::TooShort => "Blob malformed".to_string(),
        voltius_crypto::OpenError::Rejected => {
            "Decryption failed — wrong key or corrupted blob".to_string()
        }
    })?;
    serde_json::from_slice(&plaintext).map_err(|e| e.to_string())
}

/// Directory id the plugin layer reserves for its own bookkeeping files.
const PLUGIN_META_ID: &str = "__meta__";
const PLUGIN_META_PREFIX: &str = "plugins/__meta__/";
const PLUGIN_DATA_PREFIX: &str = "plugin-data/";

/// Map a bundle filename to the path it restores to, or `None` when the name is
/// not one of the shapes the bundle produces. A blob is decrypted with the user's
/// own key, but it still arrives over the network, so the leaf name is required to
/// be a plain file — no separators, no `..` — and everything else is refused.
fn restore_dest(dir: &std::path::Path, filename: &str) -> Option<std::path::PathBuf> {
    if let Some(sub) = filename.strip_prefix(PLUGIN_META_PREFIX) {
        return Some(
            dir.join("plugins")
                .join(PLUGIN_META_ID)
                .join(plain_leaf(sub)?),
        );
    }
    if let Some(sub) = filename.strip_prefix(PLUGIN_DATA_PREFIX) {
        return Some(dir.join("plugin-data").join(plain_leaf(sub)?));
    }
    Some(dir.join(plain_leaf(filename)?))
}

/// Remove sync-excluded objects from an outbound blob payload, in place.
///
/// For each `ENTITY_FILES` entry, drops array elements whose `"id"` is in
/// `excluded`. For secrets, drops every key whose object-id segment (the 2nd
/// `:`-delimited token) is excluded — from BOTH `secrets` and `clocks`, so the
/// omission is never mistaken for a deletion tombstone by `mergeSecrets`.
/// Non-entity files and non-excluded ids are left untouched.
fn strip_excluded(
    files: &mut HashMap<String, String>,
    secrets: &mut HashMap<String, String>,
    clocks: &mut HashMap<String, String>,
    excluded: &HashSet<String>,
) {
    if excluded.is_empty() {
        return;
    }

    for name in ENTITY_FILES {
        let Some(content) = files.get(*name) else {
            continue;
        };
        let Ok(serde_json::Value::Array(items)) =
            serde_json::from_str::<serde_json::Value>(content)
        else {
            continue; // not a JSON array — leave as-is (defensive)
        };
        let kept: Vec<serde_json::Value> = items
            .into_iter()
            .filter(|it| {
                let id = it.get("id").and_then(|v| v.as_str());
                !matches!(id, Some(id) if excluded.contains(id))
            })
            .collect();
        if let Ok(s) = serde_json::to_string(&serde_json::Value::Array(kept)) {
            files.insert((*name).to_string(), s);
        }
    }

    drop_secrets(secrets, clocks, |key| {
        key.split(':')
            .nth(1)
            .map(|id| excluded.contains(id))
            .unwrap_or(false)
    });
}

fn drop_secrets(
    secrets: &mut HashMap<String, String>,
    clocks: &mut HashMap<String, String>,
    drop: impl Fn(&str) -> bool,
) {
    secrets.retain(|k, _| !drop(k));
    clocks.retain(|k, _| !drop(k));
}

fn strip_secret_prefixes(
    secrets: &mut HashMap<String, String>,
    clocks: &mut HashMap<String, String>,
    prefixes: &[String],
) {
    drop_secrets(secrets, clocks, |key| {
        prefixes.iter().any(|p| key.starts_with(p.as_str()))
    });
}

/// Collect every `*.json` in `dir` into `files`, keyed by `prefix` + filename.
/// Keys present in `skip` are omitted — that is how a device withholds a config
/// file (e.g. `theme.json`) from the uploaded blob. A missing directory is not
/// an error: not every install has plugins.
fn collect_json_dir(
    files: &mut HashMap<String, String>,
    dir: &Path,
    prefix: &str,
    skip: &HashSet<String>,
) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() || path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let (Some(name), Ok(content)) = (
            path.file_name().and_then(|n| n.to_str()),
            fs::read_to_string(&path),
        ) else {
            continue;
        };
        let key = format!("{prefix}{name}");
        if skip.contains(&key) {
            continue;
        }
        files.insert(key, content);
    }
}

#[tauri::command]
pub fn backup_export(
    state: tauri::State<SecretsStore>,
    enc_key: Vec<u8>,
    account_id: String,
    device_id: String,
    excluded_ids: Option<Vec<String>>,
    skip_files: Option<Vec<String>>,
    skip_secret_prefixes: Option<Vec<String>>,
) -> Result<Vec<u8>, String> {
    let key = blob_key(&enc_key)?;

    let header = BlobHeader {
        version: BLOB_VERSION,
        account_id,
        device_id,
        created_at: chrono::Utc::now().to_rfc3339(),
    };
    let header_json = serde_json::to_vec(&header).map_err(|e| e.to_string())?;

    let mut files = HashMap::new();
    let dir = config_dir();

    let skip: HashSet<String> = skip_files.unwrap_or_default().into_iter().collect();

    // Root JSON files (connections.json, identities.json, plugin-registry.json, …),
    // each plugin's api.storage, and the installed-plugin list that lets a fresh
    // device restore the user's plugin set — the reinstall itself happens
    // client-side and stays hash-verified.
    collect_json_dir(&mut files, &dir, "", &skip);
    collect_json_dir(&mut files, &dir.join("plugin-data"), "plugin-data/", &skip);
    collect_json_dir(
        &mut files,
        &dir.join("plugins").join(PLUGIN_META_ID),
        PLUGIN_META_PREFIX,
        &skip,
    );
    let data = state.export_all()?;
    let mut secrets = data.secrets;
    let mut clocks = data.clocks;
    let excluded: HashSet<String> = excluded_ids.unwrap_or_default().into_iter().collect();
    strip_excluded(&mut files, &mut secrets, &mut clocks, &excluded);
    strip_secret_prefixes(
        &mut secrets,
        &mut clocks,
        &skip_secret_prefixes.unwrap_or_default(),
    );
    let payload = BlobPayload {
        files,
        secrets,
        secret_clocks: clocks,
    };
    let payload_json = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;

    seal_blob(key, &header_json, &payload_json)
}

#[derive(Serialize)]
pub struct ImportResult {
    pub account_id: String,
}

#[tauri::command]
pub fn backup_import(
    state: tauri::State<SecretsStore>,
    enc_key: Vec<u8>,
    blob: Vec<u8>,
) -> Result<ImportResult, String> {
    let (header_json, _) = split_blob(&blob)?;
    let header: BlobHeader = serde_json::from_slice(header_json).map_err(|e| e.to_string())?;

    let payload = decrypt_blob(&enc_key, &blob)?;

    let dir = config_dir();
    for (filename, content) in payload.files {
        let Some(dest) = restore_dest(&dir, &filename) else {
            // Not a shape we write back (unknown subdirectory, or a name that
            // would escape config_dir) — skip rather than fail the whole import.
            continue;
        };
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Cannot create {}: {e}", parent.display()))?;
        }
        write_atomic(&dest, content.as_bytes())
            .map_err(|e| format!("Failed to restore {filename}: {}", String::from(e)))?;
    }
    state.replace_all(payload.secrets, payload.secret_clocks)?;

    Ok(ImportResult {
        account_id: header.account_id,
    })
}

// ─── CRDT sync helpers ────────────────────────────────────────────────────────

/// All entity JSON files that participate in CRDT merge.
/// To add a new entity type, add its filename here — nothing else changes in the sync layer.
pub const ENTITY_FILES: &[&str] = &[
    "connections.json",
    "identities.json",
    "ssh_keys.json",
    "folders.json",
    "snippets.json",
    "snippet_folders.json",
    "port_forwarding_rules.json",
    "lan_group.json",
    "favorite_commands.json",
    "synced_plugins.json",
];

/// Decrypt a remote blob and return its payload without writing anything to disk.
/// Used by the TypeScript CRDT merge to inspect remote device state.
#[tauri::command]
pub fn backup_decrypt(enc_key: Vec<u8>, blob: Vec<u8>) -> Result<BlobPayload, String> {
    decrypt_blob(&enc_key, &blob)
}

fn read_entity_files(dir: &Path) -> HashMap<String, String> {
    ENTITY_FILES
        .iter()
        .map(|name| {
            let content = fs::read_to_string(dir.join(name)).unwrap_or_else(|_| "[]".to_string());
            (name.to_string(), content)
        })
        .collect()
}

/// Changes whenever any entity file does.
fn revision_of(files: &HashMap<String, String>) -> String {
    let mut hash = Sha256::new();
    for name in ENTITY_FILES {
        hash.update(Sha256::digest(files.get(*name).map_or("", String::as_str)));
    }
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// Returns false, with nothing written, when the files no longer are what
/// `expected_revision` was taken from.
fn write_entity_files(
    dir: &Path,
    files: &HashMap<String, String>,
    expected_revision: Option<&str>,
) -> Result<bool, String> {
    if expected_revision.is_some_and(|expected| revision_of(&read_entity_files(dir)) != expected) {
        return Ok(false);
    }
    for (filename, content) in files {
        if ENTITY_FILES.contains(&filename.as_str()) {
            write_atomic(&dir.join(filename), content.as_bytes())
                .map_err(|e| format!("Failed to write {filename}: {}", String::from(e)))?;
        }
    }
    Ok(true)
}

#[derive(Serialize)]
pub struct LocalState {
    #[serde(flatten)]
    payload: BlobPayload,
    /// For `state_import`, to tell whether an edit landed since this read.
    revision: String,
}

/// Export the current local entity state as a raw (unencrypted) payload.
/// Returns the structure of backup_decrypt, so TypeScript can merge both sides uniformly,
/// plus the revision a write based on it has to name.
#[tauri::command]
pub fn state_export_raw(state: tauri::State<SecretsStore>) -> Result<LocalState, String> {
    let files = read_entity_files(&config_dir());
    let revision = revision_of(&files);
    let data = state.export_all()?;
    Ok(LocalState {
        payload: BlobPayload {
            files,
            secrets: data.secrets,
            secret_clocks: data.clocks,
        },
        revision,
    })
}

/// Write CRDT-merged entity arrays to disk.
/// `files` maps filename → merged JSON array string (including tombstones).
/// Only filenames listed in ENTITY_FILES are written; others are ignored.
/// `secrets`/`secret_clocks` are the fully-merged secret set and its per-secret clocks,
/// so deletions (tombstones present in `secret_clocks` but absent from `secrets`) take
/// effect. Secrets changed since the merge read them are kept unless `replace_secrets`.
///
/// Every save of an entity rewrites its whole file, and so does this: with
/// `expected_revision` it writes nothing and returns false if an edit landed since
/// `state_export_raw` returned that revision, and the caller merges again. The check holds
/// up to the write only because Tauri runs commands that aren't async one at a time: this
/// one and every command that saves an entity file have to stay that way.
#[tauri::command]
pub fn state_import(
    state: tauri::State<SecretsStore>,
    files: HashMap<String, String>,
    secrets: HashMap<String, String>,
    secret_clocks: Option<HashMap<String, String>>,
    replace_secrets: Option<bool>,
    expected_revision: Option<String>,
) -> Result<bool, String> {
    if !write_entity_files(&config_dir(), &files, expected_revision.as_deref())? {
        return Ok(false);
    }
    let clocks = secret_clocks.unwrap_or_default();
    if replace_secrets.unwrap_or(false) {
        state.replace_all(secrets, clocks)?;
    } else {
        state.apply_merge(secrets, clocks)?;
    }
    Ok(true)
}

fn load_root(name: &str) -> Option<String> {
    std::fs::read_to_string(config_dir().join(name)).ok()
}

fn save_root(name: &str, state: String, command: &str) -> Result<(), String> {
    write_atomic(&config_dir().join(name), state.as_bytes())
        .map_err(|e| format!("{command} failed: {}", String::from(e)))
}

// ─── Theme preferences ────────────────────────────────────────────────────────

#[tauri::command]
pub fn theme_load() -> Option<String> {
    load_root("theme.json")
}

#[tauri::command]
pub fn theme_save(state: String) -> Result<(), String> {
    save_root("theme.json", state, "theme_save")
}

// ─── App settings ─────────────────────────────────────────────────────────────

#[tauri::command]
pub fn settings_load() -> Option<String> {
    load_root("settings.json")
}

#[tauri::command]
pub fn settings_save(state: String) -> Result<(), String> {
    save_root("settings.json", state, "settings_save")
}

// ─── Cross-device live-session manifest ──────────────────────────────────────
// Stored as a root JSON file in config_dir() so backup_export bundles it into
// the encrypted per-device sync blob automatically.

#[tauri::command]
pub fn live_sessions_load() -> Option<String> {
    load_root("live_sessions.json")
}

#[tauri::command]
pub fn live_sessions_save(state: String) -> Result<(), String> {
    save_root("live_sessions.json", state, "live_sessions_save")
}

#[tauri::command]
pub fn ssh_config_state_load() -> Option<String> {
    load_root("ssh-config.json")
}

#[tauri::command]
pub fn ssh_config_state_save(state: String) -> Result<(), String> {
    save_root("ssh-config.json", state, "ssh_config_state_save")
}

#[tauri::command]
pub fn device_hostname() -> String {
    host_name().unwrap_or_else(|| "Unknown device".to_string())
}

pub fn host_name() -> Option<String> {
    // Android's kernel hostname is always "localhost", so fall back to the
    // user-facing device model (e.g. "Pixel 8") via system properties.
    #[cfg(target_os = "android")]
    if let Some(name) = android_device_name() {
        return Some(name);
    }
    hostname::get().ok().and_then(|h| h.into_string().ok())
}

#[cfg(target_os = "android")]
fn android_device_name() -> Option<String> {
    fn getprop(key: &str) -> String {
        std::process::Command::new("getprop")
            .arg(key)
            .output()
            .ok()
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .map(|s| s.trim().to_string())
            .unwrap_or_default()
    }
    let model = getprop("ro.product.model");
    if model.is_empty() {
        return None;
    }
    let manufacturer = getprop("ro.product.manufacturer");
    // Avoid "Samsung Galaxy"/"samsung SM-..." dupes when model already names the brand.
    if manufacturer.is_empty()
        || model
            .to_lowercase()
            .starts_with(&manufacturer.to_lowercase())
    {
        Some(model)
    } else {
        Some(format!("{manufacturer} {model}"))
    }
}

// ─── Auto-update preference ─────────────────────────────────────────────────────

fn default_true() -> bool {
    true
}

#[derive(Serialize, Deserialize)]
struct UpdaterPrefs {
    #[serde(default = "default_true")]
    auto: bool,
}

const AUTO_DOWNLOAD_KEY: &str = "updates.autoDownload";

/// Missing/unreadable file ⇒ enabled.
fn stored_auto() -> bool {
    match fs::read_to_string(config_dir().join("updater.json")) {
        Ok(s) => serde_json::from_str::<UpdaterPrefs>(&s)
            .map(|p| p.auto)
            .unwrap_or(true),
        Err(_) => true,
    }
}

fn auto_download(doc: &crate::policy::PolicyDoc, stored: impl FnOnce() -> bool) -> bool {
    doc.locked_bool(AUTO_DOWNLOAD_KEY).unwrap_or_else(stored)
}

fn refuse_locked_auto(doc: &crate::policy::PolicyDoc) -> Result<(), String> {
    if crate::policy::blocks_user_write(doc, AUTO_DOWNLOAD_KEY) {
        return Err(crate::policy::locked_message(AUTO_DOWNLOAD_KEY));
    }
    Ok(())
}

/// Whether updates download without asking.
pub fn updater_auto_enabled() -> bool {
    auto_download(&crate::policy::load_machine().doc, stored_auto)
}

#[tauri::command]
pub fn updater_get_auto() -> bool {
    updater_auto_enabled()
}

#[tauri::command]
pub fn updater_set_auto(enabled: bool) -> Result<(), String> {
    refuse_locked_auto(&crate::policy::load_machine().doc)?;
    let body = serde_json::to_string(&UpdaterPrefs { auto: enabled }).map_err(|e| e.to_string())?;
    fs::write(config_dir().join("updater.json"), body)
        .map_err(|e| format!("updater_set_auto failed: {e}"))
}

#[cfg(test)]
#[allow(clippy::disallowed_methods)]
mod tests {
    use super::*;

    fn policy_doc(policy: serde_json::Value) -> crate::policy::PolicyDoc {
        let text = serde_json::json!({"version": 1, "policy": policy}).to_string();
        let (doc, issues) = crate::policy::parse(&text);
        assert!(issues.is_empty(), "{issues:?}");
        doc
    }

    #[test]
    fn auto_download_follows_the_stored_choice_without_a_lock() {
        let doc = policy_doc(serde_json::json!({}));
        assert!(!auto_download(&doc, || false));
        assert!(auto_download(&doc, || true));
        assert!(refuse_locked_auto(&doc).is_ok());
    }

    #[test]
    fn auto_download_lock_overrides_and_refuses_the_toggle() {
        for locked in [true, false] {
            let doc = policy_doc(serde_json::json!({"updates.autoDownload": locked}));
            assert_eq!(auto_download(&doc, || !locked), locked);
            assert_eq!(
                refuse_locked_auto(&doc).unwrap_err(),
                "updates.autoDownload is locked by your organization's policy"
            );
        }
    }

    #[test]
    fn a_merge_is_not_written_over_an_edit_it_has_not_seen() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let merged = HashMap::from([("connections.json".to_string(), "[1]".to_string())]);
        let edits: [(&str, &str); 3] = [
            ("connections.json", "[2]"),
            // A file that did not exist yet, and one the merge does not carry.
            ("ssh_keys.json", "[3]"),
            ("folders.json", "[4]"),
        ];
        for (name, content) in edits {
            let revision = revision_of(&read_entity_files(dir));
            fs::write(dir.join(name), content).unwrap();
            assert!(!write_entity_files(dir, &merged, Some(&revision)).unwrap());
            assert_eq!(read_entity_files(dir)[name], content);
            assert_eq!(read_entity_files(dir)["connections.json"], "[2]");
        }

        let revision = revision_of(&read_entity_files(dir));
        assert!(write_entity_files(dir, &merged, Some(&revision)).unwrap());
        assert_eq!(read_entity_files(dir)["connections.json"], "[1]");
        assert_eq!(read_entity_files(dir)["ssh_keys.json"], "[3]");
    }

    #[test]
    fn a_write_without_a_revision_replaces_whatever_is_there() {
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("connections.json"), "[1]").unwrap();
        let files = HashMap::from([
            ("connections.json".to_string(), "[]".to_string()),
            ("other.json".to_string(), "[]".to_string()),
        ]);
        assert!(write_entity_files(tmp.path(), &files, None).unwrap());
        assert_eq!(read_entity_files(tmp.path())["connections.json"], "[]");
        assert!(!tmp.path().join("other.json").exists());
    }

    #[test]
    fn the_revision_tells_apart_content_that_moved_between_files() {
        let moved = |name: &str| HashMap::from([(name.to_string(), "[1]".to_string())]);
        assert_ne!(
            revision_of(&moved("connections.json")),
            revision_of(&moved("ssh_keys.json"))
        );
    }

    #[test]
    fn the_exported_state_keeps_the_payload_at_the_top_level() {
        let state = LocalState {
            payload: BlobPayload {
                files: HashMap::new(),
                secrets: HashMap::new(),
                secret_clocks: HashMap::new(),
            },
            revision: "r".into(),
        };
        assert_eq!(
            serde_json::to_value(state).unwrap(),
            serde_json::json!({"files": {}, "secrets": {}, "secret_clocks": {}, "revision": "r"})
        );
    }

    #[test]
    fn lan_group_is_an_entity_file() {
        assert!(ENTITY_FILES.contains(&"lan_group.json"));
    }

    #[test]
    fn collect_json_dir_skips_named_files_and_prefixes_the_rest() {
        let dir = std::env::temp_dir().join(format!("voltius-skip-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("theme.json"), r#"{"activeThemeId":"voltius"}"#).unwrap();
        fs::write(dir.join("connections.json"), "[]").unwrap();
        fs::write(dir.join("notes.txt"), "ignored").unwrap();

        let mut files = HashMap::new();
        let skip: HashSet<String> = ["theme.json".to_string()].into_iter().collect();
        collect_json_dir(&mut files, &dir, "", &skip);

        assert!(
            !files.contains_key("theme.json"),
            "skipped file must not be collected"
        );
        assert_eq!(
            files.get("connections.json").map(String::as_str),
            Some("[]")
        );
        assert!(!files.contains_key("notes.txt"), "non-json must be ignored");

        let mut prefixed = HashMap::new();
        collect_json_dir(&mut prefixed, &dir, "plugin-data/", &HashSet::new());
        assert!(
            prefixed.contains_key("plugin-data/theme.json"),
            "prefix applies to the key"
        );

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn collect_json_dir_skip_matches_the_prefixed_key_not_the_bare_filename() {
        let dir = std::env::temp_dir().join(format!("voltius-skip-key-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("theme.json"), r#"{"activeThemeId":"voltius"}"#).unwrap();

        let mut files = HashMap::new();
        let skip: HashSet<String> = ["plugin-data/theme.json".to_string()].into_iter().collect();
        collect_json_dir(&mut files, &dir, "plugin-data/", &skip);
        assert!(
            !files.contains_key("plugin-data/theme.json"),
            "a skip entry for the prefixed key must skip the file"
        );

        let mut files = HashMap::new();
        let skip: HashSet<String> = ["theme.json".to_string()].into_iter().collect();
        collect_json_dir(&mut files, &dir, "plugin-data/", &skip);
        assert!(
            files.contains_key("plugin-data/theme.json"),
            "a skip entry for the bare filename must not match a differently-prefixed key"
        );

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn strip_excluded_removes_entity_and_its_secrets_from_both_maps() {
        let mut files = HashMap::new();
        files.insert(
            "connections.json".to_string(),
            r#"[{"id":"a"},{"id":"b"}]"#.to_string(),
        );
        // Non-entity file must be left completely untouched.
        files.insert(
            "settings.json".to_string(),
            r#"{"theme":"dark"}"#.to_string(),
        );

        let mut secrets = HashMap::new();
        secrets.insert("password:a".to_string(), "pw".to_string());
        secrets.insert("key:a:private".to_string(), "kp".to_string());
        secrets.insert("key:shared:private".to_string(), "sk".to_string());

        let mut clocks = HashMap::new();
        clocks.insert("password:a".to_string(), "t".to_string());
        clocks.insert("key:shared:private".to_string(), "t".to_string());

        let excluded: HashSet<String> = ["a".to_string()].into_iter().collect();
        strip_excluded(&mut files, &mut secrets, &mut clocks, &excluded);

        // Entity "a" removed, sibling "b" kept.
        assert_eq!(files["connections.json"], r#"[{"id":"b"}]"#);
        // Non-entity file untouched.
        assert_eq!(files["settings.json"], r#"{"theme":"dark"}"#);
        // Excluded object's secrets gone from BOTH maps (no tombstone).
        assert!(!secrets.contains_key("password:a"));
        assert!(!secrets.contains_key("key:a:private"));
        assert!(!clocks.contains_key("password:a"));
        // A secret belonging to a NON-excluded id survives.
        assert!(secrets.contains_key("key:shared:private"));
        assert!(clocks.contains_key("key:shared:private"));
    }

    #[test]
    fn strip_excluded_withholds_the_global_proxy_password_by_its_id_segment() {
        let mut files = HashMap::new();
        let mut secrets: HashMap<String, String> = [
            ("proxy_password:__global__", "g"),
            ("proxy_password:h1", "h"),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
        let mut clocks = secrets.clone();
        let excluded: HashSet<String> = ["__global__".to_string()].into_iter().collect();
        strip_excluded(&mut files, &mut secrets, &mut clocks, &excluded);
        assert_eq!(
            secrets.keys().collect::<Vec<_>>(),
            vec!["proxy_password:h1"]
        );
        assert_eq!(clocks.keys().collect::<Vec<_>>(), vec!["proxy_password:h1"]);
    }

    #[test]
    fn strip_secret_prefixes_drops_matching_secrets_from_both_maps() {
        let mut secrets: HashMap<String, String> = [
            ("lan-group-secret:1", "g"),
            ("lan-group-secret:12", "g"),
            ("password:lan-group-secret", "p"),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
        let mut clocks = secrets.clone();
        strip_secret_prefixes(
            &mut secrets,
            &mut clocks,
            &["lan-group-secret:".to_string()],
        );
        assert_eq!(
            secrets.keys().collect::<Vec<_>>(),
            vec!["password:lan-group-secret"]
        );
        assert_eq!(
            clocks.keys().collect::<Vec<_>>(),
            vec!["password:lan-group-secret"]
        );
    }

    #[test]
    fn strip_excluded_empty_set_is_noop() {
        let mut files = HashMap::new();
        files.insert(
            "connections.json".to_string(),
            r#"[{"id":"a"}]"#.to_string(),
        );
        let mut secrets = HashMap::new();
        let mut clocks = HashMap::new();
        strip_excluded(&mut files, &mut secrets, &mut clocks, &HashSet::new());
        assert_eq!(files["connections.json"], r#"[{"id":"a"}]"#);
    }

    #[test]
    fn restore_dest_maps_each_bundle_shape_to_its_directory() {
        let dir = std::path::Path::new("/cfg");
        assert_eq!(
            restore_dest(dir, "connections.json"),
            Some(dir.join("connections.json"))
        );
        assert_eq!(
            restore_dest(dir, "plugin-data/plugin-docker.json"),
            Some(dir.join("plugin-data").join("plugin-docker.json"))
        );
        assert_eq!(
            restore_dest(dir, "plugins/__meta__/installed-plugins.json"),
            Some(
                dir.join("plugins")
                    .join("__meta__")
                    .join("installed-plugins.json")
            )
        );
    }

    #[test]
    fn restore_dest_refuses_names_that_escape_config_dir() {
        let dir = std::path::Path::new("/cfg");
        for name in [
            "../evil.json",
            "plugin-data/../../evil.json",
            "plugins/__meta__/../../evil.json",
            "plugins/__meta__/nested/evil.json",
            "plugin-data/",
            "plugins/__meta__/",
        ] {
            assert_eq!(restore_dest(dir, name), None, "should refuse {name}");
        }
    }

    #[test]
    fn restore_dest_ignores_unknown_subdirectories() {
        let dir = std::path::Path::new("/cfg");
        assert_eq!(restore_dest(dir, "plugins/plugin-docker/index.js"), None);
    }
}

/// Pinned bytes: a crate upgrade that changes data on disk or on the wire fails here.
#[cfg(test)]
mod known_answers {
    use super::*;

    #[test]
    fn an_existing_blob_still_decrypts() {
        let blob = crate::commands::crypto::decode_hex("0d0000007b2276657273696f6e223a327d1749ba6ca9fc3e90fb7a71871c4df3c0d737bff4e9b1a49acea2c6ccae70bfddac8c051a333b75341ef318862cdd777d45f1c659161e6ab7710d051fcaa0e9863267a08c61889a25efff11b0189c2b97e898334810d14f7889ca5ea18dc4d4b1e15b8e2168f69fbb").unwrap();
        let payload = decrypt_blob(&[9; 32], &blob).unwrap();
        assert_eq!(payload.files["a.json"], "{}");
        assert_eq!(payload.secrets["s"], "x");
    }
}
