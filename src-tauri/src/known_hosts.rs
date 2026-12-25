use crate::host_authorities::{self, HostAuthority};
use crate::proxy::authority;
use crate::recent_ids::RecentIds;
use crate::storage::config::{
    config_dir, load_host_authorities, load_known_hosts, save_host_authorities, save_known_hosts,
    KnownHost,
};
use crate::tls::{PinningVerifier, TLS_WEBPKI_MARKER};
use chrono::Utc;
use russh::keys::ssh_key::Fingerprint;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::sync::{oneshot, Mutex};
use uuid::Uuid;

// ─── Conflict resolution types ───────────────────────────────────────────────

/// What to do with a key or certificate never seen before for host:port.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FirstSight {
    Pin,
    Ask,
    /// A certificate authority covers the host, but it showed no valid certificate from it.
    CaExpected,
}

pub enum ConflictAction {
    AddNew,
    Replace,
    Abort,
}

#[derive(Default)]
struct Slots {
    waiting: HashMap<String, oneshot::Sender<ConflictAction>>,
    aborted: RecentIds<MAX_EARLY_ABORTS>,
}

const MAX_EARLY_ABORTS: usize = 32;
const ABORTED_BY_USER: &str = "Connection aborted by user.";

pub struct PendingConflicts(Mutex<Slots>);

impl PendingConflicts {
    pub fn new() -> Self {
        Self(Mutex::new(Slots::default()))
    }

    pub async fn resolve(&self, session_id: &str, action: ConflictAction) {
        if let Some(tx) = self.0.lock().await.waiting.remove(session_id) {
            let _ = tx.send(action);
        }
    }

    /// Aborts the session's prompt, or refuses it in advance if it has not been shown yet.
    pub async fn cancel(&self, session_id: &str) {
        let mut slots = self.0.lock().await;
        if let Some(tx) = slots.waiting.remove(session_id) {
            let _ = tx.send(ConflictAction::Abort);
            return;
        }
        slots.aborted.insert(session_id);
    }

    /// None when the session was cancelled before its prompt was shown.
    async fn wait(&self, session_id: &str) -> Option<oneshot::Receiver<ConflictAction>> {
        let mut slots = self.0.lock().await;
        if slots.aborted.take(session_id) {
            return None;
        }
        let (tx, rx) = oneshot::channel();
        slots.waiting.insert(session_id.to_string(), tx);
        Some(rx)
    }
}

// ─── Host key status ─────────────────────────────────────────────────────────

pub enum HostKeyStatus {
    /// Fingerprint matches a stored entry.
    Known,
    /// No entries for this host:port — TOFU.
    Unknown,
    /// Entries exist but none match the presented fingerprint.
    Changed { stored: Vec<KnownHost> },
}

// ─── Event payload ────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct HostKeyConflictEvent {
    pub session_id: String,
    pub host: String,
    pub port: u16,
    pub stored_entries: Vec<KnownHost>,
    pub new_fingerprint: String,
    /// A certificate authority covers this host, but it showed no valid certificate from it.
    pub certificate_expected: bool,
}

pub struct ConflictPrompt {
    pub session_id: String,
    pub pending: Arc<PendingConflicts>,
    pub emit: Box<dyn Fn(HostKeyConflictEvent) + Send + Sync>,
}

impl ConflictPrompt {
    pub fn via_app(
        app: AppHandle,
        event_prefix: &str,
        session_id: String,
        pending: Arc<PendingConflicts>,
    ) -> Self {
        let event = format!("{event_prefix}-{session_id}");
        Self {
            session_id,
            pending,
            emit: Box::new(move |payload| {
                let _ = app.emit(&event, payload);
            }),
        }
    }
}

fn changed_warning(host: &str, port: u16, stored: &[KnownHost], received: &str) -> String {
    let stored_fps: Vec<&str> = stored.iter().map(|e| e.fingerprint.as_str()).collect();
    format!(
        "WARNING: Host key changed for {}!\n\
         Stored   : {}\n\
         Received : {received}\n\n\
         This may indicate a MITM attack. \
         Remove the host from Known Hosts to reconnect.",
        authority(host, port),
        stored_fps.join(", "),
    )
}

// ─── Store ────────────────────────────────────────────────────────────────────

fn new_entry(host: &str, port: u16, fingerprint: String, vault_id: &str) -> KnownHost {
    let now = Utc::now().to_rfc3339();
    KnownHost {
        id: Uuid::new_v4().to_string(),
        host: host.to_string(),
        port,
        fingerprint,
        name: None,
        vault_id: vault_id.to_string(),
        created_at: now.clone(),
        updated_at: now,
        deleted_at: None,
        retired: false,
        key_type: None,
        learned: false,
        clocks: HashMap::new(),
    }
}

