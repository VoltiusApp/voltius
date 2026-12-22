use crate::{AsyncStream, DesktopError};
use ironrdp_mstsgu::{gateway_code_label, GwClient, GwConnectTarget, GwErrorKind, GwSspiBackend};
use ironrdp_tls::{CertificateValidation, CertificateValidationCallback};
use std::sync::Arc;

pub struct Gateway {
    pub endpoint: String,
    pub username: String,
    pub password: String,
}

/// Decides on a certificate the platform roots refused, given its DER.
pub type TrustCertificate = Arc<dyn Fn(&[u8]) -> bool + Send + Sync>;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum GatewayError {
    #[error("The RD Gateway refused the sign-in")]
    SignInRefused,
    #[error("The RD Gateway does not let this account reach {0}")]
    NotAllowed(String),
    #[error("The RD Gateway could not reach {0}")]
    Unreached(String),
    #[error("The RD Gateway connection failed: {0}")]
    Failed(String),
}

pub async fn tunnel(
    gateway: &Gateway,
    server: &str,
    port: u16,
    trust: TrustCertificate,
) -> Result<Box<dyn AsyncStream>, DesktopError> {
    let target = GwConnectTarget {
        gw_endpoint: gateway.endpoint.clone(),
        gw_user: gateway.username.clone(),
        gw_pass: gateway.password.clone(),
        smart_card: None,
        sspi_backend: GwSspiBackend::Sspi,
        send_channel_binding: true,
        server: server.to_owned(),
    };
    let callback: CertificateValidationCallback =
        Arc::new(move |der: &[u8], _: &str, _: &str| trust(der));
    let connecting = GwClient::connect_with_port_and_certificate_validation(
        &target,
        super::CLIENT_NAME,
        port,
        CertificateValidation::Strict,
        Some(callback),
    );
    let (client, _) = Box::pin(connecting)
        .await
        .map_err(|e| failure(e.kind(), e.report().to_string(), server))?;
    Ok(Box::new(client))
}

fn failure(kind: &GwErrorKind, report: String, server: &str) -> DesktopError {
    let label = match kind {
        GwErrorKind::HttpStatus(401 | 403) => Some("ERROR_ACCESS_DENIED"),
        GwErrorKind::GatewayCode(code) => gateway_code_label(*code),
        _ => None,
    };
    let failure = match label {
        Some(
            "ERROR_ACCESS_DENIED"
            | "SEC_E_LOGON_DENIED"
            | "E_PROXY_COOKIE_AUTHENTICATION_ACCESS_DENIED"
            | "E_PROXY_REAUTH_AUTHN_FAILED",
        ) => GatewayError::SignInRefused,
        Some(
            "E_PROXY_RAP_ACCESSDENIED"
            | "E_PROXY_NAP_ACCESSDENIED"
            | "E_PROXY_QUARANTINE_ACCESSDENIED",
        ) => GatewayError::NotAllowed(server.to_owned()),
        Some("E_PROXY_TS_CONNECTFAILED") => GatewayError::Unreached(server.to_owned()),
        _ => GatewayError::Failed(report),
    };
    failure.into()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gateway_error(kind: GwErrorKind) -> GatewayError {
        match failure(&kind, "report".into(), "pc.corp") {
            DesktopError::Gateway(e) => e,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn gateway_codes_become_the_failures_users_can_act_on() {
        assert_eq!(
            gateway_error(GwErrorKind::HttpStatus(401)),
            GatewayError::SignInRefused
        );
        assert_eq!(
            gateway_error(GwErrorKind::GatewayCode(0x8009_030C)),
            GatewayError::SignInRefused
        );
        assert_eq!(
            gateway_error(GwErrorKind::GatewayCode(0x8007_59DA)),
            GatewayError::NotAllowed("pc.corp".into())
        );
        assert_eq!(
            gateway_error(GwErrorKind::GatewayCode(0x59DD)),
            GatewayError::Unreached("pc.corp".into())
        );
        assert_eq!(
            gateway_error(GwErrorKind::HttpStatus(500)),
            GatewayError::Failed("report".into())
        );
    }
}
