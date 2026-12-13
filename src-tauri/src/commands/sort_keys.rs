use crate::commands::vault_object::{stamp_named, VaultObject};
use crate::error::AppError;
use crate::storage::config::{
    load_connections, load_folders, load_identities, load_keys, load_port_forwarding_rules,
    load_snippet_folders, load_snippets, save_connections, save_folders, save_identities,
    save_keys, save_port_forwarding_rules, save_snippet_folders, save_snippets,
};
use chrono::Utc;
use serde::Deserialize;
use std::collections::HashMap;

const MAX_KEY_LEN: usize = 256;

#[derive(Deserialize)]
pub struct SortKeyEntry {
    pub id: String,
    pub sort_key: Option<String>,
}

// A trailing '0' is the zero digit of the key alphabet, so no key can sort below it.
fn validate_key(key: &str) -> Result<(), AppError> {
    let well_formed = !key.is_empty()
        && key.len() <= MAX_KEY_LEN
        && key.chars().all(|c| c.is_ascii_alphanumeric())
        && !key.ends_with('0');
    if well_formed {
        Ok(())
    } else {
        Err(format!("Invalid sort key: {key:?}").into())
    }
}

fn set_sort_keys<T: VaultObject>(
    items: &mut [T],
    entries: &[SortKeyEntry],
    now: &str,
) -> Result<(), AppError> {
    let keys: HashMap<&str, &Option<String>> = entries
        .iter()
        .map(|e| (e.id.as_str(), &e.sort_key))
        .collect();
    let ids: Vec<String> = entries.iter().map(|e| e.id.clone()).collect();
    stamp_named(items, &ids, "sort_key", now, |item, _| {
        if let Some(key) = keys.get(item.id()) {
            *item.sort_key_mut() = (*key).clone();
        }
    })
}

#[tauri::command]
pub fn vault_set_sort_keys(
    object_type: String,
    entries: Vec<SortKeyEntry>,
) -> Result<(), AppError> {
    for key in entries.iter().filter_map(|e| e.sort_key.as_deref()) {
        validate_key(key)?;
    }
    let now = Utc::now().to_rfc3339();
    macro_rules! apply {
        ($load:ident, $save:ident) => {{
            let mut items = $load()?;
            set_sort_keys(&mut items, &entries, &now)?;
            Ok($save(&items)?)
        }};
    }
    match object_type.as_str() {
        "connection" => apply!(load_connections, save_connections),
        "identity" => apply!(load_identities, save_identities),
        "key" => apply!(load_keys, save_keys),
        "folder" => apply!(load_folders, save_folders),
        "snippet" => apply!(load_snippets, save_snippets),
        "snippet_folder" => apply!(load_snippet_folders, save_snippet_folders),
        "port_forwarding_rule" => apply!(load_port_forwarding_rules, save_port_forwarding_rules),
        _ => Err(format!("Unknown object type: {}", object_type).into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::config::Folder;

    const NOW: &str = "2026-03-01T00:00:00Z";

    fn folder(id: &str) -> Folder {
        Folder {
            id: id.to_string(),
            name: id.to_string(),
            created_at: "2026-01-01T00:00:00Z".to_string(),
            parent_folder_id: None,
            object_type: "connection".to_string(),
            vault_id: "personal".to_string(),
            pinned: None,
            color: None,
            icon: None,
            updated_at: "2026-01-01T00:00:00Z".to_string(),
            deleted_at: None,
            clocks: HashMap::new(),
            sort_key: None,
        }
    }

    fn entry(id: &str, key: Option<&str>) -> SortKeyEntry {
        SortKeyEntry {
            id: id.to_string(),
            sort_key: key.map(str::to_string),
        }
    }

    #[test]
    fn set_sort_keys_writes_and_clears() {
        let mut items = vec![folder("a"), folder("b")];
        set_sort_keys(&mut items, &[entry("a", Some("V"))], NOW).unwrap();
        assert_eq!(items[0].sort_key.as_deref(), Some("V"));
        assert_eq!(items[0].clocks.get("sort_key").unwrap(), NOW);
        assert_eq!(items[0].updated_at, NOW);
        assert_eq!(items[1].sort_key, None);
        assert!(items[1].clocks.is_empty());
        assert_eq!(items[1].updated_at, "2026-01-01T00:00:00Z");

        set_sort_keys(&mut items, &[entry("a", None)], "2026-04-01T00:00:00Z").unwrap();
        assert_eq!(items[0].sort_key, None);
        assert_eq!(
            items[0].clocks.get("sort_key").unwrap(),
            "2026-04-01T00:00:00Z"
        );
    }

    #[test]
    fn set_sort_keys_ignores_unknown_ids() {
        let mut items = vec![folder("a")];
        set_sort_keys(&mut items, &[entry("zz", Some("V"))], NOW).unwrap();
        assert_eq!(items[0].sort_key, None);
        assert!(items[0].clocks.is_empty());
    }

    #[test]
    fn a_key_over_256_chars_is_refused() {
        assert!(validate_key(&"V".repeat(256)).is_ok());
        assert!(validate_key(&"V".repeat(257)).is_err());
    }

    #[test]
    fn an_empty_key_is_refused() {
        assert!(validate_key("").is_err());
    }

    #[test]
    fn a_key_outside_the_alphabet_is_refused() {
        assert!(validate_key("a-b").is_err());
    }

    #[test]
    fn a_key_ending_in_zero_is_refused() {
        assert!(validate_key("10").is_err());
        assert!(validate_key("01").is_ok());
    }
}
