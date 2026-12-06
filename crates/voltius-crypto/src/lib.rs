use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::{
    aead::{Aead, Generate, KeyInit},
    Key, XChaCha20Poly1305, XNonce,
};
use getrandom::{rand_core::UnwrapErr, SysRng};
use hkdf::Hkdf;
use sha2::Sha256;

/// Bumping this requires a vault migration — existing blobs will fail to decrypt.
const CIPHERTEXT_VERSION: u8 = 1;

fn derive_master_key(password: &str, account_id: &str) -> Result<[u8; 32], String> {
    derive_master_key_raw_salt(password, account_id.as_bytes())
}

fn derive_master_key_raw_salt(password: &str, salt: &[u8]) -> Result<[u8; 32], String> {
    let params = Params::new(128 * 1024, 3, 4, Some(32)).map_err(|e| e.to_string())?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut master_key = [0u8; 32];
    argon2
        .hash_password_into(password.as_bytes(), salt, &mut master_key)
        .map_err(|e| format!("Argon2id failed: {e}"))?;
    Ok(master_key)
}

/// Derive only the encryption key using a raw (binary) salt.
/// Used by the gist-sync plugin which stores a 16-byte random salt as hex.
pub fn derive_enc_key_raw_salt(password: &str, salt: &[u8]) -> Result<[u8; 32], String> {
    let master_key = derive_master_key_raw_salt(password, salt)?;
    hkdf_expand(&master_key, b"enc")
}

fn hkdf_expand(master_key: &[u8; 32], info: &[u8]) -> Result<[u8; 32], String> {
    let hkdf = Hkdf::<Sha256>::new(Some(b"voltius-hkdf-v1"), master_key);
    let mut out = [0u8; 32];
    hkdf.expand(info, &mut out)
        .map_err(|e| format!("HKDF expand failed: {e}"))?;
    Ok(out)
}

pub fn derive_keys(password: &str, account_id: &str) -> Result<DerivedKeys, String> {
    let master_key = derive_master_key(password, account_id)?;
    let auth_key = hkdf_expand(&master_key, b"auth")?;
    let enc_key = hkdf_expand(&master_key, b"enc")?;
    Ok(DerivedKeys { auth_key, enc_key })
}

pub struct DerivedKeys {
    pub auth_key: [u8; 32],
    pub enc_key: [u8; 32],
}

/// The operating system's RNG; like rand's former `OsRng`, it panics if the OS can't deliver.
pub fn os_rng() -> UnwrapErr<SysRng> {
    UnwrapErr(SysRng)
}

pub fn random_bytes(n: usize) -> Vec<u8> {
    let mut buf = vec![0u8; n];
    getrandom::fill(&mut buf).expect("the OS RNG failed");
    buf
}

/// Length of the XChaCha20-Poly1305 nonce that starts every sealed message.
pub const NONCE_LEN: usize = 24;

/// Encrypt `plaintext` with XChaCha20-Poly1305 under a fresh random nonce.
/// Returns `nonce(24) || ciphertext+tag`, the layout every Voltius format stores.
pub fn seal(key: &[u8; 32], plaintext: &[u8]) -> Result<Vec<u8>, String> {
    let nonce = XNonce::generate();
    let ciphertext = XChaCha20Poly1305::new(&Key::from(*key))
        .encrypt(&nonce, plaintext)
        .map_err(|e| format!("XChaCha20-Poly1305 encrypt failed: {e}"))?;
    let mut sealed = Vec::with_capacity(NONCE_LEN + ciphertext.len());
    sealed.extend_from_slice(&nonce);
    sealed.extend_from_slice(&ciphertext);
    Ok(sealed)
}

/// Why [`open`] returned no plaintext. Callers word it for their own format.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenError {
    /// Shorter than a nonce.
    TooShort,
    /// Wrong key, or the data was changed.
    Rejected,
}

/// Decrypt what [`seal`] produced.
pub fn open(key: &[u8; 32], sealed: &[u8]) -> Result<Vec<u8>, OpenError> {
    let (nonce, ciphertext) = sealed
        .split_first_chunk::<NONCE_LEN>()
        .ok_or(OpenError::TooShort)?;
    XChaCha20Poly1305::new(&Key::from(*key))
        .decrypt(&XNonce::from(*nonce), ciphertext)
        .map_err(|_| OpenError::Rejected)
}

// Wire format: version(1) || nonce(24) || XChaCha20-Poly1305 ciphertext+tag
pub fn xchacha20poly1305_encrypt(key: &[u8; 32], plaintext: &[u8]) -> Result<Vec<u8>, String> {
    let sealed = seal(key, plaintext)?;
    let mut out = Vec::with_capacity(1 + sealed.len());
    out.push(CIPHERTEXT_VERSION);
    out.extend_from_slice(&sealed);
    Ok(out)
}

pub fn xchacha20poly1305_decrypt(key: &[u8; 32], data: &[u8]) -> Result<Vec<u8>, String> {
    let Some((&version, sealed)) = data.split_first() else {
        return Err("Ciphertext too short".to_string());
    };
    if version != CIPHERTEXT_VERSION {
        return Err(format!("Unsupported ciphertext version: {version}"));
    }
    open(key, sealed).map_err(|e| match e {
        OpenError::TooShort => "Ciphertext too short".to_string(),
        OpenError::Rejected => {
            "XChaCha20-Poly1305 decrypt failed — wrong key or corrupted data".to_string()
        }
    })
}