/// The most keys UpdateHostKeys lets one host:port hold.
pub const MAX_LIVE_HOST_KEYS: usize = 16;

fn live_for(e: &KnownHost, host: &str, port: u16) -> bool {
    e.deleted_at.is_none() && e.host == host && e.port == port
}

fn holds(entries: &[KnownHost], host: &str, port: u16, fingerprint: &str) -> bool {
    entries
        .iter()
        .any(|e| live_for(e, host, port) && e.fingerprint == fingerprint)
}

/// Trusted for host:port, or deleted there by the user: UpdateHostKeys never adds it.
fn settled(entries: &[KnownHost], host: &str, port: u16, fingerprint: &str) -> bool {
    entries.iter().any(|e| {
        e.host == host
            && e.port == port
            && e.fingerprint == fingerprint
            && (e.deleted_at.is_none() || !e.retired)
    })
}

fn soft_delete(e: &mut KnownHost, now: &str, retired: bool) {
    e.deleted_at = Some(now.to_string());
    e.updated_at = now.to_string();
    e.retired = retired;
}

pub struct KnownHostsStore {
    entries: Mutex<Vec<KnownHost>>,
    /// Certificate authorities trusted to vouch for host keys (`@cert-authority`).
    authorities: Mutex<Vec<HostAuthority>>,
}

