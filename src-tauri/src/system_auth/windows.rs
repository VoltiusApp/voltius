use super::seal::{self, KeyProtection, PlatformSealer, SealOutcome, Sealer};
use super::VerifyOutcome;
use hkdf::Hkdf;
use sha2::Sha256;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;
use tauri::Manager;
use windows::core::{factory, Array, HSTRING};
use windows::Security::Credentials::UI::{
    UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability,
};
use windows::Security::Credentials::{
    KeyCredential, KeyCredentialAttestationStatus, KeyCredentialCreationOption,
    KeyCredentialManager, KeyCredentialRetrievalResult, KeyCredentialStatus,
};
use windows::Security::Cryptography::CryptographicBuffer;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::WinRT::IUserConsentVerifierInterop;
use windows_future::IAsyncOperation;
use windows_sys::Win32::UI::WindowsAndMessaging::{FindWindowW, SetForegroundWindow};
use zeroize::Zeroizing;

const KEY_NAME: &str = "Voltius vault key";
const CHALLENGE_LEN: usize = 32;
const WRAP_INFO: &[u8] = b"voltius-windows-hello-seal-v1";

pub(super) fn map_result(r: UserConsentVerificationResult) -> VerifyOutcome {
    match r {
        UserConsentVerificationResult::Verified => VerifyOutcome::Ok,
        UserConsentVerificationResult::Canceled => VerifyOutcome::Cancelled,
        UserConsentVerificationResult::DeviceNotPresent
        | UserConsentVerificationResult::NotConfiguredForUser
        | UserConsentVerificationResult::DisabledByPolicy => VerifyOutcome::Unavailable,
        _ => VerifyOutcome::Failed,
    }
}

pub fn available() -> bool {
    UserConsentVerifier::CheckAvailabilityAsync()
        .and_then(|op| op.join())
        .is_ok_and(|a| a == UserConsentVerifierAvailability::Available)
}

fn request(hwnd: isize, reason: &str) -> windows::core::Result<UserConsentVerificationResult> {
    let interop = factory::<UserConsentVerifier, IUserConsentVerifierInterop>()?;
    // The window-handle variant parents the Hello dialog to our window instead of behind it.
    let op: IAsyncOperation<UserConsentVerificationResult> = unsafe {
        interop.RequestVerificationForWindowAsync(HWND(hwnd as _), &HSTRING::from(reason))?
    };
    op.join()
}

pub async fn verify(app: &tauri::AppHandle, reason: &str) -> VerifyOutcome {
    let Some(hwnd) = app
        .get_webview_window("main")
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0 as isize)
    else {
        return VerifyOutcome::Unavailable;
    };
    let reason = reason.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        request(hwnd, &reason).map_or(VerifyOutcome::Failed, map_result)
    })
    .await
    .unwrap_or(VerifyOutcome::Failed)
}

fn map_status(s: KeyCredentialStatus) -> SealOutcome {
    match s {
        KeyCredentialStatus::UserCanceled | KeyCredentialStatus::UserPrefersPassword => {
            SealOutcome::Cancelled
        }
        KeyCredentialStatus::NotFound => SealOutcome::Invalidated,
        other => {
            log::warn!("Windows Hello key: status {}", other.0);
            SealOutcome::Failed
        }
    }
}

fn failed(e: windows::core::Error) -> SealOutcome {
    log::warn!("Windows Hello key: {e}");
    SealOutcome::Failed
}

