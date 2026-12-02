//! Server connection settings shared by saved profiles and live connections, with
//! the validation both paths apply before anything reaches a driver.
use serde::{Deserialize, Serialize};

pub(super) const SERVER_ENGINES: [&str; 4] = ["postgresql", "sqlserver", "mysql", "mariadb"];
const TLS_MODES: [&str; 3] = ["verify-full", "require", "disable"];
const ENVIRONMENTS: [&str; 5] = ["", "production", "staging", "development", "test"];
const MAX_PEM: usize = 128 * 1024;
const MAX_CLIENT_KEY: usize = 64 * 1024;
pub(super) const MAX_PASSWORD: usize = 16_384;
const MAX_INIT_SQL: usize = 16 * 1024;
const MAX_NAME: usize = 128;
const MAX_DATABASE: usize = 512;

/// Where and how to reach a server. Stored in saved profiles and returned to the UI,
/// so it never holds a secret.
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Address {
    pub(super) engine: String,
    pub(super) host: String,
    pub(super) port: u16,
    pub(super) database: String,
    pub(super) user: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) ca_pem: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) tls_server_name: Option<String>,
    #[serde(default)]
    pub(super) disable_tls: bool,
    /// Only "require" is stored; the other modes are expressed by `disable_tls`, which
    /// keeps entries readable by releases that predate this field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) tls_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) connect_timeout: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) application_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) init_sql: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) default_schema: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) client_cert_pem: Option<String>,
}

fn present(value: Option<String>) -> Option<String> {
    value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
}

fn bounded(value: &Option<String>, max: usize) -> bool {
    value
        .as_ref()
        .is_none_or(|v| v.chars().count() <= max && !v.contains('\0'))
}

fn public_pem(value: &Option<String>) -> bool {
    value
        .as_ref()
        .is_none_or(|v| v.len() <= MAX_PEM && !v.contains("PRIVATE KEY") && !v.contains('\0'))
}

/// Printable ASCII without the separators MariaDB uses in connection attributes.
fn valid_application_name(value: &Option<String>) -> bool {
    value.as_ref().is_none_or(|v| {
        v.len() <= MAX_NAME
            && v.bytes()
                .all(|b| (0x20..0x7f).contains(&b) && b != b',' && b != b':')
    })
}

impl Address {
    /// Effective TLS mode. An explicit mode wins over the legacy switch.
    pub(super) fn tls(&self) -> &str {
        match self.tls_mode.as_deref() {
            Some(mode) => mode,
            None if self.disable_tls => "disable",
            None => "verify-full",
        }
    }

    /// Fields that decide which server and login a stored secret is used for.
    fn target_key(&self) -> (&str, &str, &str, &Option<String>, &Option<String>, &str) {
        (
            &self.engine,
            &self.host,
            &self.user,
            &self.ca_pem,
            &self.tls_server_name,
            self.tls(),
        )
    }

    /// True when a saved secret may be reused for `other` (both validated).
    pub(super) fn same_endpoint(&self, other: &Address) -> bool {
        self.target_key() == other.target_key()
            && self.port == other.port
            && self.database == other.database
    }

    /// True when `given` reaches the same login, ignoring the local port of an SSH
    /// route and the database (checked separately against a database override).
    pub(super) fn same_login(&self, given: &Address) -> bool {
        self.target_key() == given.target_key()
    }

    /// Checks every field and returns the canonical form that is stored and sent to drivers.
    pub(super) fn validated(mut self) -> Result<Self, String> {
        if self.engine == "sqlite" {
            return Ok(self);
        }
        if !SERVER_ENGINES.contains(&self.engine.as_str()) {
            return Err("Choose a supported database system".into());
        }
        self.host = self.host.trim().to_owned();
        if self.host.is_empty()
            || self.host.len() > 253
            || self.database.trim().is_empty()
            || self.database.len() > MAX_DATABASE
            || self.database.contains('\0')
            || self.user.trim().is_empty()
            || self.user.len() > MAX_DATABASE
            || self.port == 0
        {
            return Err("Enter a valid server, database, user and port".into());
        }
        let mode = self.tls().to_owned();
        if !TLS_MODES.contains(&mode.as_str()) {
            return Err("Choose a valid TLS mode".into());
        }
        self.disable_tls = mode == "disable";
        self.tls_mode = (mode == "require").then_some(mode);
        self.ca_pem = present(self.ca_pem);
        self.tls_server_name = present(self.tls_server_name);
        self.application_name = present(self.application_name);
        self.init_sql = present(self.init_sql);
        self.default_schema = present(self.default_schema);
        self.client_cert_pem = present(self.client_cert_pem);
        if !public_pem(&self.ca_pem) || !bounded(&self.tls_server_name, 253) {
            return Err("Select a public PEM CA certificate and a valid TLS server name".into());
        }
        if self
            .connect_timeout
            .is_some_and(|s| !(1..=120).contains(&s))
        {
            return Err("Choose a connect timeout between 1 and 120 seconds".into());
        }
        if !valid_application_name(&self.application_name) {
            return Err(
                "Use up to 128 printable ASCII characters without commas or colons for the application name"
                    .into(),
            );
        }
        if self
            .init_sql
            .as_ref()
            .is_some_and(|sql| sql.len() > MAX_INIT_SQL || sql.contains('\0'))
        {
            return Err("Init SQL must be at most 16 KiB".into());
        }
        if !bounded(&self.default_schema, MAX_NAME) {
            return Err("Enter a default schema of at most 128 characters".into());
        }
        self.check_client_certificate()?;
        Ok(self)
    }

