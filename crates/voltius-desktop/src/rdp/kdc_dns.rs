//! Finds a realm's KDCs through DNS SRV records. sspi asks Windows and Apple for them; elsewhere
//! its own lookup is tied to hickory 0.25, which has open advisories.
//! Not built for Android, see Cargo.toml.

use std::time::Duration;

use hickory_resolver::proto::rr::RData;
use hickory_resolver::TokioResolver;

/// The RDP server is waiting meanwhile, and hickory alone retries a silent one for a minute.
const LOOKUP_TIMEOUT: Duration = Duration::from_secs(5);

struct Srv {
    priority: u16,
    weight: u16,
    host: String,
    port: u16,
}

pub(super) async fn find(realm: &str) -> Vec<(String, u16)> {
    let resolver = TokioResolver::builder_tokio().and_then(|builder| builder.build());
    match resolver {
        Ok(resolver) => ask(&resolver, realm).await,
        Err(_) => Vec::new(),
    }
}

async fn ask(resolver: &TokioResolver, realm: &str) -> Vec<(String, u16)> {
    tokio::time::timeout(LOOKUP_TIMEOUT, ask_patiently(resolver, realm))
        .await
        .unwrap_or_default()
}

async fn ask_patiently(resolver: &TokioResolver, realm: &str) -> Vec<(String, u16)> {
    // Active Directory lists the same controllers under both names.
    for protocol in ["tcp", "udp"] {
        let name = format!("_kerberos._{protocol}.{realm}");
        let Ok(answer) = resolver.srv_lookup(name).await else {
            continue;
        };
        let records = answer
            .answers()
            .iter()
            .filter_map(|record| match &record.data {
                RData::SRV(srv) => Some(Srv {
                    priority: srv.priority,
                    weight: srv.weight,
                    host: srv.target.to_ascii(),
                    port: srv.port,
                }),
                _ => None,
            })
            .collect();
        let found = in_order(records, random);
        if !found.is_empty() {
            return found;
        }
    }
    Vec::new()
}

/// `0..=max`; 0 when the system has no randomness, which keeps the order by priority.
fn random(max: u32) -> u32 {
    getrandom::u32().map_or(0, |n| n % max.saturating_add(1))
}

/// RFC 2782: lowest priority first, and a weighted draw among equals.
fn in_order(mut records: Vec<Srv>, mut draw: impl FnMut(u32) -> u32) -> Vec<(String, u16)> {
    records.retain_mut(|srv| {
        srv.host.truncate(srv.host.trim_end_matches('.').len());
        // The root as target means that the domain has no such service.
        !srv.host.is_empty()
    });
    records.sort_by_key(|srv| (srv.priority, srv.weight));
    let mut ordered = Vec::with_capacity(records.len());
    while let Some(priority) = records.first().map(|srv| srv.priority) {
        let equals = records.partition_point(|srv| srv.priority == priority);
        let total = records[..equals].iter().map(|s| u32::from(s.weight)).sum();
        let mut left = draw(total);
        let chosen = records[..equals].iter().position(|srv| {
            let hit = left <= u32::from(srv.weight);
            left = left.saturating_sub(u32::from(srv.weight));
            hit
        });
        let srv = records.remove(chosen.unwrap_or(0));
        ordered.push((srv.host, srv.port));
    }
    ordered
}

#[cfg(test)]
mod tests {
    use std::net::Ipv4Addr;

    use hickory_resolver::config::{ConnectionConfig, NameServerConfig, ResolverConfig};
    use hickory_resolver::net::runtime::TokioRuntimeProvider;
    use hickory_resolver::proto::op::{Message, ResponseCode};
    use hickory_resolver::proto::rr::{rdata::SRV, Name, Record};
    use tokio::net::UdpSocket;

    use super::*;

    fn resolver_for(server: &UdpSocket) -> TokioResolver {
        let mut udp = ConnectionConfig::udp();
        udp.port = server.local_addr().unwrap().port();
        let server = NameServerConfig::new(Ipv4Addr::LOCALHOST.into(), true, vec![udp]);
        let config = ResolverConfig::from_parts(None, vec![], vec![server]);
        TokioResolver::builder_with_config(config, TokioRuntimeProvider::default())
            .build()
            .unwrap()
    }

    /// Knows `realm`'s KDC under its UDP name only.
    async fn serve_udp_name(server: UdpSocket, realm: &str) {
        let known = Name::from_ascii(format!("_kerberos._udp.{realm}.")).unwrap();
        let mut buffer = [0; 1500];
        loop {
            let (len, client) = server.recv_from(&mut buffer).await.unwrap();
            let request = Message::from_vec(&buffer[..len]).unwrap();
            let query = request.queries[0].clone();
            let mut answer = Message::response(request.metadata.id, request.metadata.op_code);
            if *query.name() == known {
                let kdc = SRV::new(0, 0, 88, Name::from_ascii("dc.corp.test.").unwrap());
                answer.add_answer(Record::from_rdata(known.clone(), 60, RData::SRV(kdc)));
            } else {
                answer.metadata.response_code = ResponseCode::NXDomain;
            }
            answer.add_query(query);
            let bytes = answer.to_vec().unwrap();
            server.send_to(&bytes, client).await.unwrap();
        }
    }

    #[tokio::test]
    async fn the_udp_name_is_asked_when_the_tcp_name_has_no_kdc() {
        let server = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let resolver = resolver_for(&server);
        tokio::select! {
            () = serve_udp_name(server, "corp.test") => unreachable!(),
            found = ask(&resolver, "corp.test") => {
                assert_eq!(found, [("dc.corp.test".to_owned(), 88)]);
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_silent_dns_server_does_not_hold_up_the_connection() {
        let server = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let resolver = resolver_for(&server);
        let started = tokio::time::Instant::now();
        assert!(ask(&resolver, "corp.test").await.is_empty());
        assert!(started.elapsed() < LOOKUP_TIMEOUT + Duration::from_secs(1));
    }

    fn srv(priority: u16, weight: u16, host: &str) -> Srv {
        Srv {
            priority,
            weight,
            host: host.to_owned(),
            port: 88,
        }
    }

    fn hosts(records: Vec<Srv>, draw: impl FnMut(u32) -> u32) -> Vec<String> {
        in_order(records, draw).into_iter().map(|r| r.0).collect()
    }

    #[test]
    fn a_lower_priority_goes_first_whatever_the_weight() {
        let records = vec![srv(10, 1, "far.corp."), srv(0, 100, "near.corp.")];
        assert_eq!(hosts(records, |max| max), ["near.corp", "far.corp"]);
    }

    #[test]
    fn equals_are_drawn_by_weight() {
        let records = || vec![srv(0, 10, "a"), srv(0, 90, "b"), srv(0, 0, "c")];
        assert_eq!(hosts(records(), |_| 0), ["c", "a", "b"]);
        assert_eq!(hosts(records(), |max| max), ["b", "a", "c"]);
        assert_eq!(hosts(records(), |max| max.min(10)), ["a", "b", "c"]);
    }

    #[test]
    fn the_root_as_target_is_no_kdc() {
        assert!(hosts(vec![srv(0, 0, ".")], |_| 0).is_empty());
    }
}
