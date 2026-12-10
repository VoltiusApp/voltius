use super::{ard, wire, Auth, Io};
use crate::{ConnectInfo, DesktopError, Security, TlsUpgrade};
use des::cipher::{Block, BlockCipherEncrypt, KeyInit};
use des::Des;
use std::future::Future;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, BufReader};

const NONE: u32 = 1;
const VNC_AUTH: u32 = 2;
const VENCRYPT: u32 = 19;
const ARD: u32 = 30;
const PLAIN: u32 = 256;
const TLS_ANONYMOUS: [u32; 3] = [257, 258, 259];
const X509_NONE: u32 = 260;
const X509_VNC: u32 = 261;
const X509_PLAIN: u32 = 262;
const DOWNGRADED: &str = "This host's certificate is trusted, but the server now offers no encrypted sign-in, so Voltius stopped in case someone is removing the encryption. To connect without encryption, remove the host's certificate from Known hosts.";

pub(super) async fn handshake(
    mut io: Io,
    mut auth: Auth<'_>,
    limit: Duration,
) -> Result<(Io, ConnectInfo), DesktopError> {
    let named = auth.username.as_deref().is_some_and(|u| !u.is_empty());
    let plain = !auth.require_tls;
    let ranked = [
        (VENCRYPT, auth.tls.is_some()),
        (NONE, plain),
        (ARD, named && plain),
        (VNC_AUTH, plain),
    ];
    let downgraded = |e: DesktopError| match e {
        DesktopError::Unsupported(_) if !plain => DesktopError::Unsupported(DOWNGRADED.to_owned()),
        other => other,
    };
    let (minor, mut code, fallback) = bounded(limit, greet(&mut io, &ranked))
        .await
        .map_err(downgraded)?;
    if code == VENCRYPT {
        code = bounded(limit, vencrypt(&mut io, named, plain))
            .await
            .map_err(downgraded)
            .map_err(|e| match e {
                DesktopError::Unsupported(reason) => {
                    DesktopError::VencryptUnusable { fallback, reason }
                }
                other => other,
            })?;
    }
    let (method, tls) = match code {
        X509_NONE => (NONE, true),
        X509_VNC => (VNC_AUTH, true),
        X509_PLAIN => (PLAIN, true),
        other => (other, false),
    };
    if let (true, Some(hook)) = (tls, auth.tls) {
        io = upgrade(io, hook).await?;
    }
    authenticate(&mut io, method, &mut auth, limit).await?;
    let security = match (tls, method) {
        (true, _) => Security::VencryptX509,
        (false, ARD) => Security::Ard,
        (false, VNC_AUTH) => Security::VncPassword,
        _ => Security::None,
    };
    let info = bounded(limit, finish(&mut io, minor, code, security)).await?;
    Ok((io, info))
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
    ranked: &[(u32, bool)],
) -> Result<(u16, u32, bool), DesktopError> {
    let mut banner = [0; 12];
    io.read_exact(&mut banner).await?;
    let minor = minor_version(&banner)?;
    wire::send(io, format!("RFB 003.{minor:03}\n").as_bytes()).await?;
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
    let code = pick(&offered, ranked)?;
    if minor != 3 {
        wire::send(io, &[code as u8]).await?;
    }
    let fallback = ranked
        .iter()
        .any(|&(other, usable)| usable && other != VENCRYPT && offered.contains(&other));
    Ok((minor, code, fallback))
}

async fn vencrypt<S: AsyncRead + AsyncWrite + Unpin>(
    io: &mut S,
    named: bool,
    plain: bool,
) -> Result<u32, DesktopError> {
    let version = [io.read_u8().await?, io.read_u8().await?];
    if version < [0, 2] {
        return Err(DesktopError::Unsupported(format!(
            "The server speaks VeNCrypt {}.{}, which Voltius does not support",
            version[0], version[1]
        )));
    }
    wire::send(io, &[0, 2]).await?;
    if io.read_u8().await? != 0 {
        return Err(DesktopError::Protocol(
            "the server refused VeNCrypt 0.2".to_owned(),
        ));
    }
    let count = io.read_u8().await?;
    let mut offered = Vec::with_capacity(count.into());
    for _ in 0..count {
        offered.push(io.read_u32().await?);
    }
    let ranked = [
        (X509_VNC, true),
        (X509_PLAIN, named),
        (X509_NONE, true),
        (NONE, plain),
        (VNC_AUTH, plain),
    ];
    let code = pick(&offered, &ranked)?;
    wire::send(io, &code.to_be_bytes()).await?;
    if (X509_NONE..=X509_PLAIN).contains(&code) && io.read_u8().await? != 1 {
        return Err(DesktopError::Protocol(
            "the server could not start TLS".to_owned(),
        ));
    }
    Ok(code)
}