impl KnownHostsStore {
    /// An empty in-memory store, no disk I/O. For tests.
    #[cfg(test)]
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(Vec::new()),
            authorities: Mutex::new(Vec::new()),
        }
    }

    /// An in-memory store already trusting each `(host, port, fingerprint)`. For tests.
    #[cfg(test)]
    pub fn pinned(keys: &[(&str, u16, &str)]) -> Self {
        let entries = keys
            .iter()
            .map(|&(host, port, fingerprint)| {
                new_entry(host, port, fingerprint.to_string(), "personal")
            })
            .collect();
        Self {
            entries: Mutex::new(entries),
            authorities: Mutex::new(Vec::new()),
        }
    }

    /// An in-memory store trusting `authorities`. For tests.
    #[cfg(test)]
    pub fn with_authorities(authorities: Vec<HostAuthority>) -> Self {
        Self {
            entries: Mutex::new(Vec::new()),
            authorities: Mutex::new(authorities),
        }
    }

    /// Load from disk, migrating the old HashMap-based format if present.
    pub fn load() -> Arc<Self> {
        // A corrupt file is already renamed aside by load_json, so this fallback loses nothing.
        let mut entries = load_known_hosts().unwrap_or_else(|e| {
            eprintln!("known_hosts: {e}");
            Vec::new()
        });

        // Migrate old app_data_dir-based key-value JSON (HashMap<"host:port", fingerprint>)
        let old_paths: Vec<std::path::PathBuf> = {
            let mut paths = Vec::new();
            // Old Tauri app_data_dir location
            if let Some(data_dir) = dirs::data_dir() {
                paths.push(data_dir.join("voltius").join("known_hosts.json"));
            }
            // Hidden file in config dir (original format)
            paths.push(config_dir().join(".known_hosts"));
            paths
        };

        for old_path in old_paths {
            if old_path.exists() {
                if let Ok(data) = std::fs::read_to_string(&old_path) {
                    if let Ok(map) = serde_json::from_str::<HashMap<String, String>>(&data) {
                        for (key, fingerprint) in map {
                            let mut parts = key.splitn(2, ':');
                            let host = parts.next().unwrap_or("").to_string();
                            let port: u16 = parts.next().and_then(|p| p.parse().ok()).unwrap_or(22);
                            if !entries.iter().any(|e| {
                                e.host == host && e.port == port && e.fingerprint == fingerprint
                            }) {
                                entries.push(new_entry(&host, port, fingerprint, "personal"));
                            }
                        }
                        save_known_hosts(&entries).ok();
                        std::fs::remove_file(&old_path).ok();
                    }
                }
            }
        }

        let authorities = load_host_authorities().unwrap_or_else(|e| {
            eprintln!("host_authorities: {e}");
            Vec::new()
        });
        Arc::new(Self {
            entries: Mutex::new(entries),
            authorities: Mutex::new(authorities),
        })
    }

    /// Fingerprints of the authorities trusted to vouch for host:port.
    pub async fn authorities_for(&self, host: &str, port: u16) -> Vec<Fingerprint> {
        self.authorities
            .lock()
            .await
            .iter()
            .filter(|a| host_authorities::applies_to(a, host, port))
            .filter_map(|a| a.fingerprint.parse().ok())
            .collect()
    }

    pub async fn list_authorities(&self) -> Vec<HostAuthority> {
        self.authorities.lock().await.clone()
    }

    /// Adds `authority` unless one with the same key, patterns and port is already trusted.
    pub async fn add_authority(
        &self,
        authority: HostAuthority,
    ) -> Result<Option<HostAuthority>, String> {
        let mut all = self.authorities.lock().await;
        if all.iter().any(|a| {
            a.fingerprint == authority.fingerprint
                && a.patterns == authority.patterns
                && a.port == authority.port
        }) {
            return Ok(None);
        }
        let mut next = all.clone();
        next.push(authority.clone());
        // Written before memory, so a failed save never leaves an authority trusted only until restart.
        save_host_authorities(&next)?;
        *all = next;
        Ok(Some(authority))
    }

    pub async fn delete_authority(&self, id: &str) -> Result<(), String> {
        let mut all = self.authorities.lock().await;
        let next: Vec<HostAuthority> = all.iter().filter(|a| a.id != id).cloned().collect();
        save_host_authorities(&next)?;
        *all = next;
        Ok(())
    }

    /// Check whether `fingerprint` matches any stored entry for `host:port`.
    pub async fn check(&self, host: &str, port: u16, fingerprint: &str) -> HostKeyStatus {
        let entries = self.entries.lock().await;
        let matching: Vec<&KnownHost> =
            entries.iter().filter(|e| live_for(e, host, port)).collect();

        if matching.is_empty() {
            return HostKeyStatus::Unknown;
        }
        if matching.iter().any(|e| e.fingerprint == fingerprint) {
            return HostKeyStatus::Known;
        }
        HostKeyStatus::Changed {
            stored: matching.into_iter().cloned().collect(),
        }
    }

    /// Ok when `fingerprint` is trusted for host:port; `first_sight` says whether a new one is
    /// pinned silently or asked about. `Ok(true)` only when it was trusted before.
    pub async fn verify_or_prompt(
        &self,
        host: &str,
        port: u16,
        fingerprint: String,
        prompt: Option<&ConflictPrompt>,
        first_sight: FirstSight,
    ) -> Result<bool, String> {
        let stored = match self.check(host, port, &fingerprint).await {
            HostKeyStatus::Known => return Ok(true),
            HostKeyStatus::Unknown if first_sight == FirstSight::Pin => {
                self.add_new(host, port, fingerprint, "personal").await;
                return Ok(false);
            }
            HostKeyStatus::Unknown => Vec::new(),
            HostKeyStatus::Changed { stored } => stored,
        };
        let Some(prompt) = prompt else {
            if stored.is_empty() && first_sight == FirstSight::Ask {
                return Err(format!(
                    "{} presented a certificate this device does not trust yet.",
                    authority(host, port)
                ));
            }
            if stored.is_empty() {
                return Err(format!(
                    "{} is covered by a certificate authority but presented no valid \
                     certificate from it.",
                    authority(host, port)
                ));
            }
            return Err(changed_warning(host, port, &stored, &fingerprint));
        };
        let Some(rx) = prompt.pending.wait(&prompt.session_id).await else {
            return Err(ABORTED_BY_USER.into());
        };
        (prompt.emit)(HostKeyConflictEvent {
            session_id: prompt.session_id.clone(),
            host: host.to_string(),
            port,
            stored_entries: stored,
            new_fingerprint: fingerprint.clone(),
            certificate_expected: first_sight == FirstSight::CaExpected,
        });
        match rx.await {
            Ok(ConflictAction::AddNew) => {
                self.add_new(host, port, fingerprint, "personal").await;
                Ok(false)
            }
            Ok(ConflictAction::Replace) => {
                self.replace_all(host, port, fingerprint, "personal").await;
                Ok(false)
            }
            _ => Err(ABORTED_BY_USER.into()),
        }
    }

    /// After a TLS handshake: remembers a CA-vouched host, else checks the refused certificate's pin.
    pub async fn trust_certificate(
        &self,
        host: &str,
        port: u16,
        verifier: &PinningVerifier,
        prompt: Option<&ConflictPrompt>,
    ) -> Result<(), String> {
        if verifier.accepted_by_webpki() {
            self.add_once(host, port, TLS_WEBPKI_MARKER).await;
            return Ok(());
        }
        match verifier.rejected_fingerprint() {
            Some(fp) => self
                .verify_or_prompt(host, port, fp, prompt, FirstSight::Pin)
                .await
                .map(drop),
            None => Ok(()),
        }
    }

    /// Add a new entry (TOFU or "Add as new" conflict resolution).
    pub async fn add_new(
        &self,
        host: &str,
        port: u16,
        fingerprint: String,
        vault_id: &str,
    ) -> KnownHost {
        let entry = new_entry(host, port, fingerprint, vault_id);
        let mut entries = self.entries.lock().await;
        entries.push(entry.clone());
        save_known_hosts(&entries).ok();
        entry
    }

    /// Whether a live entry trusts `fingerprint` for host:port.
    #[cfg(test)]
    pub async fn is_known(&self, host: &str, port: u16, fingerprint: &str) -> bool {
        holds(&self.entries.lock().await, host, port, fingerprint)
    }

    /// Of `fingerprints`, the ones UpdateHostKeys may still learn for host:port.
    pub async fn unlearned(&self, host: &str, port: u16, fingerprints: &[String]) -> Vec<String> {
        let entries = self.entries.lock().await;
        fingerprints
            .iter()
            .filter(|fp| !settled(&entries, host, port, fp))
            .cloned()
            .collect()
    }

    /// OpenSSH's UpdateHostKeys for host:port, in one write: retires the live keys the
    /// server no longer `announced` and adds the `proven` ones. Returns (added, retired).
    pub async fn update_host_keys(
        &self,
        host: &str,
        port: u16,
        session_fingerprint: &str,
        announced: &[String],
        proven: &[String],
    ) -> (usize, usize) {
        let mut entries = self.entries.lock().await;
        // Another tab may have replaced the session's key meanwhile.
        let Some(vault_id) = entries
            .iter()
            .find(|e| live_for(e, host, port) && e.fingerprint == session_fingerprint)
            .map(|e| e.vault_id.clone())
        else {
            return (0, 0);
        };
        if !announced.iter().any(|fp| fp == session_fingerprint) {
            return (0, 0);
        }
        let now = Utc::now().to_rfc3339();
        let mut retired = 0;
        // TLS pins share this store; only SSH key fingerprints are the server's to retire.
        for e in entries.iter_mut().filter(|e| {
            live_for(e, host, port)
                && e.fingerprint.starts_with("SHA256:")
                && !announced.contains(&e.fingerprint)
        }) {
            soft_delete(e, &now, true);
            retired += 1;
        }
        let mut added = 0;
        for fp in proven {
            let live = entries.iter().filter(|e| live_for(e, host, port)).count();
            if live >= MAX_LIVE_HOST_KEYS {
                break;
            }
            if !settled(&entries, host, port, fp) {
                let mut entry = new_entry(host, port, fp.clone(), &vault_id);
                entry.learned = true;
                entries.push(entry);
                added += 1;
            }
        }
        if added + retired > 0 {
            save_known_hosts(&entries).ok();
        }
        (added, retired)
    }

    /// Fills in the key type of live host:port entries that lack one, from `(fingerprint, type)` pairs.
    pub async fn note_key_types(&self, host: &str, port: u16, types: &[(String, String)]) {
        let mut entries = self.entries.lock().await;
        let mut changed = false;
        for e in entries
            .iter_mut()
            .filter(|e| live_for(e, host, port) && e.key_type.is_none())
        {
            if let Some((_, key_type)) = types.iter().find(|(fp, _)| *fp == e.fingerprint) {
                e.key_type = Some(key_type.clone());
                changed = true;
            }
        }
        if changed {
            save_known_hosts(&entries).ok();
        }
    }

    /// Adds `fingerprint` for host:port unless a live entry already holds it.
    pub async fn add_once(&self, host: &str, port: u16, fingerprint: &str) {
        let mut entries = self.entries.lock().await;
        if holds(&entries, host, port, fingerprint) {
            return;
        }
        entries.push(new_entry(host, port, fingerprint.to_string(), "personal"));
        save_known_hosts(&entries).ok();
    }

    /// Soft-delete all entries for host:port and add a new one ("Replace" resolution).
    pub async fn replace_all(
        &self,
        host: &str,
        port: u16,
        fingerprint: String,
        vault_id: &str,
    ) -> KnownHost {
        let now = Utc::now().to_rfc3339();
        {
            let mut entries = self.entries.lock().await;
            for e in entries.iter_mut().filter(|e| live_for(e, host, port)) {
                soft_delete(e, &now, true);
            }
            save_known_hosts(&entries).ok();
        }
        self.add_new(host, port, fingerprint, vault_id).await
    }

    /// Trust `fingerprint` for host:port.
    ///
    /// Without `replace`, a host that already has live entries is refused:
    /// `check` returns `Known` on ANY matching entry, so adding a second key
    /// leaves the old one accepted too and the host authenticates with either.
    pub async fn trust(
        &self,
        host: &str,
        port: u16,
        fingerprint: String,
        vault_id: &str,
        replace: bool,
    ) -> Result<(KnownHost, Vec<KnownHost>), String> {
        let existing = self.entries_for(host, port).await;
        if replace {
            let entry = self.replace_all(host, port, fingerprint, vault_id).await;
            return Ok((entry, existing));
        }
        if !existing.is_empty() {
            let stored = existing
                .iter()
                .map(|e| e.fingerprint.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            return Err(format!(
                "{} already trusts {stored}. Superseding a stored key requires replace: true.",
                authority(host, port)
            ));
        }
        Ok((
            self.add_new(host, port, fingerprint, vault_id).await,
            vec![],
        ))
    }

    /// Soft-delete an entry by id.
    pub async fn delete(&self, id: &str) {
        let now = Utc::now().to_rfc3339();
        let mut entries = self.entries.lock().await;
        if let Some(e) = entries.iter_mut().find(|e| e.id == id) {
            soft_delete(e, &now, false);
        }
        save_known_hosts(&entries).ok();
    }

    /// List all non-deleted entries.
    pub async fn list(&self) -> Vec<KnownHost> {
        self.entries
            .lock()
            .await
            .iter()
            .filter(|e| e.deleted_at.is_none())
            .cloned()
            .collect()
    }

    /// Live (not soft-deleted) entries for one host:port.
    pub async fn entries_for(&self, host: &str, port: u16) -> Vec<KnownHost> {
        self.entries
            .lock()
            .await
            .iter()
            .filter(|e| live_for(e, host, port))
            .cloned()
            .collect()
    }

    pub async fn fingerprints_for(&self, host: &str, port: u16) -> Vec<String> {
        self.entries_for(host, port)
            .await
            .into_iter()
            .map(|e| e.fingerprint)
            .collect()
    }

    /// Move an entry to a different vault.
    pub async fn move_vault(&self, id: &str, vault_id: &str) {
        let now = Utc::now().to_rfc3339();
        let mut entries = self.entries.lock().await;
        if let Some(e) = entries.iter_mut().find(|e| e.id == id) {
            e.vault_id = vault_id.to_string();
            e.updated_at = now;
        }
        save_known_hosts(&entries).ok();
    }

    /// Copy an entry to a different vault, returning the new copy.
    pub async fn copy_to_vault(&self, id: &str, vault_id: &str) -> Option<KnownHost> {
        let source = {
            let entries = self.entries.lock().await;
            entries.iter().find(|e| e.id == id).cloned()
        }?;
        let now = Utc::now().to_rfc3339();
        let copy = KnownHost {
            id: Uuid::new_v4().to_string(),
            vault_id: vault_id.to_string(),
            created_at: now.clone(),
            updated_at: now,
            deleted_at: None,
            retired: false,
            clocks: HashMap::new(),
            ..source
        };
        let mut entries = self.entries.lock().await;
        entries.push(copy.clone());
        save_known_hosts(&entries).ok();
        Some(copy)
    }
}

