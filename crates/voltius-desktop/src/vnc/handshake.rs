use super::wire;
use crate::{ConnectInfo, DesktopError, Prompt, Security};
use des::cipher::{Block, BlockCipherEncrypt, KeyInit};
use des::Des;
use std::future::Future;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite};

const CHOICES: [(u32, Security); 2] = [(1, Security::None), (2, Security::VncPassword)];

pub(super) async fn handshake<S: AsyncRead + AsyncWrite + Unpin>(
    io: &mut S,
    password: Option<String>,
    prompt: &dyn Prompt,
    limit: Duration,
) -> Result<ConnectInfo, DesktopError> {
    let (minor, security, challenge) = bounded(limit, greet(io)).await?;
    let response = match challenge {
        Some(challenge) => {
            let password = match password.filter(|p| !p.is_empty()) {
                Some(password) => password,
                None => prompt.password().await?,
            };
            Some(des_response(&password, &challenge))
        }
        None => None,
    };
    bounded(limit, finish(io, minor, security, response)).await
}

async fn bounded<T>(
    limit: Duration,
    work: impl Future<Output = Result<T, DesktopError>>,
) -> Result<T, DesktopError> {
    tokio::time::timeout(limit, work)
        .await
        .unwrap_or(Err(DesktopError::TimedOut))
}

async fn greet<S: AsyncRead + AsyncWrite + Unpin>(
    io: &mut S,
) -> Result<(u16, Security, Option<[u8; 16]>), DesktopError> {
    let mut banner = [0; 12];
    io.read_exact(&mut banner).await?;
    let minor = minor_version(&banner)?;
    wire::send(io, format!("RFB 003.{minor:03}\n").as_bytes()).await?;
    let security = choose_security(io, minor).await?;
    if security != Security::VncPassword {
        return Ok((minor, security, None));
    }
    let mut challenge = [0; 16];
    io.read_exact(&mut challenge).await?;
    Ok((minor, security, Some(challenge)))
}

async fn finish<S: AsyncRead + AsyncWrite + Unpin>(
    io: &mut S,
    minor: u16,
    security: Security,
    response: Option<[u8; 16]>,
) -> Result<ConnectInfo, DesktopError> {
    if let Some(response) = response {
        wire::send(io, &response).await?;
    }
    if minor >= 8 || security == Security::VncPassword {
        security_result(io, minor).await?;
    }
    wire::send(io, &[1]).await?;
    let width = io.read_u16().await?;
    let height = io.read_u16().await?;
    let mut server_format = [0; 16];
    io.read_exact(&mut server_format).await?;
    let name = wire::text(wire::read_string(io).await?);
    let mut setup = Vec::new();
    wire::set_pixel_format(&mut setup);
    wire::set_encodings(&mut setup);
    wire::send(io, &setup).await?;
    Ok(ConnectInfo {
        width,
        height,
        name,
        security,
    })
}

fn minor_version(banner: &[u8; 12]) -> Result<u16, DesktopError> {
    let parsed = std::str::from_utf8(banner)
        .ok()
        .and_then(|b| b.strip_prefix("RFB ")?.strip_suffix('\n')?.split_once('.'))
        .and_then(|(major, minor)| Some((major.parse::<u16>().ok()?, minor.parse::<u16>().ok()?)));
    match parsed {
        None => Err(DesktopError::Protocol(
            "this is not a VNC server".to_owned(),
        )),
        Some((3, minor)) => Ok(match minor {
            8.. => 8,
            7 => 7,
            _ => 3,
        }),
        Some((major, minor)) => Err(DesktopError::Unsupported(format!(
            "The server speaks RFB {major}.{minor}, which Voltius does not support"
        ))),
    }
}

async fn choose_security<S: AsyncRead + AsyncWrite + Unpin>(
    io: &mut S,
    minor: u16,
) -> Result<Security, DesktopError> {
    let offered: Vec<u32> = if minor == 3 {
        match io.read_u32().await? {
            0 => Vec::new(),
            only => vec![only],
        }
    } else {
        let count = io.read_u8().await?;
        let types = wire::read_bytes(io, count.into()).await?;
        types.into_iter().map(u32::from).collect()
    };
    if offered.is_empty() {
        let reason = wire::text(wire::read_string(io).await?);
        return Err(DesktopError::Protocol(format!(
            "the server refused the connection: {reason}"
        )));
    }
    let Some(&(code, security)) = CHOICES.iter().find(|(code, _)| offered.contains(code)) else {
        let offered: Vec<String> = offered.iter().map(u32::to_string).collect();
        return Err(DesktopError::Unsupported(format!(
            "The server only allows security types Voltius does not support yet ({}). Enable VNC password authentication on the server.",
            offered.join(", ")
        )));
    };
    if minor != 3 {
        wire::send(io, &[code as u8]).await?;
    }
    Ok(security)
}

async fn security_result<S: AsyncRead + Unpin>(io: &mut S, minor: u16) -> Result<(), DesktopError> {
    if io.read_u32().await? == 0 {
        return Ok(());
    }
    let reason = match minor {
        8 => wire::read_string(io)
            .await
            .map(wire::text)
            .unwrap_or_default(),
        _ => String::new(),
    };
    Err(DesktopError::AuthFailed(if reason.is_empty() {
        "the server rejected the password".to_owned()
    } else {
        reason
    }))
}

pub(super) fn des_response(password: &str, challenge: &[u8; 16]) -> [u8; 16] {
    let mut key = [0u8; 8];
    for (k, b) in key.iter_mut().zip(password.bytes()) {
        *k = b.reverse_bits();
    }
    let cipher = Des::new(&key.into());
    let mut response = [0u8; 16];
    for (src, dst) in challenge.chunks_exact(8).zip(response.chunks_exact_mut(8)) {
        let mut block = Block::<Des>::default();
        block.copy_from_slice(src);
        cipher.encrypt_block(&mut block);
        dst.copy_from_slice(&block);
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vnc_auth_reverses_key_bits_and_encrypts_both_blocks() {
        let challenge: [u8; 16] = std::array::from_fn(|i| i as u8);
        let expected = [
            0xb8, 0x66, 0x92, 0x41, 0x25, 0xc8, 0xee, 0xbb, 0x9d, 0xeb, 0xc1, 0xdb, 0x61, 0xc5,
            0x38, 0xe2,
        ];
        assert_eq!(des_response("password", &challenge), expected);
        assert_eq!(des_response("password-longer-than-8", &challenge), expected);
    }

    #[test]
    fn picks_the_highest_supported_minor_version() {
        assert_eq!(minor_version(b"RFB 003.008\n").unwrap(), 8);
        assert_eq!(minor_version(b"RFB 003.889\n").unwrap(), 8);
        assert_eq!(minor_version(b"RFB 003.007\n").unwrap(), 7);
        assert_eq!(minor_version(b"RFB 003.005\n").unwrap(), 3);
        assert!(matches!(
            minor_version(b"RFB 004.001\n"),
            Err(DesktopError::Unsupported(_))
        ));
        assert!(matches!(
            minor_version(b"SSH-2.0-xxxx"),
            Err(DesktopError::Protocol(_))
        ));
    }
}