fn pick(offered: &[u32], ranked: &[(u32, bool)]) -> Result<u32, DesktopError> {
    if let Some(&(code, _)) = ranked
        .iter()
        .find(|(code, usable)| *usable && offered.contains(code))
    {
        return Ok(code);
    }
    let unnamed = ranked.iter().any(|(code, usable)| {
        !usable && offered.contains(code) && [ARD, X509_PLAIN].contains(code)
    });
    let list = offered
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(", ");
    Err(DesktopError::Unsupported(if unnamed {
        "The server asks for a username. Set the host's Username (on a Mac, the account name)."
            .to_owned()
    } else if offered.iter().any(|t| TLS_ANONYMOUS.contains(t)) {
        format!(
            "The server only offers anonymous TLS ({list}), which cannot prove who the server is. Give it an X509 certificate (X509Vnc, X509Plain or X509None) or enable VNC password authentication."
        )
    } else {
        format!(
            "The server only allows security types Voltius does not support yet ({list}). Enable VNC password authentication on the server."
        )
    }))
}

async fn upgrade(io: Io, hook: &dyn TlsUpgrade) -> Result<Io, DesktopError> {
    if !io.buffer().is_empty() {
        return Err(DesktopError::Protocol(
            "the server sent data before the TLS handshake".to_owned(),
        ));
    }
    Ok(BufReader::new(hook.upgrade(io.into_inner()).await?))
}

async fn authenticate<S: AsyncRead + AsyncWrite + Unpin>(
    io: &mut S,
    method: u32,
    auth: &mut Auth<'_>,
    limit: Duration,
) -> Result<(), DesktopError> {
    let reply = match method {
        VNC_AUTH => {
            let mut challenge = [0; 16];
            let read = async {
                io.read_exact(&mut challenge)
                    .await
                    .map_err(DesktopError::from)
            };
            bounded(limit, read).await?;
            des_response(&password(auth).await?, &challenge).to_vec()
        }
        PLAIN => {
            let password = password(auth).await?;
            plain(auth.username.as_deref().unwrap_or_default(), &password)
        }
        ARD => {
            let params = bounded(limit, ard::read_params(io)).await?;
            let password = password(auth).await?;
            ard::response(
                &params,
                auth.username.as_deref().unwrap_or_default(),
                &password,
            )?
        }
        _ => return Ok(()),
    };
    bounded(limit, wire::send(io, &reply)).await
}

async fn password(auth: &mut Auth<'_>) -> Result<String, DesktopError> {
    match auth.password.take().filter(|p| !p.is_empty()) {
        Some(password) => Ok(password),
        None => auth.prompt.password().await,
    }
}

fn plain(username: &str, password: &str) -> Vec<u8> {
    let mut out = Vec::new();
    for text in [username, password] {
        out.extend_from_slice(&(text.len() as u32).to_be_bytes());
    }
    out.extend_from_slice(username.as_bytes());
    out.extend_from_slice(password.as_bytes());
    out
}

async fn finish<S: AsyncRead + AsyncWrite + Unpin>(
    io: &mut S,
    minor: u16,
    code: u32,
    security: Security,
) -> Result<ConnectInfo, DesktopError> {
    if minor >= 8 || code != NONE {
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
    let mut response = *challenge;
    ecb_encrypt(&Des::new(&key.into()), &mut response);
    response
}

pub(super) fn ecb_encrypt<C: BlockCipherEncrypt>(cipher: &C, data: &mut [u8]) {
    for chunk in data.chunks_exact_mut(C::block_size()) {
        let mut block = Block::<C>::default();
        block.copy_from_slice(chunk);
        cipher.encrypt_block(&mut block);
        chunk.copy_from_slice(&block);
    }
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

    #[test]
    fn plain_sends_both_lengths_then_both_strings() {
        assert_eq!(
            plain("bob", "pw"),
            [0, 0, 0, 3, 0, 0, 0, 2, b'b', b'o', b'b', b'p', b'w']
        );
    }

    #[test]
    fn security_types_follow_our_ranking_not_the_server_order() {
        let ranked = [
            (VENCRYPT, true),
            (ARD, true),
            (VNC_AUTH, true),
            (NONE, true),
        ];
        assert_eq!(pick(&[1, 2, 30, 19], &ranked).unwrap(), VENCRYPT);
        assert_eq!(pick(&[1, 2, 30], &ranked).unwrap(), ARD);
        assert_eq!(pick(&[1, 2], &ranked).unwrap(), VNC_AUTH);
        let unnamed = [(ARD, false), (VNC_AUTH, true), (NONE, true)];
        assert_eq!(pick(&[30, 2], &unnamed).unwrap(), VNC_AUTH);
        assert!(
            matches!(pick(&[30], &unnamed), Err(DesktopError::Unsupported(m)) if m.contains("username"))
        );
    }
}
