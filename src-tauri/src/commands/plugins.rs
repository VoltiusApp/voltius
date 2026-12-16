use crate::storage::config::config_dir;
use serde::Serialize;
use std::io::{Read, Seek};
use std::path::PathBuf;

include!(concat!(env!("OUT_DIR"), "/seeded_plugins.rs"));

/// Charset guard for a `<id>` path component under `plugins/`.
///
/// Deliberately WIDER than the manifest-id rule the TS layer enforces
/// (`src/plugins/pluginId.ts`): this one also has to admit the reserved `__meta__`
/// directory — the installed-plugin list, marketplace sources and seeded tombstones
/// all reach these commands with `id: "__meta__"` — which the TS rule rejects
/// precisely so no plugin can claim it. Both layers reject separators and traversal.
///
/// `\` matters here even though the old guard omitted it: it is a path separator on
/// Windows, so `a\..\..\evil` escaped the plugins directory there.
pub(crate) fn validate_id(id: &str) -> Result<(), String> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && id != "."
        && id != ".."
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-');
    if ok {
        Ok(())
    } else {
        Err("invalid path component".to_string())
    }
}

/// Same rule for the `<filename>` component. Every caller passes a static name
/// (`manifest.json`, `index.js`, `voltius.css`, the `__meta__` json files).
fn validate_filename(filename: &str) -> Result<(), String> {
    validate_id(filename)
}

fn plugins_dir() -> PathBuf {
    let dir = config_dir().join("plugins");
    std::fs::create_dir_all(&dir).ok();
    dir
}

/// List installed plugin IDs (subdirectories of `$APP_DATA/plugins/`)
#[tauri::command]
pub fn plugins_list_installed() -> Result<Vec<String>, String> {
    let dir = plugins_dir();
    let entries = std::fs::read_dir(&dir).map_err(|e| e.to_string())?;
    let mut ids = Vec::new();
    for entry in entries.flatten() {
        if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            if let Some(name) = entry.file_name().to_str() {
                ids.push(name.to_string());
            }
        }
    }
    // read_dir order is filesystem-dependent (ext4 hashes it) and changes after any
    // uninstall/reinstall. Callers load plugins in this order, so leaving it unsorted
    // makes every order-sensitive downstream surface non-deterministic.
    ids.sort();
    Ok(ids)
}

/// Read a file from `$APP_DATA/plugins/<id>/<filename>`
#[tauri::command]
pub fn plugin_read_file(id: String, filename: String) -> Result<String, String> {
    // Prevent path traversal
    validate_id(&id)?;
    validate_filename(&filename)?;
    let path = plugins_dir().join(&id).join(&filename);
    std::fs::read_to_string(path).map_err(|e| e.to_string())
}

/// Write a file into `$APP_DATA/plugins/<id>/<filename>`
#[tauri::command]
pub fn plugin_write_file(id: String, filename: String, content: String) -> Result<(), String> {
    validate_id(&id)?;
    validate_filename(&filename)?;
    let dir = plugins_dir().join(&id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(&filename), content).map_err(|e| e.to_string())
}

