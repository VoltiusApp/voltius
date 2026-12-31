//! Hands the account's password from a signed-in device to a new one through a server neither trusts.
//! The new device commits to its key before it sees the other's, so nobody in between can steer the digits.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64URL, Engine};
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey, StaticSecret};

const COMMIT_CONTEXT: &[u8] = b"voltius-device-approval-commit-v1";
const TRANSCRIPT_CONTEXT: &[u8] = b"voltius-device-approval-transcript-v1";
const DIGITS_INFO: &[u8] = b"voltius-device-approval-digits-v1";
const CONFIRMATION_INFO: &[u8] = b"voltius-device-approval-confirmation-v1";
const SEAL_INFO: &[u8] = b"voltius-device-approval-seal-v1";

/// One device's half: `message` (public key, then nonce) travels, `private` stays in memory here.
#[derive(Serialize)]
pub struct Share {
    pub private: String,
    pub message: String,
    pub commitment: String,
}

/// Everything both devices saw. The digits and the key depend on all of it.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Exchange {
    pub account_id: String,
    pub request_id: String,
    pub commitment: String,
    pub answer: String,
    pub opening: String,
}

/// `digits` go from the new device's screen to the other one, `confirmation` comes back.
/// Without the second, a server could answer in place of the signed-in device and choose the password.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Numbers {
    pub digits: String,
    pub confirmation: String,
}

fn hash(context: &[u8], parts: &[&str]) -> [u8; 32] {
    let mut hash = Sha256::new().chain_update(context);
    for part in parts {
        hash = hash
            .chain_update((part.len() as u64).to_be_bytes())
            .chain_update(part);
    }
    hash.finalize().into()
}

fn commitment(account_id: &str, message: &str) -> String {
    B64URL.encode(hash(COMMIT_CONTEXT, &[account_id, message]))
}

fn bytes<const N: usize>(value: &str) -> Result<[u8; N], String> {
    B64URL
        .decode(value)
        .ok()
        .and_then(|raw| raw.try_into().ok())
        .ok_or_else(|| "malformed approval message".to_string())
}

fn public_key(message: &str) -> Result<PublicKey, String> {
    let raw: [u8; 64] = bytes(message)?;
    Ok(PublicKey::from(*raw.first_chunk::<32>().expect("64 bytes")))
}

impl Exchange {
    /// Fails unless the opening is what the new device committed to before it saw the answer.
    fn transcript(&self) -> Result<[u8; 32], String> {
        if commitment(&self.account_id, &self.opening) != self.commitment {
            return Err("the approval was tampered with".to_string());
        }
        Ok(hash(
            TRANSCRIPT_CONTEXT,
            &[
                &self.account_id,
                &self.request_id,
                &self.commitment,
                &self.answer,
                &self.opening,
            ],
        ))
    }

    fn numbers(&self) -> Result<Numbers, String> {
        let transcript = self.transcript()?;
        let number = |info: &[u8], len: usize| {
            let mut out = [0u8; 8];
            Hkdf::<Sha256>::new(None, &transcript)
                .expand(info, &mut out)
                .map_err(|e| e.to_string())?;
            let value = u64::from_be_bytes(out) % 10u64.pow(len as u32);
            Ok::<_, String>(format!("{value:0len$}"))
        };
        Ok(Numbers {
            digits: number(DIGITS_INFO, 6)?,
            confirmation: number(CONFIRMATION_INFO, 3)?,
        })
    }

    fn key(&self, private: &str, theirs: &str) -> Result<[u8; 32], String> {
        let shared = StaticSecret::from(bytes::<32>(private)?).diffie_hellman(&public_key(theirs)?);
        if !shared.was_contributory() {
            return Err("the approval was tampered with".to_string());
        }
        let mut key = [0u8; 32];
        Hkdf::<Sha256>::new(Some(&self.transcript()?), shared.as_bytes())
            .expand(SEAL_INFO, &mut key)
            .map_err(|e| e.to_string())?;
        Ok(key)
    }
}

#[tauri::command]
pub fn device_approval_share(account_id: String) -> Share {
    let private: [u8; 32] = voltius_crypto::random_bytes(32)
        .try_into()
        .expect("32 random bytes");
    let mut message = PublicKey::from(&StaticSecret::from(private))
        .as_bytes()
        .to_vec();
    message.extend(voltius_crypto::random_bytes(32));
    let message = B64URL.encode(message);
    Share {
        private: B64URL.encode(private),
        commitment: commitment(&account_id, &message),
        message,
    }
}

#[tauri::command]
pub fn device_approval_numbers(exchange: Exchange) -> Result<Numbers, String> {
    exchange.numbers()
}