#[cfg(test)]
mod trust_tests {
    use super::*;

    #[tokio::test]
    async fn learned_keys_need_a_live_session_key_and_never_return_once_deleted() {
        let store =
            KnownHostsStore::pinned(&[("h", 22, "SHA256:session"), ("h", 22, "SHA256:old")]);
        let old = store
            .entries_for("h", 22)
            .await
            .into_iter()
            .find(|e| e.fingerprint == "SHA256:old")
            .unwrap();
        store.delete(&old.id).await;
        let want = [
            "SHA256:old".to_string(),
            "SHA256:new".to_string(),
            "SHA256:session".to_string(),
        ];

        assert_eq!(store.unlearned("h", 22, &want).await, ["SHA256:new"]);
        assert_eq!(
            store
                .update_host_keys("h", 22, "SHA256:session", &want, &want)
                .await,
            (1, 0)
        );
        assert!(store.is_known("h", 22, "SHA256:new").await);
        assert!(!store.is_known("h", 22, "SHA256:old").await);

        store
            .replace_all("h", 22, "SHA256:other".into(), "personal")
            .await;
        let late = ["SHA256:session".to_string(), "SHA256:late".to_string()];
        assert_eq!(
            store
                .update_host_keys("h", 22, "SHA256:session", &late, &late)
                .await,
            (0, 0)
        );
        assert!(!store.is_known("h", 22, "SHA256:late").await);
    }

