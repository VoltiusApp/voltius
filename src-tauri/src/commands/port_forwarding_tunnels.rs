use crate::error::AppError;
use crate::port_forward::{
    ActiveTunnel, DetectPolicy, DetectedPortsMode, PfSessionState, PortForwardManager, TunnelOrigin,
};
use crate::ssh::session::{SessionHandle, SessionManager};
use crate::storage::config::TunnelType;

#[tauri::command]
pub async fn pf_get_state(
    pf: tauri::State<'_, PortForwardManager>,
    session_id: String,
) -> Result<PfSessionState, String> {
    Ok(pf.get_session_state(&session_id).await)
}

#[tauri::command]
pub async fn pf_tunnel_list(
    pf: tauri::State<'_, PortForwardManager>,
    session_id: String,
) -> Result<Vec<ActiveTunnel>, String> {
    Ok(pf.list_tunnels(&session_id).await)
}

#[tauri::command]
pub async fn pf_tunnel_open(
    state: tauri::State<'_, SessionManager>,
    pf: tauri::State<'_, PortForwardManager>,
    session_id: String,
    local_port: u16,
    remote_port: Option<u16>,
    remote_host: Option<String>,
    tunnel_type: Option<TunnelType>,
    bind_host: Option<String>,
    target_host: Option<String>,
    rule_id: Option<String>,
    rule_name: Option<String>,
) -> Result<ActiveTunnel, AppError> {
    let handle = state.get_session_handle(&session_id).await?;

    let origin = match rule_id {
        Some(rid) => TunnelOrigin::Rule {
            rule_id: rid,
            rule_name: rule_name.unwrap_or_default(),
        },
        None => TunnelOrigin::AdHoc,
    };

    let bh = bind_host.unwrap_or_else(|| "127.0.0.1".to_string());
    match tunnel_type.unwrap_or(TunnelType::Local) {
        TunnelType::Local => {
            let host = remote_host.unwrap_or_else(|| "127.0.0.1".to_string());
            let rport =
                crate::port_forward::tunnel::target_port(&host, remote_port.unwrap_or(local_port));
            pf.open_local_tunnel(&session_id, handle, bh, local_port, rport, host, origin)
                .await
                .map_err(AppError::from)
        }
        TunnelType::Remote => {
            let routes = state
                .get_remote_routes(&session_id)
                .await
                .map_err(|e| e.to_string())?;
            let th = target_host.unwrap_or_else(|| "127.0.0.1".to_string());
            let rport = remote_port.unwrap_or(local_port);
            pf.open_remote_tunnel(
                &session_id,
                handle,
                routes,
                bh,
                rport,
                th,
                local_port,
                origin,
            )
            .await
            .map_err(AppError::from)
        }
        TunnelType::Dynamic => pf
            .open_dynamic_tunnel(&session_id, handle, bh, local_port, origin)
            .await
            .map_err(AppError::from),
    }
}

#[tauri::command]
pub async fn pf_tunnel_close(
    pf: tauri::State<'_, PortForwardManager>,
    session_id: String,
    tunnel_id: String,
) -> Result<(), String> {
    pf.close_tunnel(&session_id, &tunnel_id).await
}

/// Forward a detected port, or re-open a suppressed one.
#[tauri::command]
pub async fn pf_forward_detected(
    state: tauri::State<'_, SessionManager>,
    pf: tauri::State<'_, PortForwardManager>,
    session_id: String,
    port: u16,
) -> Result<ActiveTunnel, AppError> {
    let handle = state.get_session_handle(&session_id).await?;
    pf.forward_detected_port(&session_id, handle, port)
        .await
        .map_err(AppError::from)
}

/// Detection runs on the connection backing the host's forwards, whichever terminal asks.
async fn detecting_session(
    state: &SessionManager,
    pf: &PortForwardManager,
    session_id: &str,
) -> Result<(String, SessionHandle), String> {
    let owner = pf.owner_of(session_id).await;
    if let Ok(handle) = state.get_session_handle(&owner).await {
        return Ok((owner, handle));
    }
    let handle = state.get_session_handle(session_id).await?;
    Ok((session_id.to_string(), handle))
}

pub(crate) async fn apply_detect_policy(
    state: &SessionManager,
    pf: &PortForwardManager,
    session_id: &str,
    policy: DetectPolicy,
) -> Result<(), String> {
    let (owner, handle) = detecting_session(state, pf, session_id).await?;
    pf.set_detect_policy(&owner, policy, handle).await;
    Ok(())
}

/// Brings a connected host in line with changed settings.
#[tauri::command]
pub async fn pf_set_detect_policy(
    state: tauri::State<'_, SessionManager>,
    pf: tauri::State<'_, PortForwardManager>,
    session_id: String,
    detected_ports: DetectedPortsMode,
    forward_ports: Vec<(u16, u16)>,
) -> Result<(), String> {
    let policy = DetectPolicy::new(detected_ports, forward_ports);
    apply_detect_policy(&state, &pf, &session_id, policy).await
}

#[tauri::command]
pub async fn pf_set_paused(
    state: tauri::State<'_, SessionManager>,
    pf: tauri::State<'_, PortForwardManager>,
    session_id: String,
    paused: bool,
) -> Result<(), String> {
    let (owner, handle) = detecting_session(&state, &pf, &session_id).await?;
    pf.set_paused(&owner, paused, handle).await;
    Ok(())
}

/// Forwards every detected port from now on, ending a pause.
#[tauri::command]
pub async fn pf_forward_all(
    state: tauri::State<'_, SessionManager>,
    pf: tauri::State<'_, PortForwardManager>,
    session_id: String,
) -> Result<(), String> {
    apply_detect_policy(&state, &pf, &session_id, DetectedPortsMode::Auto.into()).await?;
    pf_set_paused(state, pf, session_id, false).await
}
