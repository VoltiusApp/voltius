use std::sync::Arc;

use remote_desktop_spike::{env, Counted, Stats};
use rustls::pki_types::ServerName;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let mut stats = Stats::default();
    let result = run(&mut stats).await;
    std::process::exit(stats.finish("baseline", &[], result));
}

async fn run(stats: &mut Stats) -> anyhow::Result<()> {
    let host = env("BASELINE_HOST", "github.com");
    let mut roots = rustls::RootCertStore::empty();
    roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs);
    let config = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    let tcp = TcpStream::connect((host.as_str(), 443)).await?;
    let mut tls = tokio_rustls::TlsConnector::from(Arc::new(config))
        .connect(ServerName::try_from(host.clone())?, Counted::new(tcp, stats.rx.clone()))
        .await?;
    stats.connected();
    tls.write_all(format!("HEAD / HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n").as_bytes())
        .await?;
    let mut buf = Vec::new();
    let _ = tls.read_to_end(&mut buf).await;
    anyhow::ensure!(buf.starts_with(b"HTTP/"), "no HTTP response");
    Ok(())
}