/// On the signed-in device, once the digits typed there match.
#[tauri::command]
pub fn device_approval_seal(
    exchange: Exchange,
    private: String,
    secret: String,
) -> Result<String, String> {
    let key = exchange.key(&private, &exchange.opening)?;
    Ok(B64URL.encode(voltius_crypto::seal(&key, secret.as_bytes())?))
}

/// On the new device.
#[tauri::command]
pub fn device_approval_open(
    exchange: Exchange,
    private: String,
    sealed: String,
) -> Result<String, String> {
    let key = exchange.key(&private, &exchange.answer)?;
    let sealed = B64URL.decode(sealed).map_err(|e| e.to_string())?;
    let secret = voltius_crypto::open(&key, &sealed)
        .map_err(|_| "the approval was tampered with".to_string())?;
    String::from_utf8(secret).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exchange(new: &Share, old: &Share) -> Exchange {
        Exchange {
            account_id: "account".into(),
            request_id: "request".into(),
            commitment: new.commitment.clone(),
            answer: old.message.clone(),
            opening: new.message.clone(),
        }
    }

    fn shares() -> (Share, Share) {
        (
            device_approval_share("account".into()),
            device_approval_share("account".into()),
        )
    }

    #[test]
    fn both_devices_agree_and_the_secret_arrives() {
        let (new, old) = shares();
        let seen = exchange(&new, &old);
        let Numbers { digits, .. } = device_approval_numbers(seen.clone()).unwrap();
        assert!(digits.len() == 6 && digits.bytes().all(|b| b.is_ascii_digit()));
        let sealed =
            device_approval_seal(seen.clone(), old.private, "RECOVERY-KEY".into()).unwrap();
        assert!(!sealed.contains("RECOVERY"));
        assert_eq!(
            device_approval_open(seen, new.private, sealed).unwrap(),
            "RECOVERY-KEY"
        );
    }

    #[test]
    fn a_server_that_swaps_a_message_is_caught() {
        let (new, old) = shares();
        let (evil, _) = shares();
        let honest = exchange(&new, &old);

        let swapped_opening = Exchange {
            opening: evil.message.clone(),
            ..honest.clone()
        };
        assert!(device_approval_numbers(swapped_opening).is_err());

        // Each side sees the server's own key instead of the other's: the digits no longer match.
        let new_sees = Exchange {
            answer: evil.message.clone(),
            ..honest.clone()
        };
        assert_ne!(
            device_approval_numbers(new_sees.clone()).unwrap(),
            device_approval_numbers(honest.clone()).unwrap()
        );
        let sealed = device_approval_seal(honest, old.private, "RECOVERY-KEY".into()).unwrap();
        assert!(device_approval_open(new_sees, new.private, sealed).is_err());
    }

    #[test]
    fn the_digits_belong_to_one_account_and_one_request() {
        let (new, old) = shares();
        let seen = exchange(&new, &old);
        let digits = seen.numbers().unwrap();
        let other_request = Exchange {
            request_id: "another".into(),
            ..seen.clone()
        };
        assert_ne!(other_request.numbers().unwrap(), digits);
        let other_account = Exchange {
            account_id: "another".into(),
            ..seen
        };
        assert!(other_account.numbers().is_err());
    }

    #[test]
    fn keys_that_give_a_known_secret_are_refused() {
        let (new, _) = shares();
        let zero = B64URL.encode([0u8; 64]);
        let seen = Exchange {
            answer: zero,
            ..exchange(&new, &new)
        };
        assert!(device_approval_open(seen, new.private, String::new()).is_err());
        assert!(bytes::<64>("short").is_err());
    }

    #[test]
    fn devices_on_different_versions_compute_the_same() {
        let message = |byte: u8| {
            let mut raw = PublicKey::from(&StaticSecret::from([byte; 32]))
                .as_bytes()
                .to_vec();
            raw.extend([byte; 32]);
            B64URL.encode(raw)
        };
        let seen = Exchange {
            account_id: "account".into(),
            request_id: "request".into(),
            commitment: commitment("account", &message(1)),
            answer: message(2),
            opening: message(1),
        };
        let private = |byte: u8| B64URL.encode([byte; 32]);
        assert_eq!(
            seen.key(&private(1), &seen.answer).unwrap(),
            seen.key(&private(2), &seen.opening).unwrap()
        );
        let numbers = seen.numbers().unwrap();
        assert_eq!(
            (numbers.digits.as_str(), numbers.confirmation.as_str()),
            ("529174", "246")
        );
    }
}