    #[tokio::test]
    async fn learned_keys_are_marked_and_key_types_fill_in_once() {
        let store = KnownHostsStore::pinned(&[("h", 22, "SHA256:session")]);
        let announced = ["SHA256:session".to_string(), "SHA256:new".to_string()];
        store
            .update_host_keys("h", 22, "SHA256:session", &announced, &announced[1..])
            .await;
        store
            .note_key_types(
                "h",
                22,
                &[
                    ("SHA256:session".into(), "ssh-ed25519".into()),
                    ("SHA256:new".into(), "ecdsa-sha2-nistp256".into()),
                ],
            )
            .await;
        store
            .note_key_types("h", 22, &[("SHA256:session".into(), "ssh-rsa".into())])
            .await;
        let entries = store.entries_for("h", 22).await;
        let marks: Vec<(&str, Option<&str>, bool)> = entries
            .iter()
            .map(|e| (e.fingerprint.as_str(), e.key_type.as_deref(), e.learned))
            .collect();
        assert_eq!(
            marks,
            [
                ("SHA256:session", Some("ssh-ed25519"), false),
                ("SHA256:new", Some("ecdsa-sha2-nistp256"), true),
            ]
        );
    }

    #[tokio::test]
    async fn keys_the_server_stops_announcing_are_retired_and_may_be_learned_again() {
        let store = KnownHostsStore::pinned(&[
            ("h", 22, "SHA256:session"),
            ("h", 22, "SHA256:retired"),
            ("h", 22, "tls-sha256:pin"),
            ("h", 2222, "SHA256:other-port"),
        ]);
        let announced = ["SHA256:session".to_string(), "SHA256:new".to_string()];
        assert_eq!(
            store
                .update_host_keys("h", 22, "SHA256:session", &announced, &announced[1..])
                .await,
            (1, 1)
        );
        assert_eq!(
            store.fingerprints_for("h", 22).await,
            ["SHA256:session", "tls-sha256:pin", "SHA256:new"]
        );
        assert!(store.is_known("h", 2222, "SHA256:other-port").await);

        let back = [
            "SHA256:session".to_string(),
            "SHA256:new".to_string(),
            "SHA256:retired".to_string(),
        ];
        assert_eq!(store.unlearned("h", 22, &back).await, ["SHA256:retired"]);
        assert_eq!(
            store
                .update_host_keys("h", 22, "SHA256:session", &back, &back[2..])
                .await,
            (1, 0)
        );
        assert!(store.is_known("h", 22, "SHA256:retired").await);
    }

