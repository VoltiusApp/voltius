use crate::commands::keychain;
use crate::system_auth::seal::{KeyProtection, PlatformSealer, SealOutcome, SealStatus, Sealer};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub(crate) const PLAIN: &str = "master_password";
pub(crate) const SEALED: &str = "master_password_sealed";
pub(crate) const FORGET: &str = "master_password_forget";

pub trait Store {
    fn get(&self, key: &str) -> Result<Option<String>, String>;
    fn set(&self, key: &str, value: &str) -> Result<(), String>;
    fn delete(&self, key: &str) -> Result<(), String>;
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum State {
    None,
    Plain,
    Sealed,
}

#[derive(Serialize)]
pub struct Read {
    outcome: SealStatus,
    value: Option<String>,
}

#[derive(Serialize)]
pub struct Exported {
    kind: State,
    value: String,
}

fn read(outcome: SealStatus, value: Option<String>) -> Read {
    Read { outcome, value }
}

pub fn state(store: &impl Store) -> Result<State, String> {
    let sealed = store.get(SEALED)?.is_some();
    let plain = store.get(PLAIN)?.is_some();
    Ok(match (sealed, plain) {
        (true, true) => {
            store.delete(PLAIN)?;
            State::Sealed
        }
        (true, false) => State::Sealed,
        (false, true) => State::Plain,
        (false, false) => State::None,
    })
}

async fn seal_to_string(
    sealer: &impl Sealer,
    reason: &str,
    value: &str,
) -> Result<String, SealStatus> {
    match sealer.seal(reason, value.as_bytes()).await {
        SealOutcome::Ok(blob) => Ok(STANDARD.encode(blob)),
        other => Err(SealStatus::from(&other)),
    }
}

/// An unreadable marker is an error, so a plain copy is neither written nor dropped on a guess.
pub fn remembers(store: &impl Store) -> Result<bool, String> {
    Ok(store.get(FORGET)?.is_none())
}

pub fn set_remembers(store: &impl Store, on: bool) -> Result<(), String> {
    if on {
        store.delete(FORGET)
    } else {
        store.set(FORGET, "1")
    }
}

fn replace_with_plain(store: &impl Store, value: &str, keep: bool) -> Result<(), String> {
    if keep {
        store.set(PLAIN, value)?;
    } else {
        store.delete(PLAIN)?;
    }
    store.delete(SEALED)
}

/// Attestation is a blocking WinRT call that can take seconds, so it is only asked under the policy.
fn hardware_ok(sealer: &impl Sealer, require_tpm: bool) -> bool {
    !require_tpm || blocking(|| sealer.key_protection()) == Some(KeyProtection::Hardware)
}

/// Under the policy a key already known not to be TPM-backed is refused before sealing raises a prompt.
/// `Ok(true)`: no key yet, so the seal creates one and its protection is checked afterwards.
fn check_before_seal(sealer: &impl Sealer, require_tpm: bool) -> Result<bool, SealStatus> {
    if !require_tpm {
        return Ok(false);
    }
    match blocking(|| sealer.key_protection()) {
        Some(KeyProtection::Hardware) => Ok(false),
        Some(_) => Err(SealStatus::NotHardware),
        None => Ok(true),
    }
}

pub async fn get(
    store: &impl Store,
    sealer: &impl Sealer,
    reason: &str,
    require_tpm: bool,
) -> Read {
    match state(store) {
        Err(_) => read(SealStatus::Failed, None),
        Ok(State::None) => read(SealStatus::None, None),
        Ok(State::Plain) => match store.get(PLAIN) {
            Ok(v) => read(SealStatus::Ok, v),
            Err(_) => read(SealStatus::Failed, None),
        },
        Ok(State::Sealed) => {
            let raw = match store.get(SEALED) {
                Ok(Some(raw)) => raw,
                Ok(None) => return read(SealStatus::None, None),
                Err(_) => return read(SealStatus::Failed, None),
            };
            let Ok(blob) = STANDARD.decode(raw) else {
                let _ = store.delete(SEALED);
                return read(SealStatus::Invalidated, None);
            };
            if !hardware_ok(sealer, require_tpm) {
                return read(SealStatus::NotHardware, None);
            }
            match sealer.unseal(reason, &blob).await {
                SealOutcome::Ok(pt) => match String::from_utf8(Zeroizing::new(pt).to_vec()) {
                    Ok(v) => read(SealStatus::Ok, Some(v)),
                    Err(_) => read(SealStatus::Failed, None),
                },
                SealOutcome::Invalidated => {
                    let _ = store.delete(SEALED);
                    read(SealStatus::Invalidated, None)
                }
                other => read(SealStatus::from(&other), None),
            }
        }
    }
}

pub async fn set(
    store: &impl Store,
    sealer: &impl Sealer,
    reason: &str,
    value: &str,
    require_tpm: bool,
) -> SealStatus {
    match state(store) {
        Err(_) => return SealStatus::Failed,
        Ok(State::Sealed) => {}
        Ok(_) => {
            return match remembers(store).and_then(|keep| replace_with_plain(store, value, keep)) {
                Ok(()) => SealStatus::Ok,
                Err(_) => SealStatus::Failed,
            }
        }
    }
    let status = match check_before_seal(sealer, require_tpm) {
        Err(status) => status,
        Ok(check_after) => match seal_to_string(sealer, reason, value).await {
            Ok(_) if !hardware_ok(sealer, check_after) => SealStatus::NotHardware,
            Ok(blob) if store.set(SEALED, &blob).is_ok() => return SealStatus::Ok,
            Ok(_) => SealStatus::Failed,
            Err(status) => status,
        },
    };
    // The sealed copy holds the old password, and a plain copy would quietly undo the binding.
    match clear(store) {
        Ok(()) => status,
        Err(_) => SealStatus::Failed,
    }
}

pub async fn bind(
    store: &impl Store,
    sealer: &impl Sealer,
    reason: &str,
    value: &str,
    require_tpm: bool,
) -> SealStatus {
    if !sealer.available() {
        return SealStatus::Unavailable;
    }
    let check_after = match check_before_seal(sealer, require_tpm) {
        Ok(check_after) => check_after,
        Err(status) => return status,
    };
    match seal_to_string(sealer, reason, value).await {
        Ok(_) if !hardware_ok(sealer, check_after) => SealStatus::NotHardware,
        Ok(blob) => {
            if store.set(SEALED, &blob).is_err() {
                return SealStatus::Failed;
            }
            if store.delete(PLAIN).is_err() {
                let _ = store.delete(SEALED);
                return SealStatus::Failed;
            }
            SealStatus::Ok
        }
        Err(status) => status,
    }
}

pub async fn unbind(store: &impl Store, sealer: &impl Sealer, reason: &str) -> SealStatus {
    let r = get(store, sealer, reason, false).await;
    match (r.outcome, r.value) {
        (SealStatus::Ok, Some(v)) => match import(store, State::Plain, &v) {
            Ok(()) => SealStatus::Ok,
            Err(_) => SealStatus::Failed,
        },
        (outcome, _) => outcome,
    }
}

pub fn clear(store: &impl Store) -> Result<(), String> {
    let plain = store.delete(PLAIN);
    let sealed = store.delete(SEALED);
    plain.and(sealed)
}

pub fn export(store: &impl Store) -> Result<Option<Exported>, String> {
    let kind = state(store)?;
    let key = match kind {
        State::None => return Ok(None),
        State::Plain => PLAIN,
        State::Sealed => SEALED,
    };
    Ok(store.get(key)?.map(|value| Exported { kind, value }))
}

pub fn import(store: &impl Store, kind: State, value: &str) -> Result<(), String> {
    match kind {
        State::Plain => replace_with_plain(store, value, remembers(store)?),
        State::Sealed => {
            store.set(SEALED, value)?;
            store.delete(PLAIN)
        }
        State::None => clear(store),
    }
}

/// A no-password account's key is the only copy of its vault key, so it is kept whatever `remembers` says.
pub fn store_device_key(store: &impl Store, value: &str) -> Result<(), String> {
    replace_with_plain(store, value, true)
}

struct Keychain;

// A keychain call can block on an OS prompt (macOS after an update); keep it off the async workers.
fn blocking<T>(job: impl FnOnce() -> T) -> T {
    tokio::task::block_in_place(job)
}

impl Store for Keychain {
    fn get(&self, key: &str) -> Result<Option<String>, String> {
        blocking(|| keychain::read(key).map_err(|e| e.to_string()))
    }
    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        blocking(|| keychain::write(key, value).map_err(|e| e.to_string()))
    }
    fn delete(&self, key: &str) -> Result<(), String> {
        blocking(|| keychain::remove(key).map_err(|e| e.to_string()))
    }
}