    fn check_client_certificate(&self) -> Result<(), String> {
        if self.client_cert_pem.is_none() {
            return Ok(());
        }
        if !public_pem(&self.client_cert_pem) {
            return Err(
                "Select a public PEM client certificate. Its private key is entered separately."
                    .into(),
            );
        }
        if self.engine == "sqlserver" {
            return Err("SQL Server connections do not support client certificates".into());
        }
        if self.disable_tls {
            return Err("Client certificates require TLS".into());
        }
        Ok(())
    }
}

/// Organisation data the library shows for a saved connection.
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Meta {
    pub(super) environment: String,
    pub(super) color: String,
    pub(super) read_only: bool,
    pub(super) folder: String,
    pub(super) tags: Vec<String>,
}

fn is_hex_color(value: &str) -> bool {
    value.strip_prefix('#').is_some_and(|hex| {
        matches!(hex.len(), 3 | 4 | 6 | 8) && hex.bytes().all(|b| b.is_ascii_hexdigit())
    })
}

fn plain_text(value: &str, max: usize) -> bool {
    value.chars().count() <= max && !value.chars().any(char::is_control)
}

impl Meta {
    pub(super) fn validated(self) -> Result<Self, String> {
        if !ENVIRONMENTS.contains(&self.environment.as_str()) {
            return Err("Choose a valid environment".into());
        }
        let color = self.color.trim().to_owned();
        if !color.is_empty() && !is_hex_color(&color) {
            return Err("Choose a hex color such as #e5484d".into());
        }
        let folder = self.folder.trim().to_owned();
        if !plain_text(&folder, 256) {
            return Err("Folder names are limited to 256 characters".into());
        }
        let mut tags: Vec<String> = Vec::new();
        for tag in self.tags.iter().map(|t| t.trim()).filter(|t| !t.is_empty()) {
            if !plain_text(tag, 64) {
                return Err("Tags are limited to 64 characters".into());
            }
            if !tags.iter().any(|t| t == tag) {
                tags.push(tag.to_owned());
            }
        }
        if tags.len() > 32 {
            return Err("Use at most 32 tags".into());
        }
        Ok(Self {
            color,
            folder,
            tags,
            ..self
        })
    }
}

/// Server profile as the UI sends it for one connection attempt. Holds secrets: no Debug.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ServerProfile {
    pub(super) engine: String,
    pub(super) host: String,
    pub(super) port: u16,
    pub(super) database: String,
    pub(super) user: String,
    pub(super) password: String,
    pub(super) tunnel: bool,
    #[serde(default)]
    pub(super) ca_pem: Option<String>,
    #[serde(default)]
    pub(super) tls_server_name: Option<String>,
    #[serde(default)]
    pub(super) disable_tls: bool,
    #[serde(default)]
    pub(super) tls_mode: Option<String>,
    #[serde(default)]
    pub(super) connect_timeout: Option<u32>,
    #[serde(default)]
    pub(super) application_name: Option<String>,
    #[serde(default)]
    pub(super) init_sql: Option<String>,
    #[serde(default)]
    pub(super) default_schema: Option<String>,
    #[serde(default)]
    pub(super) client_cert_pem: Option<String>,
    /// Secret. Only accepted for this connection; saved keys come from the vault entry.
    #[serde(default)]
    pub(super) client_key_pem: Option<String>,
}

/// Secrets supplied for one login.
pub(super) struct Credentials {
    pub(super) password: String,
    pub(super) client_key_pem: Option<String>,
}