    #[tokio::test]
    async fn an_announcement_without_the_session_key_changes_nothing() {
        let store =
            KnownHostsStore::pinned(&[("h", 22, "SHA256:session"), ("h", 22, "SHA256:old")]);
        let announced = ["SHA256:new".to_string()];
        assert_eq!(
            store
                .update_host_keys("h", 22, "SHA256:session", &announced, &announced)
                .await,
            (0, 0)
        );
        assert_eq!(
            store.fingerprints_for("h", 22).await,
            ["SHA256:session", "SHA256:old"]
        );
    }

    #[tokio::test]
    async fn keys_replaced_in_a_conflict_may_be_learned_again() {
        let store = KnownHostsStore::pinned(&[("h", 22, "SHA256:prior")]);
        store
            .replace_all("h", 22, "SHA256:session".into(), "personal")
            .await;
        let back = ["SHA256:session".to_string(), "SHA256:prior".to_string()];
        assert_eq!(store.unlearned("h", 22, &back).await, ["SHA256:prior"]);
    }

    #[tokio::test]
    async fn learning_stops_at_the_cap_of_live_keys_per_host() {
        let pinned: Vec<String> = (0..MAX_LIVE_HOST_KEYS)
            .map(|i| format!("SHA256:k{i}"))
            .collect();
        let keys: Vec<(&str, u16, &str)> = pinned.iter().map(|fp| ("h", 22, fp.as_str())).collect();
        let store = KnownHostsStore::pinned(&keys);
        let mut announced = pinned.clone();
        announced.push("SHA256:extra".into());
        let extra = &announced[MAX_LIVE_HOST_KEYS..];
        assert_eq!(
            store
                .update_host_keys("h", 22, "SHA256:k0", &announced, extra)
                .await,
            (0, 0)
        );
        assert!(!store.is_known("h", 22, "SHA256:extra").await);
    }

    #[tokio::test]
    async fn replace_supersedes_the_previous_entry_for_the_same_host_port() {
        let store = KnownHostsStore::new();
        store
            .add_new("h1", 22, "SHA256:old".into(), "personal")
            .await;

        let superseded = store.entries_for("h1", 22).await;
        assert_eq!(superseded.len(), 1);
        assert_eq!(superseded[0].fingerprint, "SHA256:old");

        store
            .replace_all("h1", 22, "SHA256:new".into(), "personal")
            .await;

        let live = store.entries_for("h1", 22).await;
        assert_eq!(
            live.len(),
            1,
            "the old entry must be soft-deleted, not left alongside"
        );
        assert_eq!(live[0].fingerprint, "SHA256:new");
    }