fn strict(require_tpm: Option<bool>) -> bool {
    require_tpm.unwrap_or(false) && cfg!(target_os = "windows")
}

#[tauri::command]
pub async fn vault_secret_state() -> Result<State, String> {
    state(&Keychain)
}

#[tauri::command]
pub async fn vault_secret_seal_available() -> bool {
    blocking(|| PlatformSealer.available())
}

#[tauri::command]
pub async fn vault_secret_key_protection() -> Option<KeyProtection> {
    blocking(|| PlatformSealer.key_protection())
}

#[tauri::command]
pub async fn vault_secret_get(reason: String, require_tpm: Option<bool>) -> Read {
    get(&Keychain, &PlatformSealer, &reason, strict(require_tpm)).await
}

#[tauri::command]
pub async fn vault_secret_set(
    value: String,
    reason: String,
    require_tpm: Option<bool>,
) -> SealStatus {
    set(
        &Keychain,
        &PlatformSealer,
        &reason,
        &value,
        strict(require_tpm),
    )
    .await
}

#[tauri::command]
pub async fn vault_secret_bind(
    value: String,
    reason: String,
    require_tpm: Option<bool>,
) -> SealStatus {
    bind(
        &Keychain,
        &PlatformSealer,
        &reason,
        &value,
        strict(require_tpm),
    )
    .await
}