impl ServerProfile {
    pub(super) fn into_parts(self) -> (Address, Credentials, bool) {
        let address = Address {
            engine: self.engine,
            host: self.host,
            port: self.port,
            database: self.database,
            user: self.user,
            ca_pem: self.ca_pem,
            tls_server_name: self.tls_server_name,
            disable_tls: self.disable_tls,
            tls_mode: self.tls_mode,
            connect_timeout: self.connect_timeout,
            application_name: self.application_name,
            init_sql: self.init_sql,
            default_schema: self.default_schema,
            client_cert_pem: self.client_cert_pem,
        };
        let credentials = Credentials {
            password: self.password,
            client_key_pem: self.client_key_pem,
        };
        (address, credentials, self.tunnel)
    }
}

/// Non-empty secret without NUL bytes, at most `max` bytes.
pub(super) fn secret(value: String, max: usize) -> Option<String> {
    (!value.is_empty() && value.len() <= max && !value.contains('\0')).then_some(value)
}

/// Validated "open another database on the same server" request.
pub(super) fn database_override(value: Option<String>) -> Result<Option<String>, String> {
    match value {
        Some(name)
            if name.trim().is_empty() || name.len() > MAX_DATABASE || name.contains('\0') =>
        {
            Err("Choose a valid database name".into())
        }
        other => Ok(other),
    }
}

/// Everything the JDBC worker receives on its login line. Never returned to the UI.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Login {
    #[serde(flatten)]
    pub(super) address: Address,
    password: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    client_key_pem: Option<String>,
    tunnel: bool,
    pub(super) read_only: bool,
}

impl Login {
    pub(super) fn new(
        address: Address,
        credentials: Credentials,
        tunnel: bool,
        database: Option<String>,
    ) -> Result<Self, String> {
        let mut address = address.validated()?;
        if address.engine == "sqlite" {
            return Err("Invalid server profile".into());
        }
        if let Some(database) = database {
            address.database = database;
        }
        if credentials.password.len() > MAX_PASSWORD {
            return Err("The password is too long".into());
        }
        let client_key_pem = credentials
            .client_key_pem
            .filter(|key| !key.trim().is_empty())
            .map(client_key)
            .transpose()?;
        if client_key_pem.is_some() != address.client_cert_pem.is_some() {
            return Err("Select both the client certificate and its private key".into());
        }
        Ok(Self {
            address,
            password: credentials.password,
            client_key_pem,
            tunnel,
            read_only: false,
        })
    }

    pub(super) fn from_profile(
        profile: ServerProfile,
        database: Option<String>,
    ) -> Result<Self, String> {
        let (address, credentials, tunnel) = profile.into_parts();
        Self::new(address, credentials, tunnel, database)
    }
}

