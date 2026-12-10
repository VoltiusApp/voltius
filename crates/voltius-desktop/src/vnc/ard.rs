use super::handshake::ecb_encrypt;
use super::wire;
use crate::DesktopError;
use aes::cipher::KeyInit;
use aes::Aes128;
use md5::{Digest, Md5};
use num_bigint::BigUint;
use tokio::io::{AsyncRead, AsyncReadExt};

const FIELD: usize = 64;
const MAX_KEY_BYTES: usize = 1024;

pub(super) struct Params {
    generator: u16,
    prime: Vec<u8>,
    server_key: Vec<u8>,
}

pub(super) async fn read_params<R: AsyncRead + Unpin>(io: &mut R) -> Result<Params, DesktopError> {
    let generator = io.read_u16().await?;
    let len = usize::from(io.read_u16().await?);
    if len == 0 || len > MAX_KEY_BYTES {
        return Err(DesktopError::Protocol(format!(
            "the server sent a {len} byte Apple Remote Desktop key"
        )));
    }
    let prime = wire::read_bytes(io, len).await?;
    let server_key = wire::read_bytes(io, len).await?;
    Ok(Params {
        generator,
        prime,
        server_key,
    })
}

pub(super) fn response(
    params: &Params,
    username: &str,
    password: &str,
) -> Result<Vec<u8>, DesktopError> {
    let mut private = vec![0; params.prime.len()];
    let mut filler = [0; 2 * FIELD];
    for buf in [&mut private[..], &mut filler[..]] {
        getrandom::fill(buf)
            .map_err(|e| DesktopError::Protocol(format!("no randomness available: {e}")))?;
    }
    respond(params, username, password, &private, filler)
}

fn respond(
    params: &Params,
    username: &str,
    password: &str,
    private: &[u8],
    filler: [u8; 2 * FIELD],
) -> Result<Vec<u8>, DesktopError> {
    let prime = BigUint::from_bytes_be(&params.prime);
    let peer = BigUint::from_bytes_be(&params.server_key);
    let one = BigUint::from(1u8);
    if prime < BigUint::from(5u8) || params.generator < 2 || peer <= one || peer >= &prime - &one {
        return Err(DesktopError::Protocol(
            "the server sent an invalid Apple Remote Desktop key".to_owned(),
        ));
    }
    let secret = BigUint::from_bytes_be(private);
    let public = BigUint::from(params.generator).modpow(&secret, &prime);
    let len = params.prime.len();
    let key: [u8; 16] = Md5::digest(fixed(&peer.modpow(&secret, &prime), len)).into();
    let mut block = credentials(username, password, filler);
    ecb_encrypt(&Aes128::new(&key.into()), &mut block);
    Ok([&block[..], &fixed(&public, len)].concat())
}

fn credentials(username: &str, password: &str, mut block: [u8; 2 * FIELD]) -> [u8; 2 * FIELD] {
    for (field, text) in block.chunks_exact_mut(FIELD).zip([username, password]) {
        let text = &text.as_bytes()[..text.len().min(FIELD - 1)];
        field[..text.len()].copy_from_slice(text);
        field[text.len()] = 0;
    }
    block
}

fn fixed(n: &BigUint, len: usize) -> Vec<u8> {
    let bytes = n.to_bytes_be();
    let mut out = vec![0; len.saturating_sub(bytes.len())];
    out.extend_from_slice(&bytes);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes::cipher::{Block, BlockCipherDecrypt};

    const LEN: usize = 16;
    const GENERATOR: u16 = 3;

    fn prime() -> BigUint {
        (BigUint::from(1u8) << 127u32) - 1u8
    }

    fn server_params(server_secret: &BigUint) -> Params {
        let server_key = BigUint::from(GENERATOR).modpow(server_secret, &prime());
        Params {
            generator: GENERATOR,
            prime: fixed(&prime(), LEN),
            server_key: fixed(&server_key, LEN),
        }
    }

    fn server_decrypts(reply: &[u8], server_secret: &BigUint) -> Vec<u8> {
        let client_key = BigUint::from_bytes_be(&reply[2 * FIELD..]);
        let shared = client_key.modpow(server_secret, &prime());
        let key: [u8; 16] = Md5::digest(fixed(&shared, LEN)).into();
        let cipher = Aes128::new(&key.into());
        let mut plain = reply[..2 * FIELD].to_vec();
        for chunk in plain.chunks_exact_mut(16) {
            let mut block = Block::<Aes128>::default();
            block.copy_from_slice(chunk);
            cipher.decrypt_block(&mut block);
            chunk.copy_from_slice(&block);
        }
        plain
    }

    #[test]
    fn the_server_recovers_the_credentials_from_the_shared_secret() {
        let server_secret = BigUint::from(0x1234_5678_9abc_def0u64);
        let private = [7u8; LEN];
        let reply = respond(
            &server_params(&server_secret),
            "alice",
            "s3cret",
            &private,
            [0xaa; 2 * FIELD],
        )
        .unwrap();
        assert_eq!(reply.len(), 2 * FIELD + LEN);
        let public = BigUint::from(GENERATOR).modpow(&BigUint::from_bytes_be(&private), &prime());
        assert_eq!(reply[2 * FIELD..], fixed(&public, LEN));

        let plain = server_decrypts(&reply, &server_secret);
        assert_eq!(&plain[..6], b"alice\0");
        assert!(plain[6..FIELD].iter().all(|&b| b == 0xaa));
        assert_eq!(&plain[FIELD..FIELD + 7], b"s3cret\0");
        assert!(plain[FIELD + 7..].iter().all(|&b| b == 0xaa));
    }

    #[test]
    fn long_credentials_are_cut_to_63_bytes_and_terminated() {
        let long = "x".repeat(100);
        let block = credentials(&long, &long, [0xaa; 2 * FIELD]);
        for field in block.chunks_exact(FIELD) {
            assert!(field[..FIELD - 1].iter().all(|&b| b == b'x'));
            assert_eq!(field[FIELD - 1], 0);
        }
    }

    #[test]
    fn degenerate_server_keys_are_refused() {
        let mut params = server_params(&BigUint::from(5u8));
        for bad in [BigUint::from(1u8), prime() - 1u8, prime()] {
            params.server_key = fixed(&bad, LEN);
            assert!(matches!(
                respond(&params, "a", "b", &[1; LEN], [0; 2 * FIELD]),
                Err(DesktopError::Protocol(_))
            ));
        }
        params.prime = vec![0; LEN];
        assert!(respond(&params, "a", "b", &[1; LEN], [0; 2 * FIELD]).is_err());
    }
}