#[tauri::command]
pub async fn vault_secret_unbind(reason: String) -> SealStatus {
    unbind(&Keychain, &PlatformSealer, &reason).await
}

#[tauri::command]
pub async fn vault_secret_clear() -> Result<(), String> {
    clear(&Keychain)
}

#[tauri::command]
pub async fn vault_secret_export() -> Result<Option<Exported>, String> {
    export(&Keychain)
}

#[tauri::command]
pub async fn vault_secret_import(kind: State, value: String) -> Result<(), String> {
    import(&Keychain, kind, &value)
}

#[tauri::command]
pub async fn vault_secret_store_device_key(value: String) -> Result<(), String> {
    store_device_key(&Keychain, &value)
}

#[tauri::command]
pub async fn vault_secret_remembers() -> Result<bool, String> {
    remembers(&Keychain)
}

#[tauri::command]
pub async fn vault_secret_set_remembers(on: bool) -> Result<(), String> {
    set_remembers(&Keychain, on)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::{HashMap, HashSet};

    #[derive(Default)]
    struct MemStore {
        map: RefCell<HashMap<String, String>>,
        failing_get: RefCell<Option<&'static str>>,
        failing_delete: RefCell<HashSet<&'static str>>,
    }

    impl MemStore {
        fn fail_get(&self, k: &'static str) {
            *self.failing_get.borrow_mut() = Some(k);
        }
        fn fail_delete(&self, k: &'static str) {
            self.failing_delete.borrow_mut().insert(k);
        }
        fn raw(&self, k: &str) -> Option<String> {
            self.map.borrow().get(k).cloned()
        }
    }

    impl Store for MemStore {
        fn get(&self, k: &str) -> Result<Option<String>, String> {
            if *self.failing_get.borrow() == Some(k) {
                return Err("keychain busy".into());
            }
            Ok(self.map.borrow().get(k).cloned())
        }
        fn set(&self, k: &str, v: &str) -> Result<(), String> {
            self.map.borrow_mut().insert(k.into(), v.into());
            Ok(())
        }
        fn delete(&self, k: &str) -> Result<(), String> {
            if self.failing_delete.borrow().contains(k) {
                return Err("keychain busy".into());
            }
            self.map.borrow_mut().remove(k);
            Ok(())
        }
    }

    #[derive(Clone, Copy)]
    enum Behaviour {
        Works,
        Cancels,
        Invalidated,
    }

    struct FakeSealer(Behaviour);

    impl Sealer for FakeSealer {
        fn available(&self) -> bool {
            true
        }
        async fn seal(&self, _r: &str, pt: &[u8]) -> SealOutcome {
            match self.0 {
                Behaviour::Works => SealOutcome::Ok([b"S:".as_slice(), pt].concat()),
                Behaviour::Cancels => SealOutcome::Cancelled,
                Behaviour::Invalidated => SealOutcome::Invalidated,
            }
        }
        async fn unseal(&self, _r: &str, blob: &[u8]) -> SealOutcome {
            match self.0 {
                Behaviour::Works => SealOutcome::Ok(blob[2..].to_vec()),
                Behaviour::Cancels => SealOutcome::Cancelled,
                Behaviour::Invalidated => SealOutcome::Invalidated,
            }
        }
    }

    fn run<F: std::future::Future>(f: F) -> F::Output {
        tauri::async_runtime::block_on(f)
    }

    const W: FakeSealer = FakeSealer(Behaviour::Works);
    const C: FakeSealer = FakeSealer(Behaviour::Cancels);
    const I: FakeSealer = FakeSealer(Behaviour::Invalidated);

    #[test]
    fn plain_reads_without_prompting() {
        let s = MemStore::default();
        s.set(PLAIN, "pw").unwrap();
        let r = run(get(&s, &C, "r", false));
        assert_eq!(
            (r.outcome, r.value.as_deref()),
            (SealStatus::Ok, Some("pw"))
        );
    }

    #[test]
    fn nothing_stored_reads_as_none() {
        let r = run(get(&MemStore::default(), &W, "r", false));
        assert_eq!((r.outcome, r.value), (SealStatus::None, None));
    }

    #[test]
    fn bind_replaces_the_plain_entry() {
        let s = MemStore::default();
        s.set(PLAIN, "pw").unwrap();
        assert_eq!(run(bind(&s, &W, "r", "pw", false)), SealStatus::Ok);
        assert_eq!(state(&s), Ok(State::Sealed));
        assert_eq!(s.get(PLAIN).unwrap(), None);
        assert_eq!(run(get(&s, &W, "r", false)).value.as_deref(), Some("pw"));
    }

    #[test]
    fn a_cancelled_bind_keeps_the_plain_entry() {
        let s = MemStore::default();
        s.set(PLAIN, "pw").unwrap();
        assert_eq!(run(bind(&s, &C, "r", "pw", false)), SealStatus::Cancelled);
        assert_eq!(state(&s), Ok(State::Plain));
    }

    #[test]
    fn an_invalidated_unseal_drops_the_sealed_entry() {
        let s = MemStore::default();
        run(bind(&s, &W, "r", "pw", false));
        assert_eq!(
            run(get(&s, &I, "r", false)).outcome,
            SealStatus::Invalidated
        );
        assert_eq!(state(&s), Ok(State::None));
    }

    #[test]
    fn an_unreadable_blob_reads_as_invalidated() {
        let s = MemStore::default();
        s.set(SEALED, "not base64!").unwrap();
        assert_eq!(
            run(get(&s, &W, "r", false)).outcome,
            SealStatus::Invalidated
        );
        assert_eq!(state(&s), Ok(State::None));
    }

    #[test]
    fn a_cancelled_unseal_keeps_the_sealed_entry() {
        let s = MemStore::default();
        run(bind(&s, &W, "r", "pw", false));
        assert_eq!(run(get(&s, &C, "r", false)).outcome, SealStatus::Cancelled);
        assert_eq!(state(&s), Ok(State::Sealed));
    }

    #[test]
    fn set_seals_when_bound_and_writes_plain_otherwise() {
        let s = MemStore::default();
        assert_eq!(run(set(&s, &W, "r", "a", false)), SealStatus::Ok);
        assert_eq!(s.get(PLAIN).unwrap().as_deref(), Some("a"));
        run(bind(&s, &W, "r", "a", false));
        assert_eq!(run(set(&s, &W, "r", "b", false)), SealStatus::Ok);
        assert_eq!(run(get(&s, &W, "r", false)).value.as_deref(), Some("b"));
        assert_eq!(s.get(PLAIN).unwrap(), None);
    }

    #[test]
    fn a_failed_reseal_keeps_neither_password() {
        let s = MemStore::default();
        run(bind(&s, &W, "r", "a", false));
        assert_eq!(run(set(&s, &C, "r", "b", false)), SealStatus::Cancelled);
        assert_eq!(state(&s), Ok(State::None));
        assert_eq!(s.raw(PLAIN), None);
    }

    #[test]
    fn a_bind_that_cannot_drop_the_plain_entry_fails_and_stays_unbound() {
        let s = MemStore::default();
        s.set(PLAIN, "pw").unwrap();
        s.fail_delete(PLAIN);
        assert_eq!(run(bind(&s, &W, "r", "pw", false)), SealStatus::Failed);
        assert_eq!(s.raw(SEALED), None);
    }

    #[test]
    fn a_bind_that_cannot_undo_itself_fails_closed_until_the_plain_entry_goes() {
        let s = MemStore::default();
        s.set(PLAIN, "pw").unwrap();
        s.fail_delete(PLAIN);
        s.fail_delete(SEALED);
        assert_eq!(run(bind(&s, &W, "r", "pw", false)), SealStatus::Failed);
        assert!(state(&s).is_err());
        assert_eq!(run(get(&s, &W, "r", false)).outcome, SealStatus::Failed);
        s.failing_delete.borrow_mut().clear();
        assert_eq!(state(&s), Ok(State::Sealed));
        assert_eq!(s.raw(PLAIN), None);
    }

    #[test]
    fn state_reports_a_leftover_plain_entry_it_cannot_drop() {
        let s = MemStore::default();
        run(bind(&s, &W, "r", "pw", false));
        s.set(PLAIN, "pw").unwrap();
        s.fail_delete(PLAIN);
        assert!(state(&s).is_err());
    }

    #[test]
    fn a_keychain_read_error_keeps_the_sealed_entry() {
        let s = MemStore::default();
        run(bind(&s, &W, "r", "pw", false));
        s.fail_get(SEALED);
        assert_eq!(run(get(&s, &W, "r", false)).outcome, SealStatus::Failed);
        assert!(s.raw(SEALED).is_some());
    }

    #[test]
    fn state_reports_a_keychain_read_error() {
        let s = MemStore::default();
        run(bind(&s, &W, "r", "pw", false));
        s.fail_get(SEALED);
        assert!(state(&s).is_err());
    }

    #[test]
    fn set_writes_nothing_when_the_state_cannot_be_read() {
        let s = MemStore::default();
        run(bind(&s, &W, "r", "old", false));
        s.fail_get(SEALED);
        assert_eq!(run(set(&s, &W, "r", "new", false)), SealStatus::Failed);
        assert_eq!(s.raw(PLAIN), None);
    }

    #[test]
    fn clear_still_removes_the_sealed_entry_when_the_plain_delete_fails() {
        let s = MemStore::default();
        s.set(PLAIN, "a").unwrap();
        s.set(SEALED, "b").unwrap();
        s.fail_delete(PLAIN);
        assert!(clear(&s).is_err());
        assert_eq!(s.raw(SEALED), None);
    }

    #[test]
    fn unbind_restores_the_plain_entry() {
        let s = MemStore::default();
        run(bind(&s, &W, "r", "pw", false));
        assert_eq!(run(unbind(&s, &W, "r")), SealStatus::Ok);
        assert_eq!(s.get(PLAIN).unwrap().as_deref(), Some("pw"));
        assert_eq!(s.get(SEALED).unwrap(), None);
    }

    fn forgetting() -> MemStore {
        let s = MemStore::default();
        set_remembers(&s, false).unwrap();
        s
    }

    #[test]
    fn remembering_is_on_until_turned_off() {
        let s = MemStore::default();
        assert_eq!(remembers(&s), Ok(true));
        set_remembers(&s, false).unwrap();
        assert_eq!(remembers(&s), Ok(false));
        set_remembers(&s, true).unwrap();
        assert_eq!(remembers(&s), Ok(true));
    }

    #[test]
    fn an_unreadable_marker_leaves_the_stored_copy_as_it_is() {
        let s = MemStore::default();
        s.set(PLAIN, "old").unwrap();
        s.fail_get(FORGET);
        assert_eq!(run(set(&s, &W, "r", "new", false)), SealStatus::Failed);
        assert!(import(&s, State::Plain, "new").is_err());
        assert_eq!(s.raw(PLAIN).as_deref(), Some("old"));
    }

    #[test]
    fn forgetting_set_drops_the_plain_copy() {
        let s = forgetting();
        s.set(PLAIN, "old").unwrap();
        assert_eq!(run(set(&s, &W, "r", "new", false)), SealStatus::Ok);
        assert_eq!(state(&s), Ok(State::None));
    }

    #[test]
    fn forgetting_import_of_a_plain_secret_clears_both_forms() {
        let s = forgetting();
        s.set(SEALED, "S:old").unwrap();
        import(&s, State::Plain, "pw").unwrap();
        assert_eq!(state(&s), Ok(State::None));
    }

    #[test]
    fn forgetting_still_imports_a_sealed_secret() {
        let s = forgetting();
        import(&s, State::Sealed, "S:pw").unwrap();
        assert_eq!(state(&s), Ok(State::Sealed));
    }

    #[test]
    fn forgetting_unbind_leaves_no_plain_copy() {
        let s = forgetting();
        run(bind(&s, &W, "r", "pw", false));
        assert_eq!(run(unbind(&s, &W, "r")), SealStatus::Ok);
        assert_eq!(state(&s), Ok(State::None));
    }

    #[test]
    fn a_device_key_is_stored_while_forgetting() {
        let s = forgetting();
        store_device_key(&s, "key").unwrap();
        assert_eq!(s.raw(PLAIN).as_deref(), Some("key"));
    }

    #[test]
    fn clearing_keeps_the_choice() {
        let s = forgetting();
        clear(&s).unwrap();
        assert_eq!(remembers(&s), Ok(false));
    }

    #[test]
    fn state_heals_a_leftover_plain_entry() {
        let s = MemStore::default();
        run(bind(&s, &W, "r", "pw", false));
        s.set(PLAIN, "pw").unwrap();
        assert_eq!(state(&s), Ok(State::Sealed));
        assert_eq!(s.get(PLAIN).unwrap(), None);
    }

    #[test]
    fn export_and_import_copy_the_stored_form() {
        let s = MemStore::default();
        run(bind(&s, &W, "r", "pw", false));
        let e = export(&s).unwrap().unwrap();
        assert_eq!(e.kind, State::Sealed);
        let t = MemStore::default();
        t.set(PLAIN, "old").unwrap();
        import(&t, e.kind, &e.value).unwrap();
        assert_eq!(state(&t), Ok(State::Sealed));
        assert_eq!(run(get(&t, &W, "r", false)).value.as_deref(), Some("pw"));
    }

    #[test]
    fn clear_removes_both() {
        let s = MemStore::default();
        s.set(PLAIN, "a").unwrap();
        s.set(SEALED, "b").unwrap();
        clear(&s).unwrap();
        assert_eq!(state(&s), Ok(State::None));
    }

    #[test]
    fn the_raw_keychain_commands_refuse_reserved_names() {
        assert!(crate::commands::keychain::guard(PLAIN).is_err());
        assert!(crate::commands::keychain::guard(SEALED).is_err());
        assert!(crate::commands::keychain::guard("jwt").is_ok());
    }

    struct Attests(Option<KeyProtection>, std::cell::Cell<u32>);

    impl Attests {
        fn new(p: Option<KeyProtection>) -> Self {
            Attests(p, std::cell::Cell::new(0))
        }
        fn seals(&self) -> u32 {
            self.1.get()
        }
    }

    impl Sealer for Attests {
        fn available(&self) -> bool {
            true
        }
        async fn seal(&self, r: &str, pt: &[u8]) -> SealOutcome {
            self.1.set(self.1.get() + 1);
            W.seal(r, pt).await
        }
        async fn unseal(&self, r: &str, blob: &[u8]) -> SealOutcome {
            W.unseal(r, blob).await
        }
        fn key_protection(&self) -> Option<KeyProtection> {
            self.0
        }
    }

    fn soft() -> Attests {
        Attests::new(Some(KeyProtection::Software))
    }
    fn tpm() -> Attests {
        Attests::new(Some(KeyProtection::Hardware))
    }

    #[test]
    fn strict_bind_on_a_software_key_stores_nothing_and_keeps_plain() {
        let s = MemStore::default();
        s.set(PLAIN, "pw").unwrap();
        assert_eq!(
            run(bind(&s, &soft(), "r", "pw", true)),
            SealStatus::NotHardware
        );
        assert_eq!(state(&s), Ok(State::Plain));
        assert_eq!(s.raw(SEALED), None);
    }

    #[test]
    fn strict_bind_on_an_unknown_key_is_refused() {
        let s = MemStore::default();
        let u = Attests::new(Some(KeyProtection::Unknown));
        assert_eq!(run(bind(&s, &u, "r", "pw", true)), SealStatus::NotHardware);
        assert_eq!(s.raw(SEALED), None);
    }

    #[test]
    fn strict_bind_on_a_tpm_key_binds() {
        let s = MemStore::default();
        assert_eq!(run(bind(&s, &tpm(), "r", "pw", true)), SealStatus::Ok);
        assert_eq!(state(&s), Ok(State::Sealed));
    }

    #[test]
    fn strict_get_refuses_a_software_sealed_blob_and_keeps_it() {
        let s = MemStore::default();
        run(bind(&s, &soft(), "r", "pw", false));
        let r = run(get(&s, &soft(), "r", true));
        assert_eq!((r.outcome, r.value), (SealStatus::NotHardware, None));
        assert_eq!(state(&s), Ok(State::Sealed));
    }

    #[test]
    fn strict_get_with_no_key_is_refused() {
        let s = MemStore::default();
        run(bind(&s, &W, "r", "pw", false));
        let r = run(get(&s, &Attests::new(None), "r", true));
        assert_eq!((r.outcome, r.value), (SealStatus::NotHardware, None));
        assert_eq!(state(&s), Ok(State::Sealed));
    }

    #[test]
    fn strict_get_leaves_a_plain_secret_alone() {
        let s = MemStore::default();
        s.set(PLAIN, "pw").unwrap();
        let r = run(get(&s, &Attests::new(None), "r", true));
        assert_eq!(
            (r.outcome, r.value.as_deref()),
            (SealStatus::Ok, Some("pw"))
        );
    }

    #[test]
    fn strict_set_on_a_software_key_clears_the_stale_blob() {
        let s = MemStore::default();
        run(bind(&s, &soft(), "r", "old", false));
        assert_eq!(
            run(set(&s, &soft(), "r", "new", true)),
            SealStatus::NotHardware
        );
        assert_eq!(state(&s), Ok(State::None));
    }

    #[test]
    fn strict_set_on_a_known_software_key_never_prompts() {
        let s = MemStore::default();
        let k = soft();
        run(bind(&s, &W, "r", "old", false));
        assert_eq!(run(set(&s, &k, "r", "new", true)), SealStatus::NotHardware);
        assert_eq!(k.seals(), 0);
        assert_eq!(state(&s), Ok(State::None));
    }

    #[test]
    fn strict_bind_on_a_known_software_key_never_prompts() {
        let s = MemStore::default();
        s.set(PLAIN, "pw").unwrap();
        let k = Attests::new(Some(KeyProtection::Unknown));
        assert_eq!(run(bind(&s, &k, "r", "pw", true)), SealStatus::NotHardware);
        assert_eq!(k.seals(), 0);
        assert_eq!(state(&s), Ok(State::Plain));
    }

    #[test]
    fn strict_set_on_a_tpm_key_reseals() {
        let s = MemStore::default();
        let k = tpm();
        run(bind(&s, &k, "r", "old", true));
        assert_eq!(run(set(&s, &k, "r", "new", true)), SealStatus::Ok);
        assert_eq!(run(get(&s, &k, "r", true)).value.as_deref(), Some("new"));
    }

    #[test]
    fn strict_bind_on_a_tpm_key_round_trips() {
        let s = MemStore::default();
        let k = tpm();
        assert_eq!(run(bind(&s, &k, "r", "pw", true)), SealStatus::Ok);
        let r = run(get(&s, &k, "r", true));
        assert_eq!(
            (r.outcome, r.value.as_deref()),
            (SealStatus::Ok, Some("pw"))
        );
    }

    #[test]
    fn strict_bind_that_creates_a_software_key_is_still_refused() {
        let s = MemStore::default();
        let k = Attests::new(None);
        assert_eq!(run(bind(&s, &k, "r", "pw", true)), SealStatus::NotHardware);
        assert_eq!(k.seals(), 1);
        assert_eq!(s.raw(SEALED), None);
    }

    #[test]
    fn flag_off_ignores_attestation() {
        let s = MemStore::default();
        assert_eq!(run(bind(&s, &soft(), "r", "pw", false)), SealStatus::Ok);
        assert_eq!(run(get(&s, &soft(), "r", false)).outcome, SealStatus::Ok);
    }

    #[test]
    fn not_hardware_serializes_kebab() {
        assert_eq!(
            serde_json::to_string(&SealStatus::NotHardware).unwrap(),
            "\"not-hardware\""
        );
    }
}