// KeyCredentialManager has no window-handle variant, so its prompt can open behind Voltius.
fn raise_prompt(done: &AtomicBool) {
    let class: Vec<u16> = "Credential Dialog Xaml Host\0".encode_utf16().collect();
    for _ in 0..50 {
        if done.load(Ordering::Relaxed) {
            return;
        }
        let hwnd = unsafe { FindWindowW(class.as_ptr(), std::ptr::null()) };
        if !hwnd.is_null() {
            unsafe { SetForegroundWindow(hwnd) };
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn with_prompt<T>(job: impl FnOnce() -> T) -> T {
    let done = AtomicBool::new(false);
    std::thread::scope(|s| {
        s.spawn(|| raise_prompt(&done));
        let out = job();
        done.store(true, Ordering::Relaxed);
        out
    })
}

fn credential(
    op: windows::core::Result<IAsyncOperation<KeyCredentialRetrievalResult>>,
) -> Result<KeyCredential, SealOutcome> {
    let result = op.and_then(|op| op.join()).map_err(failed)?;
    match result.Status().map_err(failed)? {
        KeyCredentialStatus::Success => result.Credential().map_err(failed),
        other => Err(map_status(other)),
    }
}

/// Every account's blob is signed by this one key, so it is created once and never replaced.
fn hello_key(create: bool) -> Result<KeyCredential, SealOutcome> {
    let name = HSTRING::from(KEY_NAME);
    match credential(KeyCredentialManager::OpenAsync(&name)) {
        Err(SealOutcome::Invalidated) if create => with_prompt(|| {
            credential(KeyCredentialManager::RequestCreateAsync(
                &name,
                KeyCredentialCreationOption::FailIfExists,
            ))
        }),
        other => other,
    }
}

fn sign(key: &KeyCredential, challenge: &[u8]) -> Result<Zeroizing<Vec<u8>>, SealOutcome> {
    let data = CryptographicBuffer::CreateFromByteArray(challenge).map_err(failed)?;
    let result =
        with_prompt(|| key.RequestSignAsync(&data).and_then(|op| op.join())).map_err(failed)?;
    match result.Status().map_err(failed)? {
        KeyCredentialStatus::Success => {}
        other => return Err(map_status(other)),
    }
    let mut signature = Array::<u8>::new();
    CryptographicBuffer::CopyToByteArray(&result.Result().map_err(failed)?, &mut signature)
        .map_err(failed)?;
    Ok(Zeroizing::new(signature.to_vec()))
}

// Hello keys are RSA with PKCS#1 v1.5 padding, so one challenge always yields the same signature.
fn wrapping_key(signature: &[u8]) -> Zeroizing<[u8; 32]> {
    let mut key = Zeroizing::new([0u8; 32]);
    Hkdf::<Sha256>::new(None, signature)
        .expand(WRAP_INFO, &mut *key)
        .expect("32 bytes is a valid HKDF-SHA256 output length");
    key
}

fn wrap_secret(signature: &[u8], challenge: &[u8], plaintext: &[u8]) -> SealOutcome {
    match voltius_crypto::seal(&wrapping_key(signature), plaintext) {
        Ok(sealed) => SealOutcome::Ok(seal::frame(seal::WINDOWS, &[challenge, &sealed].concat())),
        Err(_) => SealOutcome::Failed,
    }
}

fn split(blob: &[u8]) -> Option<(&[u8], &[u8])> {
    seal::unframe(seal::WINDOWS, blob)?.split_at_checked(CHALLENGE_LEN)
}

fn unwrap_secret(signature: &[u8], sealed: &[u8]) -> SealOutcome {
    voltius_crypto::open(&wrapping_key(signature), sealed)
        .map_or(SealOutcome::Invalidated, SealOutcome::Ok)
}

fn map_attestation(s: KeyCredentialAttestationStatus) -> KeyProtection {
    match s {
        KeyCredentialAttestationStatus::Success => KeyProtection::Hardware,
        KeyCredentialAttestationStatus::NotSupported => KeyProtection::Software,
        _ => KeyProtection::Unknown,
    }
}

// Only a definite answer is kept: a temporary failure is asked again next time.
static PROTECTION: OnceLock<KeyProtection> = OnceLock::new();

async fn off_runtime(
    job: impl FnOnce() -> Result<SealOutcome, SealOutcome> + Send + 'static,
) -> SealOutcome {
    tauri::async_runtime::spawn_blocking(move || job().unwrap_or_else(|outcome| outcome))
        .await
        .unwrap_or(SealOutcome::Failed)
}

impl Sealer for PlatformSealer {
    fn available(&self) -> bool {
        KeyCredentialManager::IsSupportedAsync()
            .and_then(|op| op.join())
            .unwrap_or(false)
    }

    async fn seal(&self, _reason: &str, plaintext: &[u8]) -> SealOutcome {
        let plaintext = Zeroizing::new(plaintext.to_vec());
        off_runtime(move || {
            let key = hello_key(true)?;
            let challenge = voltius_crypto::random_bytes(CHALLENGE_LEN);
            Ok(wrap_secret(
                &sign(&key, &challenge)?,
                &challenge,
                &plaintext,
            ))
        })
        .await
    }

    async fn unseal(&self, _reason: &str, blob: &[u8]) -> SealOutcome {
        let Some((challenge, sealed)) = split(blob) else {
            return SealOutcome::Invalidated;
        };
        let (challenge, sealed) = (challenge.to_vec(), sealed.to_vec());
        off_runtime(move || {
            let signature = sign(&hello_key(false)?, &challenge)?;
            Ok(unwrap_secret(&signature, &sealed))
        })
        .await
    }

    fn key_protection(&self) -> Option<KeyProtection> {
        let key = hello_key(false).ok()?;
        if let Some(&known) = PROTECTION.get() {
            return Some(known);
        }
        let protection = key
            .GetAttestationAsync()
            .and_then(|op| op.join())
            .and_then(|r| r.Status())
            .map_or(KeyProtection::Unknown, map_attestation);
        if protection != KeyProtection::Unknown {
            let _ = PROTECTION.set(protection);
        }
        Some(protection)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Security::Credentials::UI::UserConsentVerificationResult as R;

    #[test]
    fn hello_results_map_to_outcomes() {
        assert_eq!(map_result(R::Verified), VerifyOutcome::Ok);
        assert_eq!(map_result(R::Canceled), VerifyOutcome::Cancelled);
        assert_eq!(map_result(R::DeviceNotPresent), VerifyOutcome::Unavailable);
        assert_eq!(
            map_result(R::NotConfiguredForUser),
            VerifyOutcome::Unavailable
        );
        assert_eq!(map_result(R::DisabledByPolicy), VerifyOutcome::Unavailable);
        assert_eq!(map_result(R::RetriesExhausted), VerifyOutcome::Failed);
    }

    #[test]
    fn key_statuses_map_to_seal_outcomes() {
        assert_eq!(
            map_status(KeyCredentialStatus::UserCanceled),
            SealOutcome::Cancelled
        );
        assert_eq!(
            map_status(KeyCredentialStatus::UserPrefersPassword),
            SealOutcome::Cancelled
        );
        assert_eq!(
            map_status(KeyCredentialStatus::NotFound),
            SealOutcome::Invalidated
        );
        assert_eq!(
            map_status(KeyCredentialStatus::SecurityDeviceLocked),
            SealOutcome::Failed
        );
    }

    #[test]
    fn attestation_statuses_map_to_protection() {
        use KeyCredentialAttestationStatus as A;
        assert_eq!(map_attestation(A::Success), KeyProtection::Hardware);
        assert_eq!(map_attestation(A::NotSupported), KeyProtection::Software);
        assert_eq!(map_attestation(A::TemporaryFailure), KeyProtection::Unknown);
        assert_eq!(map_attestation(A::UnknownError), KeyProtection::Unknown);
    }

    fn sealed_body(blob: &SealOutcome) -> &[u8] {
        match blob {
            SealOutcome::Ok(b) => b,
            other => panic!("expected a sealed blob, got {other:?}"),
        }
    }

    #[test]
    fn the_same_signature_opens_what_it_wrapped() {
        let challenge = [7u8; CHALLENGE_LEN];
        let blob = wrap_secret(b"signature", &challenge, b"hunter2");
        let (got_challenge, sealed) = split(sealed_body(&blob)).unwrap();
        assert_eq!(got_challenge, challenge);
        assert_eq!(
            unwrap_secret(b"signature", sealed),
            SealOutcome::Ok(b"hunter2".to_vec())
        );
    }

    #[test]
    fn a_replaced_hello_key_invalidates_the_blob() {
        let blob = wrap_secret(b"old key", &[1u8; CHALLENGE_LEN], b"hunter2");
        let (_, sealed) = split(sealed_body(&blob)).unwrap();
        assert_eq!(unwrap_secret(b"new key", sealed), SealOutcome::Invalidated);
    }

    #[test]
    fn foreign_or_short_blobs_do_not_split() {
        let android = seal::frame(seal::ANDROID, &[0u8; 64]);
        assert_eq!(split(&android), None);
        assert_eq!(split(&seal::frame(seal::WINDOWS, &[0u8; 8])), None);
    }
}
