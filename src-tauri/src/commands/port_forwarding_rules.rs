use crate::commands::crdt::{is_alive, max_clock};
#[cfg(test)]
use crate::commands::vault_object::vault_build_tests;
use crate::commands::vault_object::{
    find_mut, finish_update, impl_vault_object, initial_clocks, merge_fields, requested_vault,
    retarget_vault, vault_object_commands,
};
use crate::error::AppError;
use crate::storage::config::{
    load_port_forwarding_rules, save_port_forwarding_rules, PortForwardingRule,
    PortForwardingRuleFormData,
};
use crate::vault_auth::check_vault_write;
use chrono::Utc;

impl_vault_object!(PortForwardingRule, "Rule");

/// The fields whose edits are stamped and synced.
const CLOCK_FIELDS: &[&str] = &[
    "name",
    "local_port",
    "remote_port",
    "remote_host",
    "tunnel_type",
    "bind_host",
    "target_host",
    "description",
    "connection_ids",
    "folder_id",
    "vault_id",
    "sort_key",
];

vault_object_commands!(
    PortForwardingRule,
    PortForwardingRuleFormData,
    build_pf_rule,
    load_port_forwarding_rules,
    save_port_forwarding_rules,
    list = pf_rule_list,
    create = pf_rule_create,
    adopt = pf_rule_adopt,
    adopt_doc = "The id must survive because sync preferences and undo entries key on it.",
    delete = pf_rule_delete,
);

fn socket_port(data: &PortForwardingRuleFormData) -> u16 {
    if matches!(data.tunnel_type, crate::storage::config::TunnelType::Local) {
        crate::port_forward::tunnel::target_port(&data.remote_host, data.remote_port)
    } else {
        data.remote_port
    }
}

fn build_pf_rule(
    id: String,
    data: PortForwardingRuleFormData,
    now: &str,
    created_at: Option<String>,
) -> PortForwardingRule {
    let remote_port = socket_port(&data);
    PortForwardingRule {
        id,
        name: data.name,
        local_port: data.local_port,
        remote_port,
        remote_host: data.remote_host,
        tunnel_type: data.tunnel_type,
        bind_host: data.bind_host,
        target_host: data.target_host,
        description: data.description,
        connection_ids: data.connection_ids,
        folder_id: data.folder_id,
        vault_id: requested_vault(&data.vault_id)[0].clone(),
        created_at: created_at.unwrap_or_else(|| now.to_string()),
        updated_at: now.to_string(),
        deleted_at: None,
        clocks: initial_clocks(CLOCK_FIELDS, now),
        sort_key: None,
    }
}

#[tauri::command]
pub fn pf_rule_update(
    id: String,
    data: PortForwardingRuleFormData,
) -> Result<PortForwardingRule, AppError> {
    let mut rules = load_port_forwarding_rules()?;
    let rule = find_mut(&mut rules, &id)?;
    let now = Utc::now().to_rfc3339();
    let effective = retarget_vault(rule, &data.vault_id, &now);
    check_vault_write(std::slice::from_ref(&effective))?;
    let data = PortForwardingRuleFormData {
        remote_port: socket_port(&data),
        ..data
    };

    merge_fields!(
        rule,
        data,
        &now,
        name,
        local_port,
        remote_port,
        remote_host,
        tunnel_type,
        bind_host,
        target_host,
        description,
        connection_ids,
        folder_id,
    );
    rule.vault_id = effective;
    finish_update(rule, &now);
    let updated = rule.clone();
    save_port_forwarding_rules(&rules)?;
    Ok(updated)
}

#[tauri::command]
pub fn pf_rule_duplicate(id: String) -> Result<PortForwardingRule, AppError> {
    let rules = load_port_forwarding_rules()?;
    let source = rules
        .iter()
        .find(|r| r.id == id && is_alive(&r.deleted_at, &r.updated_at))
        .ok_or_else(|| format!("Rule {} not found", id))?;

    let data = PortForwardingRuleFormData {
        name: format!("{} (copy)", source.name),
        local_port: source.local_port,
        remote_port: source.remote_port,
        remote_host: source.remote_host.clone(),
        tunnel_type: source.tunnel_type,
        bind_host: source.bind_host.clone(),
        target_host: source.target_host.clone(),
        description: source.description.clone(),
        connection_ids: source.connection_ids.clone(),
        folder_id: source.folder_id.clone(),
        vault_id: Some(source.vault_id.clone()),
    };
    pf_rule_create(data)
}

#[tauri::command]
pub fn pf_rule_move_folder(id: String, folder_id: Option<String>) -> Result<(), String> {
    let mut rules = load_port_forwarding_rules()?;
    let now = Utc::now().to_rfc3339();
    let rule = find_mut(&mut rules, &id)?;
    rule.folder_id = folder_id;
    rule.clocks.insert("folder_id".to_string(), now.clone());
    rule.updated_at = max_clock(&rule.clocks, &now);
    save_port_forwarding_rules(&rules)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::config::TunnelType;

    fn form() -> PortForwardingRuleFormData {
        PortForwardingRuleFormData {
            name: "tunnel".into(),
            local_port: 8080,
            remote_port: 80,
            remote_host: "10.0.0.1".into(),
            tunnel_type: TunnelType::Local,
            bind_host: "127.0.0.1".into(),
            target_host: "127.0.0.1".into(),
            description: Some("d".into()),
            connection_ids: vec!["c-1".into()],
            folder_id: Some("folder-1".into()),
            vault_id: None,
        }
    }

    vault_build_tests!(
        build_pf_rule,
        form,
        "r-1",
        [
            "bind_host",
            "connection_ids",
            "description",
            "folder_id",
            "local_port",
            "name",
            "remote_host",
            "remote_port",
            "sort_key",
            "target_host",
            "tunnel_type",
            "vault_id",
        ],
    );

    #[test]
    fn a_local_rule_to_a_socket_path_keeps_no_port() {
        let socket = PortForwardingRuleFormData {
            remote_host: "/var/run/docker.sock".into(),
            ..form()
        };
        assert_eq!(socket_port(&socket), 0);
        assert_eq!(build_pf_rule("r".into(), socket, "t", None).remote_port, 0);
        assert_eq!(build_pf_rule("r".into(), form(), "t", None).remote_port, 80);
        let remote = PortForwardingRuleFormData {
            tunnel_type: TunnelType::Remote,
            remote_host: "/var/run/docker.sock".into(),
            ..form()
        };
        assert_eq!(socket_port(&remote), 80);
    }
}