/// Delete `$APP_DATA/plugins/<id>/` and all contents
#[tauri::command]
pub fn plugin_delete(id: String) -> Result<(), String> {
    validate_id(&id)?;
    let path = plugins_dir().join(&id);
    if path.exists() {
        std::fs::remove_dir_all(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Fetch a URL from the Rust backend (bypasses webview CORS restrictions)
#[tauri::command]
pub async fn plugin_fetch_url(url: String) -> Result<String, String> {
    fetch_text(&url).await
}

pub async fn fetch_text(url: &str) -> Result<String, String> {
    let client = crate::commands::http::client_builder()
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client.get(url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    resp.text().await.map_err(|e| e.to_string())
}

/// Return the absolute path to `$APP_DATA/plugins/<id>/<filename>` as a string
/// (used by the frontend to build a `convertFileSrc` URL)
#[tauri::command]
pub fn plugin_resolve_path(id: String, filename: String) -> Result<String, String> {
    validate_id(&id)?;
    validate_filename(&filename)?;
    let path = plugins_dir().join(&id).join(&filename);
    path.to_str()
        .map(|s| s.to_string())
        .ok_or_else(|| "non-UTF-8 path".to_string())
}

const MAX_BUNDLE_FILE_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginBundle {
    manifest: String,
    index_js: String,
    css: Option<String>,
}

/// Read a plugin `.zip` the user picked: its files sit at the root, or inside one top-level folder.
#[tauri::command]
pub fn plugin_read_bundle(path: String) -> Result<PluginBundle, String> {
    read_bundle(std::fs::File::open(path).map_err(|e| e.to_string())?)
}

fn read_bundle<R: Read + Seek>(reader: R) -> Result<PluginBundle, String> {
    let mut archive = zip::ZipArchive::new(reader).map_err(|e| e.to_string())?;
    let names: Vec<String> = archive
        .file_names()
        .map(|name| name.map(|n| n.into_owned()))
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    let prefix = bundle_prefix(&names)?;
    let mut read = |name: &str| -> Result<Option<String>, String> {
        let entry = match archive.by_name(&format!("{prefix}{name}")) {
            Ok(entry) => entry,
            Err(zip::result::ZipError::FileNotFound) => return Ok(None),
            Err(e) => return Err(e.to_string()),
        };
        let mut text = String::new();
        entry
            .take(MAX_BUNDLE_FILE_BYTES + 1)
            .read_to_string(&mut text)
            .map_err(|e| format!("{name}: {e}"))?;
        if text.len() as u64 > MAX_BUNDLE_FILE_BYTES {
            return Err(format!("{name} is larger than 16 MiB"));
        }
        Ok(Some(text))
    };
    Ok(PluginBundle {
        manifest: read("manifest.json")?.ok_or("manifest.json is missing")?,
        index_js: read("index.js")?.ok_or("index.js is missing")?,
        css: read("voltius.css")?,
    })
}

fn bundle_prefix(names: &[String]) -> Result<String, String> {
    let mut nested = Vec::new();
    for name in names {
        if name == "manifest.json" {
            return Ok(String::new());
        }
        if let Some(dir) = name.strip_suffix("/manifest.json") {
            if !dir.contains('/') && dir != "__MACOSX" {
                nested.push(format!("{dir}/"));
            }
        }
    }
    match nested.as_slice() {
        [one] => Ok(one.clone()),
        [] => Err("manifest.json is missing".to_string()),
        _ => Err("the archive holds more than one plugin".to_string()),
    }
}

/// List seeded (shipped-with-the-app) plugin IDs.
#[tauri::command]
pub fn plugins_list_seeded() -> Result<Vec<String>, String> {
    // Callers load plugins in this order, so it must not depend on table layout.
    let mut ids: Vec<String> = SEEDED_PLUGINS
        .iter()
        .map(|(id, _)| id.to_string())
        .collect();
    ids.sort();
    Ok(ids)
}

pub(crate) fn seeded_manifests() -> impl Iterator<Item = &'static str> {
    SEEDED_PLUGINS.iter().filter_map(|(_, files)| {
        files
            .iter()
            .find(|(name, _)| *name == "manifest.json")
            .map(|(_, text)| *text)
    })
}

/// Read an embedded seeded artifact. No path is constructed, so the id guards are
/// belt-and-braces here; they are kept so a bad id reports the same error as before.
#[tauri::command]
pub fn plugin_seeded_read(id: String, filename: String) -> Result<String, String> {
    validate_id(&id)?;
    validate_filename(&filename)?;
    SEEDED_PLUGINS
        .iter()
        .find(|(plugin_id, _)| *plugin_id == id)
        .and_then(|(_, files)| files.iter().find(|(name, _)| *name == filename))
        .map(|(_, contents)| contents.to_string())
        .ok_or_else(|| format!("seeded plugin file not found: {id}/{filename}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn zip_of(files: &[(&str, &str)]) -> std::io::Cursor<Vec<u8>> {
        use std::io::Write;
        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default();
        for (name, body) in files {
            writer.start_file(*name, options).unwrap();
            writer.write_all(body.as_bytes()).unwrap();
        }
        writer.finish().unwrap()
    }

    fn rejected(files: &[(&str, &str)]) -> String {
        read_bundle(zip_of(files)).unwrap_err()
    }

    #[test]
    fn reads_a_bundle_from_the_archive_root() {
        let bundle = read_bundle(zip_of(&[
            ("manifest.json", "{}"),
            ("index.js", "js"),
            ("voltius.css", "css"),
        ]))
        .unwrap();
        assert_eq!(bundle.manifest, "{}");
        assert_eq!(bundle.index_js, "js");
        assert_eq!(bundle.css.as_deref(), Some("css"));
    }

    #[test]
    fn reads_a_bundle_wrapped_in_one_folder_and_ignores_macos_metadata() {
        let bundle = read_bundle(zip_of(&[
            ("my-theme/manifest.json", "{}"),
            ("my-theme/index.js", "js"),
            ("__MACOSX/manifest.json", "junk"),
            ("__MACOSX/my-theme/._manifest.json", "junk"),
        ]))
        .unwrap();
        assert_eq!(bundle.index_js, "js");
        assert_eq!(bundle.css, None);
    }

    #[test]
    fn rejects_archives_that_are_not_one_plugin() {
        let missing_js = rejected(&[("manifest.json", "{}")]);
        assert!(missing_js.contains("index.js"), "{missing_js}");
        let deep = rejected(&[("a/b/manifest.json", "{}"), ("a/b/index.js", "js")]);
        assert!(deep.contains("manifest.json"), "{deep}");
        let two = rejected(&[
            ("a/manifest.json", "{}"),
            ("a/index.js", "js"),
            ("b/manifest.json", "{}"),
            ("b/index.js", "js"),
        ]);
        assert!(two.contains("more than one"), "{two}");
        assert!(read_bundle(std::io::Cursor::new(b"not a zip".to_vec())).is_err());
    }

    #[test]
    fn accepts_real_plugin_ids_and_the_reserved_meta_dir() {
        for id in [
            "plugin-docker",
            "plugin-ssh-config",
            "acme.theme",
            "my_plugin",
            // The installed-plugin list, marketplace sources and seeded tombstones all
            // arrive here under this id. Rejecting it would break sync and the
            // installed-plugin list, not just a hostile plugin.
            "__meta__",
        ] {
            assert!(validate_id(id).is_ok(), "should accept {id:?}");
        }
    }

    #[test]
    fn accepts_the_filenames_callers_actually_use() {
        for name in [
            "manifest.json",
            "index.js",
            "voltius.css",
            "installed-plugins.json",
            "removed-seeded.json",
        ] {
            assert!(validate_filename(name).is_ok(), "should accept {name:?}");
        }
    }

    #[test]
    fn rejects_traversal_and_separators() {
        for id in [
            "..",
            ".",
            "",
            "../evil",
            "a/b",
            // Windows separator — the previous guard checked only '/', so this escaped
            // the plugins directory there.
            "a\\..\\..\\evil",
            "a\\b",
            "foo:x",
            "a b",
            "nul\0byte",
        ] {
            assert!(validate_id(id).is_err(), "should reject {id:?}");
        }
    }

    #[test]
    fn rejects_an_over_long_id() {
        assert!(validate_id(&"a".repeat(64)).is_ok());
        assert!(validate_id(&"a".repeat(65)).is_err());
    }

    #[test]
    fn embeds_exactly_the_seven_first_party_plugin_folders() {
        let mut ids: Vec<&str> = SEEDED_PLUGINS.iter().map(|(id, _)| *id).collect();
        ids.sort();
        assert_eq!(
            ids,
            vec![
                "docker",
                "flat-ui",
                "gist-sync",
                "kubernetes",
                "monitoring",
                "process-manager",
                "proxmox"
            ]
        );
    }

    #[test]
    fn lists_the_seeded_ids_sorted() {
        assert_eq!(
            plugins_list_seeded().unwrap(),
            vec![
                "docker",
                "flat-ui",
                "gist-sync",
                "kubernetes",
                "monitoring",
                "process-manager",
                "proxmox"
            ]
        );
    }

    #[test]
    fn every_seeded_plugin_has_a_non_empty_manifest_and_bundle() {
        for id in plugins_list_seeded().unwrap() {
            for filename in ["manifest.json", "index.js"] {
                let text = plugin_seeded_read(id.clone(), filename.to_string())
                    .unwrap_or_else(|e| panic!("{id}/{filename}: {e}"));
                assert!(!text.trim().is_empty(), "{id}/{filename} is empty");
            }
        }
    }

    #[test]
    fn every_seeded_manifest_parses_and_declares_an_id() {
        for id in plugins_list_seeded().unwrap() {
            let text = plugin_seeded_read(id.clone(), "manifest.json".to_string()).unwrap();
            let value: serde_json::Value =
                serde_json::from_str(&text).unwrap_or_else(|e| panic!("{id}: {e}"));
            assert!(
                value.get("id").and_then(|v| v.as_str()).is_some(),
                "{id}: manifest has no string id"
            );
        }
    }

    #[test]
    fn only_the_plugins_that_have_a_stylesheet_ship_one() {
        for id in ["monitoring", "flat-ui"] {
            assert!(
                plugin_seeded_read(id.to_string(), "voltius.css".to_string()).is_ok(),
                "{id}"
            );
        }
        assert!(plugin_seeded_read("proxmox".to_string(), "voltius.css".to_string()).is_err());
    }

    #[test]
    fn rejects_unknown_and_hostile_lookups() {
        assert!(plugin_seeded_read("nope".to_string(), "index.js".to_string()).is_err());
        assert!(plugin_seeded_read("docker".to_string(), "nope.js".to_string()).is_err());
        assert!(plugin_seeded_read("../evil".to_string(), "index.js".to_string()).is_err());
    }
}