    #[tokio::test]
    async fn trust_without_replace_refuses_a_host_that_already_has_a_key() {
        let store = KnownHostsStore::new();
        store
            .add_new("h1", 22, "SHA256:old".into(), "personal")
            .await;

        let err = store
            .trust("h1", 22, "SHA256:evil".into(), "personal", false)
            .await
            .expect_err("a second accepted key must not be added silently");
        assert!(
            err.contains("SHA256:old"),
            "the error names the stored key: {}",
            err
        );
        assert!(
            err.contains("replace"),
            "the error names the way forward: {}",
            err
        );

        let live = store.entries_for("h1", 22).await;
        assert_eq!(live.len(), 1);
        assert_eq!(live[0].fingerprint, "SHA256:old");
        assert!(matches!(
            store.check("h1", 22, "SHA256:evil").await,
            HostKeyStatus::Changed { .. }
        ));
    }

    #[tokio::test]
    async fn trust_without_replace_adds_when_the_host_has_none() {
        let store = KnownHostsStore::new();
        let (entry, superseded) = store
            .trust("h1", 22, "SHA256:new".into(), "personal", false)
            .await
            .expect("a host with no stored key is trust-on-first-use");
        assert_eq!(entry.fingerprint, "SHA256:new");
        assert!(superseded.is_empty());
    }

    #[tokio::test]
    async fn trust_with_replace_reports_what_it_superseded() {
        let store = KnownHostsStore::new();
        store
            .add_new("h1", 22, "SHA256:old".into(), "personal")
            .await;
        let (entry, superseded) = store
            .trust("h1", 22, "SHA256:new".into(), "personal", true)
            .await
            .expect("replace supersedes");
        assert_eq!(entry.fingerprint, "SHA256:new");
        assert_eq!(superseded.len(), 1);
        assert_eq!(superseded[0].fingerprint, "SHA256:old");
    }
}

/// A prompt that answers every conflict with `action` and records what it was shown.
#[cfg(test)]
pub(crate) fn answering(
    action: fn() -> ConflictAction,
    seen: Arc<std::sync::Mutex<Vec<HostKeyConflictEvent>>>,
) -> ConflictPrompt {
    let pending = Arc::new(PendingConflicts::new());
    let answer = Arc::clone(&pending);
    ConflictPrompt {
        session_id: "s1".into(),
        pending,
        emit: Box::new(move |event| {
            let tx = answer
                .0
                .try_lock()
                .unwrap()
                .waiting
                .remove(&event.session_id)
                .unwrap();
            seen.lock().unwrap().push(event);
            let _ = tx.send(action());
        }),
    }
}

#[cfg(test)]
mod verify_tests {
    use super::*;

    #[tokio::test]
    async fn an_unknown_fingerprint_is_pinned_without_asking() {
        let store = KnownHostsStore::new();
        let known_before = store
            .verify_or_prompt("h", 443, "tls-sha256:aa".into(), None, FirstSight::Pin)
            .await
            .unwrap();
        assert!(!known_before);
        let pinned = store.entries_for("h", 443).await;
        assert_eq!(pinned.len(), 1);
        assert_eq!(pinned[0].fingerprint, "tls-sha256:aa");
    }

    #[tokio::test]
    async fn a_known_fingerprint_passes() {
        let store = KnownHostsStore::pinned(&[("h", 443, "tls-sha256:aa")]);
        assert!(store
            .verify_or_prompt("h", 443, "tls-sha256:aa".into(), None, FirstSight::Pin)
            .await
            .unwrap());
    }

    #[tokio::test]
    async fn a_changed_fingerprint_without_a_prompt_is_refused() {
        let store = KnownHostsStore::pinned(&[("h", 443, "tls-sha256:aa")]);
        let err = store
            .verify_or_prompt("h", 443, "tls-sha256:bb".into(), None, FirstSight::Pin)
            .await
            .unwrap_err();
        assert!(err.contains("changed"), "{err}");
        assert_eq!(store.fingerprints_for("h", 443).await, ["tls-sha256:aa"]);
    }

    #[tokio::test]
    async fn replace_supersedes_the_old_pin_after_asking() {
        let store = KnownHostsStore::pinned(&[("h", 443, "tls-sha256:aa")]);
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let prompt = answering(|| ConflictAction::Replace, Arc::clone(&seen));
        let known_before = store
            .verify_or_prompt(
                "h",
                443,
                "tls-sha256:bb".into(),
                Some(&prompt),
                FirstSight::Pin,
            )
            .await
            .unwrap();
        assert!(!known_before);
        assert_eq!(store.fingerprints_for("h", 443).await, ["tls-sha256:bb"]);
        assert_eq!(seen.lock().unwrap()[0].new_fingerprint, "tls-sha256:bb");
    }

