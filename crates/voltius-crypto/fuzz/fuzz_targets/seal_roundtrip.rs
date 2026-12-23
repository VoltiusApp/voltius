#![no_main]

use libfuzzer_sys::fuzz_target;
use voltius_crypto::{
    unwrap_user_secrets, wrap_user_secrets, xchacha20poly1305_decrypt, xchacha20poly1305_encrypt,
};

fuzz_target!(|input: ([u8; 32], Vec<u8>, usize, u8)| {
    let (key, plaintext, at, flip) = input;

    let sealed = xchacha20poly1305_encrypt(&key, &plaintext).unwrap();
    assert_eq!(xchacha20poly1305_decrypt(&key, &sealed).unwrap(), plaintext);

    if flip != 0 {
        let mut tampered = sealed;
        let i = at % tampered.len();
        tampered[i] ^= flip;
        assert!(xchacha20poly1305_decrypt(&key, &tampered).is_err());
    }

    if let (Some(dek), Some(x25519)) = (plaintext.first_chunk::<32>(), plaintext.last_chunk::<32>()) {
        let wrapped = wrap_user_secrets(&key, dek, x25519).unwrap();
        assert_eq!(unwrap_user_secrets(&key, &wrapped).unwrap(), (*dek, *x25519));
    }
});