/// Serialize and encrypt `{dek, x25519_private}` with `kek`.
/// Format: nonce(24) || XChaCha20-Poly1305(dek(32) || x25519_private(32))
pub fn wrap_user_secrets(
    kek: &[u8; 32],
    dek: &[u8; 32],
    x25519_private: &[u8; 32],
) -> Result<Vec<u8>, String> {
    let mut plaintext = Vec::with_capacity(64);
    plaintext.extend_from_slice(dek);
    plaintext.extend_from_slice(x25519_private);
    xchacha20poly1305_encrypt(kek, &plaintext)
}

/// Decrypt and deserialize `{dek, x25519_private}`.
pub fn unwrap_user_secrets(kek: &[u8; 32], wrapped: &[u8]) -> Result<([u8; 32], [u8; 32]), String> {
    let plaintext = xchacha20poly1305_decrypt(kek, wrapped)?;
    if plaintext.len() != 64 {
        return Err(format!(
            "Unexpected user_secrets length: {}",
            plaintext.len()
        ));
    }
    let mut dek = [0u8; 32];
    let mut x25519_private = [0u8; 32];
    dek.copy_from_slice(&plaintext[..32]);
    x25519_private.copy_from_slice(&plaintext[32..]);
    Ok((dek, x25519_private))
}

pub fn generate_keypair() -> Keypair {
    use x25519_dalek::{PublicKey, StaticSecret};

    let secret = StaticSecret::random_from_rng(&mut os_rng());
    let public = PublicKey::from(&secret);

    Keypair {
        public_key: base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            public.as_bytes(),
        ),
        private_key_bytes: secret.to_bytes().to_vec(),
    }
}

pub struct Keypair {
    pub public_key: String,
    #[allow(dead_code)]
    pub private_key_bytes: Vec<u8>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xchacha20poly1305_encrypt_uses_24_byte_nonce_and_round_trips() {
        let key = [7u8; 32];
        let plaintext = b"voltius secret payload";

        let encrypted = xchacha20poly1305_encrypt(&key, plaintext).unwrap();

        assert!(encrypted.len() >= 1 + 24 + plaintext.len());
        assert_eq!(encrypted[0], CIPHERTEXT_VERSION);
        let decrypted = xchacha20poly1305_decrypt(&key, &encrypted).unwrap();
        assert_eq!(decrypted, plaintext);
    }

    #[test]
    fn xchacha20poly1305_decrypt_rejects_wrong_key() {
        let key = [7u8; 32];
        let wrong_key = [8u8; 32];
        let encrypted = xchacha20poly1305_encrypt(&key, b"secret").unwrap();

        let result = xchacha20poly1305_decrypt(&wrong_key, &encrypted);

        assert!(result.is_err());
    }

    #[test]
    fn wrap_user_secrets_uses_xchacha20poly1305_format() {
        let kek = [1u8; 32];
        let dek = [2u8; 32];
        let x25519_private = [3u8; 32];

        let wrapped = wrap_user_secrets(&kek, &dek, &x25519_private).unwrap();

        assert!(wrapped.len() >= 1 + 24 + 64);
        let (unwrapped_dek, unwrapped_private) = unwrap_user_secrets(&kek, &wrapped).unwrap();
        assert_eq!(unwrapped_dek, dek);
        assert_eq!(unwrapped_private, x25519_private);
    }
}

/// Outputs pinned from the crypto crates this format was written with, so an upgrade that
/// changes a derived key or can't read an existing vault blob fails here.
#[cfg(test)]
mod known_answers {
    use super::*;

    const PASSWORD: &str = "correct horse battery staple";

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    fn unhex(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    #[test]
    fn derived_keys_are_stable() {
        let keys = derive_keys(PASSWORD, "account-1").unwrap();
        assert_eq!(
            hex(&keys.auth_key),
            "7864d366f101c373128cd096605de2a44302c78a30103445bdeaa67b30c1ede5"
        );
        assert_eq!(
            hex(&keys.enc_key),
            "55a1063422d562683539270c028eac37736d8f21c98dc5cf55579973d272bf3e"
        );
        let gist = derive_enc_key_raw_salt(PASSWORD, &[0x11; 16]).unwrap();
        assert_eq!(
            hex(&gist),
            "00717fab8e94dedae882985cc0ccb69c7c8dd2361a37e696bc0751739c882664"
        );
    }

    #[test]
    fn an_existing_blob_still_decrypts() {
        let blob = unhex("014339eaa2dfec871f3a3350c4e9d1a60673a2dc3e94ccac2da529e063129a0f8c73cd9e76811ee064b87d836519be25b07fdba0cc340076c154181fc4");
        assert_eq!(
            xchacha20poly1305_decrypt(&[7; 32], &blob).unwrap(),
            b"voltius known answer"
        );
    }

    #[test]
    fn existing_wrapped_user_secrets_still_unwrap() {
        let wrapped = unhex("018fc6017cbc3792f07432e0042bd9a4461955999d845822727a1741e7efb6ded69bcae062ae97201844f708ce07f0c88645ffef9ddc0538c547910af4ad7d11073532d2aeeec04477be4f0eaa4e5b34a0e971a56e74a67f2452f8401cf75d645f77190d9e9e00debf");
        assert_eq!(
            unwrap_user_secrets(&[1; 32], &wrapped).unwrap(),
            ([2; 32], [3; 32])
        );
    }

    #[test]
    fn x25519_public_key_is_stable() {
        let secret = x25519_dalek::StaticSecret::from([9; 32]);
        let public = x25519_dalek::PublicKey::from(&secret);
        assert_eq!(
            hex(public.as_bytes()),
            "57db4b359f23ae5e146e4e2512056704722506348c150c14753d0c933d04d421"
        );
    }
}