    #[tokio::test]
    async fn abort_refuses() {
        let store = KnownHostsStore::pinned(&[("h", 443, "tls-sha256:aa")]);
        let prompt = answering(|| ConflictAction::Abort, Arc::default());
        let err = store
            .verify_or_prompt(
                "h",
                443,
                "tls-sha256:bb".into(),
                Some(&prompt),
                FirstSight::Pin,
            )
            .await
            .unwrap_err();
        assert!(err.contains("aborted"), "{err}");
        assert_eq!(store.fingerprints_for("h", 443).await, ["tls-sha256:aa"]);
    }

    #[tokio::test]
    async fn a_cancel_sent_before_the_prompt_refuses_it_without_asking() {
        let store = KnownHostsStore::pinned(&[("h", 443, "tls-sha256:aa")]);
        let seen = Arc::default();
        let prompt = answering(|| ConflictAction::Replace, Arc::clone(&seen));
        prompt.pending.cancel("s1").await;
        let err = store
            .verify_or_prompt(
                "h",
                443,
                "tls-sha256:bb".into(),
                Some(&prompt),
                FirstSight::Pin,
            )
            .await
            .unwrap_err();
        assert!(err.contains("aborted"), "{err}");
        assert!(seen.lock().unwrap().is_empty());

        store
            .verify_or_prompt(
                "h",
                443,
                "tls-sha256:bb".into(),
                Some(&prompt),
                FirstSight::Pin,
            )
            .await
            .expect("the early cancel is used up by the first prompt");
    }

    #[tokio::test]
    async fn a_first_sight_where_a_certificate_was_expected_is_asked_not_pinned() {
        let store = KnownHostsStore::new();
        let err = store
            .verify_or_prompt("h", 22, "SHA256:aa".into(), None, FirstSight::CaExpected)
            .await
            .unwrap_err();
        assert!(err.contains("certificate authority"), "{err}");
        assert!(store.entries_for("h", 22).await.is_empty());

        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let abort = answering(|| ConflictAction::Abort, Arc::clone(&seen));
        store
            .verify_or_prompt(
                "h",
                22,
                "SHA256:aa".into(),
                Some(&abort),
                FirstSight::CaExpected,
            )
            .await
            .unwrap_err();
        assert!(store.entries_for("h", 22).await.is_empty());

        let trust = answering(|| ConflictAction::AddNew, Arc::clone(&seen));
        let known_before = store
            .verify_or_prompt(
                "h",
                22,
                "SHA256:aa".into(),
                Some(&trust),
                FirstSight::CaExpected,
            )
            .await
            .unwrap();
        assert!(!known_before);
        assert_eq!(store.fingerprints_for("h", 22).await, ["SHA256:aa"]);
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 2);
        assert!(seen
            .iter()
            .all(|e| e.certificate_expected && e.stored_entries.is_empty()));
    }

    #[tokio::test]
    async fn an_asked_first_sight_shows_the_fingerprint_and_pins_only_once_trusted() {
        let store = KnownHostsStore::new();
        let err = store
            .verify_or_prompt("gw", 443, "tls-sha256:aa".into(), None, FirstSight::Ask)
            .await
            .unwrap_err();
        assert!(err.contains("does not trust"), "{err}");
        assert!(store.entries_for("gw", 443).await.is_empty());

        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let trust = answering(|| ConflictAction::AddNew, Arc::clone(&seen));
        store
            .verify_or_prompt(
                "gw",
                443,
                "tls-sha256:aa".into(),
                Some(&trust),
                FirstSight::Ask,
            )
            .await
            .unwrap();
        assert_eq!(store.fingerprints_for("gw", 443).await, ["tls-sha256:aa"]);
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        assert!(!seen[0].certificate_expected && seen[0].stored_entries.is_empty());
    }

    #[tokio::test]
    async fn an_answer_without_a_prompt_is_not_kept() {
        let pending = PendingConflicts::new();
        pending.resolve("s1", ConflictAction::Abort).await;
        assert!(pending.wait("s1").await.is_some());
    }

    #[tokio::test]
    async fn early_cancels_beyond_the_cap_drop_the_oldest() {
        let pending = PendingConflicts::new();
        for i in 0..=MAX_EARLY_ABORTS {
            pending.cancel(&i.to_string()).await;
        }
        assert!(pending.wait("0").await.is_some());
        assert!(pending.wait("1").await.is_none());
        assert!(pending.wait(&MAX_EARLY_ABORTS.to_string()).await.is_none());
    }
}
