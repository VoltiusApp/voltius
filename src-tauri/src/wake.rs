//! Wake-on-LAN: the magic packet that powers a sleeping host on before it is
//! dialed. Six 0xFF bytes and the host's MAC address sixteen times, sent as one
//! UDP datagram to a broadcast address (the local network's by default).

use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use tokio::net::UdpSocket;

/// The port most network cards listen on; 7 is the other common one.
pub const DEFAULT_PORT: u16 = 9;

/// UDP drops datagrams silently, so the packet goes out more than once.
const SENDS: usize = 3;

/// Reads a MAC address written `aa:bb:cc:dd:ee:ff`, `aa-bb-cc-dd-ee-ff`,
/// `aabb.ccdd.eeff` or `aabbccddeeff`, in either case.
pub fn parse_mac(text: &str) -> Result<[u8; 6], String> {
    let hex: String = text
        .trim()
        .chars()
        .filter(|c| !matches!(c, ':' | '-' | '.'))
        .collect();
    let invalid = || format!("{:?} is not a MAC address", text.trim());
    if hex.len() != 12 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(invalid());
    }
    let mut mac = [0u8; 6];
    for (i, byte) in mac.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).map_err(|_| invalid())?;
    }
    Ok(mac)
}

pub fn magic_packet(mac: [u8; 6]) -> [u8; 102] {
    let mut packet = [0xFFu8; 102];
    for chunk in packet[6..].chunks_exact_mut(6) {
        chunk.copy_from_slice(&mac);
    }
    packet
}

/// Where the packet goes: an IPv4 address, never a name to look up, since the
/// sleeping host can't answer for itself and a name is usually its own. Wake-on-LAN
/// is an IPv4 broadcast; IPv6 has no broadcast to send it to.
fn target(broadcast: Option<&str>, port: Option<u16>) -> Result<SocketAddr, String> {
    let ip = match broadcast.map(str::trim).filter(|b| !b.is_empty()) {
        Some(text) => text
            .parse::<Ipv4Addr>()
            .map_err(|_| format!("{text:?} is not an IPv4 address"))?,
        None => Ipv4Addr::BROADCAST,
    };
    let port = match port {
        Some(0) => return Err("the Wake-on-LAN port must be between 1 and 65535".into()),
        Some(p) => p,
        None => DEFAULT_PORT,
    };
    Ok(SocketAddr::V4(SocketAddrV4::new(ip, port)))
}

/// Sends the magic packet for `mac`. A packet a sleeping host never receives
/// looks the same as one it does, so success only means it left this device.
pub async fn wake(mac: &str, broadcast: Option<&str>, port: Option<u16>) -> Result<(), String> {
    let packet = magic_packet(parse_mac(mac)?);
    let to = target(broadcast, port)?;
    let socket = UdpSocket::bind("0.0.0.0:0")
        .await
        .map_err(|e| format!("Wake-on-LAN: {e}"))?;
    socket
        .set_broadcast(true)
        .map_err(|e| format!("Wake-on-LAN: {e}"))?;
    for _ in 0..SENDS {
        socket
            .send_to(&packet, to)
            .await
            .map_err(|e| format!("Wake-on-LAN packet to {to} failed: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn wake_on_lan(
    mac: String,
    broadcast: Option<String>,
    port: Option<u16>,
) -> Result<(), String> {
    wake(&mac, broadcast.as_deref(), port).await
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAC: [u8; 6] = [0x00, 0x1A, 0x2B, 0x3C, 0x4D, 0x5E];

    #[test]
    fn reads_the_common_mac_spellings() {
        for text in [
            "00:1a:2b:3c:4d:5e",
            "00-1A-2B-3C-4D-5E",
            "001a.2b3c.4d5e",
            "001A2B3C4D5E",
            " 00:1a:2b:3c:4d:5e ",
        ] {
            assert_eq!(parse_mac(text).unwrap(), MAC, "{text}");
        }
        for text in [
            "",
            "00:1a:2b:3c:4d",
            "00:1a:2b:3c:4d:5e:6f",
            "zz:1a:2b:3c:4d:5e",
            "00 1a 2b 3c 4d 5e",
        ] {
            assert!(parse_mac(text).is_err(), "{text:?} was accepted");
        }
    }

    #[test]
    fn the_packet_is_six_ff_then_the_mac_sixteen_times() {
        let packet = magic_packet(MAC);
        assert_eq!(&packet[..6], &[0xFF; 6]);
        for chunk in packet[6..].chunks_exact(6) {
            assert_eq!(chunk, MAC);
        }
    }

    #[test]
    fn goes_to_an_ip_and_never_a_name() {
        assert_eq!(
            target(None, None).unwrap(),
            "255.255.255.255:9".parse().unwrap()
        );
        assert_eq!(
            target(Some("192.168.1.255"), Some(7)).unwrap(),
            "192.168.1.255:7".parse().unwrap()
        );
        assert!(target(Some("nas.local"), None).is_err());
        assert!(target(Some("ff02::1"), None).is_err());
        assert!(target(Some("[ff02::1]"), None).is_err());
        assert!(target(Some("192.168.1.255"), Some(0)).is_err());
    }

    #[tokio::test]
    async fn sends_the_packet_to_the_target() {
        let listener = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        wake("00:1a:2b:3c:4d:5e", Some("127.0.0.1"), Some(port))
            .await
            .unwrap();
        let mut buf = [0u8; 200];
        for _ in 0..SENDS {
            let n =
                tokio::time::timeout(std::time::Duration::from_secs(2), listener.recv(&mut buf))
                    .await
                    .unwrap()
                    .unwrap();
            assert_eq!(&buf[..n], &magic_packet(MAC)[..]);
        }
    }
}
