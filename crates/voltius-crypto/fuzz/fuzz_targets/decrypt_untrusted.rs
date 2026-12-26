#![no_main]

use libfuzzer_sys::fuzz_target;

const KEY: [u8; 32] = [7; 32];

fuzz_target!(|data: &[u8]| {
    let _ = voltius_crypto::open(&KEY, data);
    let _ = voltius_crypto::xchacha20poly1305_decrypt(&KEY, data);
    let _ = voltius_crypto::unwrap_user_secrets(&KEY, data);
});
