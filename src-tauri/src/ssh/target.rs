use std::sync::Arc;

use russh::client::Handle;
use tokio::io::{AsyncRead, AsyncWrite};

use super::client::{
    client_config, connect_jumps, dial_through, hop_detail, knock_and_dial, HopRoute,
    JumpHostConnect, Progress, SshClient, SshStep,
};
use crate::docker::discover::{container_address, ContainerRef};
use crate::error::AppError;
use crate::known_hosts::KnownHostsStore;
use crate::port_forward::tunnel::open_target;
use crate::proxy::{self, authority, ProxySpec};

const TUNNEL_KEEPALIVE_SECS: u64 = 15;
const TUNNEL_KEEPALIVE_MAX: usize = 3;

pub(crate) type Hops = Vec<Arc<Handle<SshClient>>>;

pub(crate) trait TargetStream: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> TargetStream for T {}
pub(crate) type BoxedStream = Box<dyn TargetStream>;

pub(crate) enum TargetAt<'a> {
    Address,
    Container(&'a ContainerRef),
    Socket(String),
}

pub(crate) struct LastHop {
    pub handle: Arc<Handle<SshClient>>,
    /// Every jump host, the last one included: the channels live only as long as these.
    pub hops: Hops,
    pub host: String,
    pub port: u16,
    pub reached: (SshStep, String),
}

/// Signs in through `jumps` and finds where the target is, as the last jump host sees it.
pub(crate) async fn through_jumps(
    jumps: &[JumpHostConnect],
    route: &HopRoute,
    known_hosts: &Arc<KnownHostsStore>,
    progress: &Progress<'_>,
    host: &str,
    port: u16,
    at: TargetAt<'_>,
) -> Result<LastHop, AppError> {
    let config = Arc::new(client_config(
        TUNNEL_KEEPALIVE_SECS,
        TUNNEL_KEEPALIVE_MAX,
        false,
    ));
    let step = progress.step;
    let (last, mut hops) = connect_jumps(
        jumps,
        &config,
        route,
        known_hosts,
        1,
        None,
        progress.ask,
        |detail| step(SshStep::TcpConnected, detail),
    )
    .await?;
    let handle = Arc::new(last);
    let (host, port, reached) = match at {
        TargetAt::Container(container) => {
            step(SshStep::ResolvingContainer, container.name.clone());
            let at = container_address(Arc::clone(&handle), container).await?;
            let detail = format!("{} → {}", at.name, authority(&at.ip, container.port));
            (at.ip, container.port, (SshStep::ResolvingContainer, detail))
        }
        TargetAt::Socket(path) => (path.clone(), port, (SshStep::OpeningSocket, path)),
        TargetAt::Address => (
            host.to_owned(),
            port,
            (SshStep::TcpConnected, authority(host, port)),
        ),
    };
    hops.push(Arc::clone(&handle));
    Ok(LastHop {
        handle,
        hops,
        host,
        port,
        reached,
    })
}

pub(crate) enum Redial {
    Direct,
    Route(HopRoute),
    Tunnel {
        last: Arc<Handle<SshClient>>,
        host: String,
        port: u16,
    },
}

impl Redial {
    /// `host` is the configured target host; a tunnel dials its resolved target instead.
    /// `None` for `Direct`: the caller connects over plain TCP itself.
    pub(crate) async fn dial(
        &self,
        label: &str,
        host: &str,
        port: u16,
        user: &str,
    ) -> Result<Option<(BoxedStream, Option<String>)>, AppError> {
        match self {
            Self::Direct => Ok(None),
            Self::Route(route) => {
                let mut failed = format!("{label} connection failed");
                failed[..1].make_ascii_uppercase();
                let dialed = knock_and_dial(route, host, port, user)
                    .await
                    .map_err(|e| e.describe(&failed))?;
                Ok(Some((Box::new(dialed.stream), dialed.via)))
            }
            Self::Tunnel {
                last,
                host: target,
                port: target_port,
            } => {
                let failed = format!("Failed to open tunnel to {label} {host}");
                Ok(Some((
                    tunnel(last, target, *target_port, failed).await?,
                    None,
                )))
            }
        }
    }

    /// Reaches another host the same way as the target, without knocking.
    pub(crate) async fn dial_beside(
        &self,
        label: &str,
        host: &str,
        port: u16,
        user: &str,
    ) -> Result<BoxedStream, AppError> {
        let failed = format!("Failed to reach {label} {}", authority(host, port));
        let dialed = match self {
            Self::Direct => proxy::dial(None, host, port).await,
            Self::Route(route) => dial_through(route, host, port, user).await,
            Self::Tunnel { last, .. } => return tunnel(last, host, port, failed).await,
        };
        let dialed = dialed.map_err(|e| AppError::caused(failed, &e))?;
        Ok(Box::new(dialed.stream))
    }
}

async fn tunnel(
    last: &Handle<SshClient>,
    host: &str,
    port: u16,
    failed: String,
) -> Result<BoxedStream, AppError> {
    let channel = open_target(last, host, port, 0)
        .await
        .map_err(|e| AppError::caused(failed, &e))?;
    Ok(Box::new(channel.into_stream()))
}

pub(crate) struct Target<'a> {
    pub label: &'a str,
    pub host: &'a str,
    pub port: u16,
    pub user: &'a str,
    pub at: TargetAt<'a>,
}

/// `direct`: the caller connects to a plain TCP target itself, so no stream is opened for it.
pub(crate) async fn open(
    jumps: &[JumpHostConnect],
    route: HopRoute,
    known_hosts: &Arc<KnownHostsStore>,
    progress: &Progress<'_>,
    target: Target<'_>,
    direct: bool,
) -> Result<(Option<BoxedStream>, Redial, Hops), AppError> {
    let Target {
        label,
        host,
        port,
        user,
        at,
    } = target;
    progress.knocking(&route);
    if jumps.is_empty() {
        let needs_jump = match at {
            TargetAt::Address => None,
            TargetAt::Container(_) => Some("container"),
            TargetAt::Socket(_) => Some("socket"),
        };
        if let Some(kind) = needs_jump {
            return Err(format!("A {kind} target needs the host it runs on as jump host").into());
        }
        let route = HopRoute {
            proxy: proxy::resolve_spec(route.proxy.as_ref(), host, port).await,
            ..route
        };
        if direct && route.knock.is_none() && matches!(route.proxy, None | Some(ProxySpec::Direct))
        {
            return Ok((None, Redial::Direct, Vec::new()));
        }
        let redial = Redial::Route(route);
        let dialed = redial.dial(label, host, port, user).await?;
        let via = dialed.as_ref().and_then(|(_, via)| via.as_deref());
        (progress.step)(SshStep::TcpConnected, hop_detail(host, port, "", via));
        return Ok((dialed.map(|(stream, _)| stream), redial, Vec::new()));
    }
    let last = through_jumps(jumps, &route, known_hosts, progress, host, port, at).await?;
    let redial = Redial::Tunnel {
        last: last.handle,
        host: last.host,
        port: last.port,
    };
    let dialed = redial.dial(label, host, port, user).await?;
    let (kind, detail) = last.reached;
    (progress.step)(kind, detail);
    Ok((dialed.map(|(stream, _)| stream), redial, last.hops))
}
