use crate::commands::crypto::cbc_decrypt;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::path::{Path, PathBuf};

const PROFILE_EXTENSION: &str = "remmina";
const PREF_FILE: &str = "remmina.pref";
const FLATPAK_ROOT: &str = ".var/app/org.remmina.Remmina";

#[derive(Serialize)]
pub struct RemminaProfile {
    pub text: String,
    pub password: Option<String>,
}

// Remmina encrypts with 3DES-EDE CBC: key = secret[..24], IV = secret[24..32], plaintext NUL-padded.
fn decrypt_password(secret: &[u8], encrypted: &str) -> Option<String> {
    let data = STANDARD.decode(encrypted.trim()).ok()?;
    let plain = cbc_decrypt::<des::TdesEde3>(secret.get(..24)?, secret.get(24..32)?, &data)?;
    let end = plain.iter().position(|&b| b == 0).unwrap_or(plain.len());
    // 3DES-CBC has no integrity check: only Remmina's zero padding tells a wrong secret apart.
    if plain.len() - end > 8 || plain[end..].iter().any(|&b| b != 0) {
        return None;
    }
    String::from_utf8(plain[..end].to_vec())
        .ok()
        .filter(|p| !p.is_empty())
}

fn ini_value<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    text.lines().find_map(|l| {
        let (k, v) = l.split_once('=')?;
        (k.trim() == key).then_some(v.trim())
    })
}

fn read_secret(pref: &Path) -> Option<Vec<u8>> {
    let text = std::fs::read_to_string(pref).ok()?;
    STANDARD.decode(ini_value(&text, "secret")?).ok()
}

fn read_profiles(dir: &Path, secret: Option<&[u8]>) -> Vec<RemminaProfile> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut paths: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == PROFILE_EXTENSION))
        .collect();
    paths.sort();
    paths
        .into_iter()
        .filter_map(|path| {
            let text = String::from_utf8_lossy(&std::fs::read(path).ok()?).into_owned();
            let password = secret
                .zip(ini_value(&text, "password"))
                .and_then(|(s, p)| decrypt_password(s, p));
            Some(RemminaProfile { text, password })
        })
        .collect()
}

/// Profile folders paired with the `remmina.pref` holding their secret.
fn default_locations() -> Vec<(PathBuf, PathBuf)> {
    let mut out = Vec::new();
    if let (Some(data), Some(config)) = (dirs::data_dir(), dirs::config_dir()) {
        out.push((data.join("remmina"), config.join("remmina").join(PREF_FILE)));
    }
    if let Some(home) = dirs::home_dir() {
        let legacy = home.join(".remmina");
        out.push((legacy.clone(), legacy.join(PREF_FILE)));
        let flatpak = home.join(FLATPAK_ROOT);
        out.push((
            flatpak.join("data/remmina"),
            flatpak.join("config/remmina").join(PREF_FILE),
        ));
    }
    out
}

fn read_location(dir: &Path, prefs: impl IntoIterator<Item = PathBuf>) -> Vec<RemminaProfile> {
    let secret = prefs.into_iter().find_map(|p| read_secret(&p));
    read_profiles(dir, secret.as_deref())
}

#[tauri::command]
pub async fn remmina_read_profiles(dir: Option<String>) -> Result<Vec<RemminaProfile>, String> {
    let locations = default_locations();
    let profiles: Vec<RemminaProfile> = match &dir {
        Some(dir) => {
            let dir = Path::new(dir);
            let prefs = std::iter::once(dir.join(PREF_FILE))
                .chain(locations.iter().map(|(_, pref)| pref.clone()));
            read_location(dir, prefs)
        }
        None => locations
            .iter()
            .flat_map(|(dir, pref)| read_location(dir, [pref.clone()]))
            .collect(),
    };
    if !profiles.is_empty() {
        return Ok(profiles);
    }
    let looked_in: Vec<String> = match dir {
        Some(dir) => vec![dir],
        None => locations
            .iter()
            .map(|(d, _)| d.display().to_string())
            .collect(),
    };
    Err(format!(
        "No Remmina profiles found. Looked in:\n  {}",
        looked_in.join("\n  ")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use cbc::cipher::{block_padding::NoPadding, BlockModeEncrypt, KeyIvInit};

    const SECRET: [u8; 32] = *b"0123456789abcdefghijklmnopqrstuv";

    fn encrypt(secret: &[u8], password: &str) -> String {
        let mut buf = password.as_bytes().to_vec();
        buf.resize((buf.len() / 8 + 1) * 8, 0);
        let len = buf.len();
        let cipher =
            cbc::Encryptor::<des::TdesEde3>::new_from_slices(&secret[..24], &secret[24..32])
                .unwrap();
        STANDARD.encode(cipher.encrypt_padded::<NoPadding>(&mut buf, len).unwrap())
    }

    #[test]
    fn decrypts_a_password_encrypted_like_remmina() {
        for password in ["Hunter2-é€", "exactly8", ""] {
            let encrypted = encrypt(&SECRET, password);
            let expected = (!password.is_empty()).then(|| password.to_string());
            assert_eq!(
                decrypt_password(&SECRET, &encrypted),
                expected,
                "{password}"
            );
        }
    }

    #[test]
    fn rejects_keyring_markers_and_short_secrets() {
        assert_eq!(decrypt_password(&SECRET, "."), None);
        assert_eq!(decrypt_password(&SECRET, ""), None);
        assert_eq!(
            decrypt_password(&SECRET[..16], &encrypt(&SECRET, "pw")),
            None
        );
    }

    #[test]
    fn finds_ini_values_by_exact_key() {
        let text = "[remmina]\nssh_tunnel_password=x\npassword = abc \n";
        assert_eq!(ini_value(text, "password"), Some("abc"));
        assert_eq!(ini_value(text, "secret"), None);
    }

    #[test]
    #[allow(clippy::disallowed_methods)]
    fn reads_profiles_with_their_passwords() {
        let root =
            std::env::temp_dir().join(format!("voltius-remmina-test-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            root.join(PREF_FILE),
            format!("[remmina_pref]\nsecret={}\n", STANDARD.encode(SECRET)),
        )
        .unwrap();
        std::fs::write(
            root.join("b.remmina"),
            format!(
                "[remmina]\nprotocol=RDP\npassword={}\n",
                encrypt(&SECRET, "pw")
            ),
        )
        .unwrap();
        std::fs::write(
            root.join("a.remmina"),
            "[remmina]\nprotocol=VNC\npassword=.\n",
        )
        .unwrap();
        std::fs::write(root.join("notes.txt"), "ignored").unwrap();
        let profiles = read_location(&root, [root.join(PREF_FILE)]);
        std::fs::remove_dir_all(&root).unwrap();
        assert_eq!(profiles.len(), 2);
        assert_eq!(profiles[0].password, None);
        assert_eq!(profiles[1].password.as_deref(), Some("pw"));
    }
}