/// Saved client keys are limited like keys entered for one connection.
pub(super) fn client_key(value: String) -> Result<String, String> {
    secret(value, MAX_CLIENT_KEY)
        .ok_or_else(|| "Select a PKCS#8 PEM client key of at most 64 KiB".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn server() -> Address {
        Address {
            engine: "postgresql".into(),
            host: " db.example.test ".into(),
            port: 5432,
            database: "shop".into(),
            user: "reader".into(),
            ..Address::default()
        }
    }

    #[test]
    fn tls_mode_wins_over_the_legacy_switch_and_stays_readable_by_old_releases() {
        let legacy = server().validated().unwrap();
        assert_eq!(
            (legacy.tls(), legacy.tls_mode.as_deref()),
            ("verify-full", None)
        );
        assert_eq!(legacy.host, "db.example.test");
        let disabled = Address {
            disable_tls: true,
            ..server()
        }
        .validated()
        .unwrap();
        assert_eq!(disabled.tls(), "disable");
        let explicit = Address {
            tls_mode: Some("disable".into()),
            ..server()
        }
        .validated()
        .unwrap();
        assert!(explicit.disable_tls && explicit.tls_mode.is_none());
        let require = Address {
            tls_mode: Some("require".into()),
            disable_tls: true,
            ..server()
        }
        .validated()
        .unwrap();
        assert_eq!((require.tls(), require.disable_tls), ("require", false));
        assert_eq!(
            serde_json::to_value(&require).unwrap()["tlsMode"],
            "require"
        );
        assert!(Address {
            tls_mode: Some("prefer".into()),
            ..server()
        }
        .validated()
        .is_err());
    }

    #[test]
    fn new_server_fields_are_bounded() {
        let ok = Address {
            connect_timeout: Some(120),
            application_name: Some("Voltius (ops)".into()),
            init_sql: Some("  ".into()),
            default_schema: Some("sales".into()),
            ..server()
        }
        .validated()
        .unwrap();
        assert_eq!(ok.init_sql, None);
        for bad in [
            Address {
                connect_timeout: Some(0),
                ..server()
            },
            Address {
                connect_timeout: Some(121),
                ..server()
            },
            Address {
                application_name: Some("a,b".into()),
                ..server()
            },
            Address {
                application_name: Some("ä".into()),
                ..server()
            },
            Address {
                application_name: Some("x".repeat(129)),
                ..server()
            },
            Address {
                init_sql: Some("x".repeat(16 * 1024 + 1)),
                ..server()
            },
            Address {
                default_schema: Some("s".repeat(129)),
                ..server()
            },
            Address {
                ca_pem: Some("-----BEGIN PRIVATE KEY-----".into()),
                ..server()
            },
            Address {
                engine: "oracle".into(),
                ..server()
            },
            Address {
                user: " ".into(),
                ..server()
            },
        ] {
            assert!(bad.validated().is_err());
        }
    }

    #[test]
    fn client_certificates_need_tls_a_supported_engine_and_no_embedded_key() {
        let pem = "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----";
        let cert = Some(pem.to_owned());
        assert!(Address {
            client_cert_pem: cert.clone(),
            ..server()
        }
        .validated()
        .is_ok());
        assert!(Address {
            client_cert_pem: cert.clone(),
            disable_tls: true,
            ..server()
        }
        .validated()
        .is_err());
        assert!(Address {
            client_cert_pem: cert.clone(),
            engine: "sqlserver".into(),
            ..server()
        }
        .validated()
        .is_err());
        let embedded = Some(format!("{pem}\n-----BEGIN PRIVATE KEY-----"));
        assert!(Address {
            client_cert_pem: embedded,
            ..server()
        }
        .validated()
        .is_err());
    }

    #[test]
    fn login_pairs_certificate_and_key_and_applies_a_database_override() {
        let profile = || ServerProfile {
            engine: "mariadb".into(),
            host: "db.example.test".into(),
            port: 3306,
            database: "shop".into(),
            user: "app".into(),
            password: "pw".into(),
            client_cert_pem: Some("-----BEGIN CERTIFICATE-----".into()),
            ..ServerProfile::default()
        };
        assert!(Login::from_profile(profile(), None).is_err());
        let login = Login::from_profile(
            ServerProfile {
                client_key_pem: Some("-----BEGIN PRIVATE KEY-----".into()),
                ..profile()
            },
            Some("archive".into()),
        )
        .unwrap();
        let wire = json!(login);
        assert_eq!(wire["database"], "archive");
        assert_eq!(wire["clientKeyPem"], "-----BEGIN PRIVATE KEY-----");
        assert_eq!(wire["readOnly"], false);
        assert_eq!(wire["disableTls"], false);
        assert!(Login::from_profile(
            ServerProfile {
                password: "p".repeat(MAX_PASSWORD + 1),
                client_cert_pem: None,
                ..profile()
            },
            None
        )
        .is_err());
        for bad in ["", " ", "a\0b"] {
            assert!(database_override(Some(bad.into())).is_err());
        }
        assert!(database_override(Some("d".repeat(513))).is_err());
        assert_eq!(database_override(None).unwrap(), None);
    }

    #[test]
    fn meta_defaults_and_validation() {
        let meta: Meta = serde_json::from_str("{}").unwrap();
        assert_eq!(meta, Meta::default());
        let meta = Meta {
            environment: "production".into(),
            color: " #E5484D ".into(),
            read_only: true,
            folder: " Clients/ACME ".into(),
            tags: vec!["eu".into(), " eu ".into(), "".into(), "billing".into()],
        }
        .validated()
        .unwrap();
        assert_eq!(meta.color, "#E5484D");
        assert_eq!(meta.folder, "Clients/ACME");
        assert_eq!(meta.tags, vec!["eu", "billing"]);
        for bad in [
            Meta {
                environment: "prod".into(),
                ..Meta::default()
            },
            Meta {
                color: "red".into(),
                ..Meta::default()
            },
            Meta {
                color: "#12345".into(),
                ..Meta::default()
            },
            Meta {
                folder: "f".repeat(257),
                ..Meta::default()
            },
            Meta {
                tags: vec!["t".repeat(65)],
                ..Meta::default()
            },
            Meta {
                tags: (0..33).map(|i| i.to_string()).collect(),
                ..Meta::default()
            },
        ] {
            assert!(bad.validated().is_err());
        }
    }
}
