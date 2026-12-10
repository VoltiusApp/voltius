use std::sync::Arc;

use russh::client::Handle;

use super::client::{
    client_config, connect_jumps, HopRoute, JumpHostConnect, Progress, SshClient, SshStep,
};
use crate::docker::discover::{container_address, ContainerRef};
use crate::error::AppError;
use crate::known_hosts::KnownHostsStore;

const TUNNEL_KEEPALIVE_SECS: u64 = 15;
const TUNNEL_KEEPALIVE_MAX: usize = 3;

pub(crate) type Hops = Vec<Arc<Handle<SshClient>>>;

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
            let detail = format!("{} → {}:{}", at.name, at.ip, container.port);
            (at.ip, container.port, (SshStep::ResolvingContainer, detail))
        }
        TargetAt::Socket(path) => (path.clone(), port, (SshStep::OpeningSocket, path)),
        TargetAt::Address => (
            host.to_owned(),
            port,
            (SshStep::TcpConnected, format!("{host}:{port}")),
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
