use crate::{AsyncStream, DesktopError};
use ironrdp_mstsgu::{GwClient, GwConnectTarget};
use ironrdp_tls::CertificateValidation;

pub struct Gateway {
    pub endpoint: String,
    pub username: String,
    pub password: String,
}

pub async fn tunnel(
    gateway: Gateway,
    server: &str,
    port: u16,
) -> Result<Box<dyn AsyncStream>, DesktopError> {
    let target = GwConnectTarget {
        gw_endpoint: gateway.endpoint,
        gw_user: gateway.username,
        gw_pass: gateway.password,
        smart_card: None,
        server: server.to_owned(),
    };
    let (client, _) = GwClient::connect_with_port_and_certificate_validation(
        &target,
        super::CLIENT_NAME,
        port,
        CertificateValidation::Strict,
        None,
    )
    .await
    .map_err(|e| DesktopError::Io(std::io::Error::other(e.to_string())))?;
    Ok(Box::new(client))
}
