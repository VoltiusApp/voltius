use std::path::{Path, PathBuf};

const SITES_FILE: &str = "sitemanager.xml";

fn candidates(home: &Path, config: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(config) = config {
        dirs.push(config.join("FileZilla"));
        dirs.push(config.join("filezilla"));
    }
    // macOS too: FileZilla does not use Application Support there.
    dirs.push(home.join(".config/filezilla"));
    dirs.push(home.join(".filezilla"));
    dirs.push(home.join(".var/app/org.filezillaproject.Filezilla/config/filezilla"));
    dirs.dedup();
    dirs.into_iter().map(|d| d.join(SITES_FILE)).collect()
}

fn read_first(paths: &[PathBuf]) -> Result<String, String> {
    let Some(path) = paths.iter().find(|p| p.is_file()) else {
        let looked_in: Vec<String> = paths.iter().map(|p| p.display().to_string()).collect();
        return Err(format!(
            "No FileZilla sites found. Looked in:\n  {}",
            looked_in.join("\n  ")
        ));
    };
    std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))
}

#[tauri::command]
pub async fn filezilla_sites() -> Result<String, String> {
    let home = dirs::home_dir().ok_or("cannot resolve home directory")?;
    read_first(&candidates(&home, dirs::config_dir().as_deref()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[allow(clippy::disallowed_methods)]
    fn reads_the_first_site_manager_or_names_every_place_it_looked() {
        let home =
            std::env::temp_dir().join(format!("voltius-filezilla-test-{}", std::process::id()));
        let paths = candidates(&home, None);
        let error = read_first(&paths).unwrap_err();
        assert!(paths
            .iter()
            .all(|p| error.contains(&p.display().to_string())));

        let legacy = home.join(".filezilla");
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::write(legacy.join(SITES_FILE), "<FileZilla3/>").unwrap();
        let read = read_first(&paths);
        std::fs::remove_dir_all(&home).unwrap();
        assert_eq!(read.unwrap(), "<FileZilla3/>");
    }
}
