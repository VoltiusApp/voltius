use std::collections::HashMap;
use std::fmt;
use std::sync::Arc;
use std::time::Duration;

use russh::client::Handle;
use serde::{Deserialize, Serialize};
use voltius_db::{Engine as DbEngine, TlsMode};

use super::engine::{detect, engine_captured, Engine as Runtime};
use super::recreate::{parse_inspect_all, InspectContainer, PortBinding};
use crate::error::AppError;
use crate::known_hosts::KnownHostsStore;
use crate::ssh::client::{
    client_config, connect_jumps, hop_detail, HopRoute, JumpHostConnect, Progress, SshClient,
    SshStep,
};
use crate::ssh::exec::shell_quote;
use crate::ssh::session::Machine;

const PS_TIMEOUT: Duration = Duration::from_secs(15);
const INSPECT_TIMEOUT: Duration = Duration::from_secs(20);
const LOOPBACK: &str = "127.0.0.1";
pub(crate) const NO_ENGINE: &str = "docker_not_found";
const ROOTLESS_INFO: &str = "docker info --format '{{.Host.Security.Rootless}}'";
const RUNNING_NAMES: &str = "docker ps --format '{{.Names}}'";

struct Account {
    users: &'static [&'static str],
    default_user: &'static str,
    passwords: &'static [&'static str],
}

/// `tls`: what the stock image serves; the tunnel already encrypts the hop.
struct Rule {
    engine: DbEngine,
    tls: TlsMode,
    images: &'static [&'static str],
    /// Set by the base image, so images built on top of it still carry them.
    base_vars: &'static [&'static str],
    port: u16,
    port_vars: &'static [&'static str],
    accounts: &'static [Account],
    databases: &'static [&'static str],
}

const MYSQL_ACCOUNTS: &[Account] = &[
    Account {
        users: &["MARIADB_USER", "MYSQL_USER"],
        default_user: "",
        passwords: &["MARIADB_PASSWORD", "MYSQL_PASSWORD"],
    },
    Account {
        users: &["MARIADB_ROOT_USER", "MYSQL_ROOT_USER"],
        default_user: "root",
        passwords: &["MARIADB_ROOT_PASSWORD", "MYSQL_ROOT_PASSWORD"],
    },
];
const MYSQL_DATABASES: &[&str] = &["MARIADB_DATABASE", "MYSQL_DATABASE"];
const MYSQL_PORT_VARS: &[&str] = &["MARIADB_PORT_NUMBER", "MYSQL_PORT_NUMBER", "MYSQL_TCP_PORT"];

const RULES: &[Rule] = &[
    Rule {
        engine: DbEngine::Postgres,
        tls: TlsMode::Disable,
        images: &[
            "postgres",
            "bitnami/postgresql",
            "bitnami/postgresql-repmgr",
            "supabase/postgres",
            "timescale/timescaledb",
            "timescale/timescaledb-ha",
            "postgis/postgis",
            "pgvector/pgvector",
            "ankane/pgvector",
            "paradedb/paradedb",
        ],
        base_vars: &["PG_MAJOR", "PG_VERSION"],
        port: 5432,
        port_vars: &["POSTGRESQL_PORT_NUMBER"],
        accounts: &[
            Account {
                users: &["POSTGRES_USER", "POSTGRESQL_USERNAME"],
                default_user: "postgres",
                passwords: &["POSTGRES_PASSWORD", "POSTGRESQL_PASSWORD"],
            },
            Account {
                users: &[],
                default_user: "postgres",
                passwords: &["POSTGRESQL_POSTGRES_PASSWORD", "POSTGRES_POSTGRES_PASSWORD"],
            },
        ],
        databases: &["POSTGRES_DB", "POSTGRESQL_DATABASE", "POSTGRES_DATABASE"],
    },
    Rule {
        engine: DbEngine::Mysql,
        tls: TlsMode::NoVerify,
        images: &[
            "mysql",
            "mysql/mysql-server",
            "bitnami/mysql",
            "percona",
            "percona/percona-server",
        ],
        base_vars: &["MYSQL_MAJOR", "MYSQL_VERSION"],
        port: 3306,
        port_vars: MYSQL_PORT_VARS,
        accounts: MYSQL_ACCOUNTS,
        databases: MYSQL_DATABASES,
    },
    Rule {
        engine: DbEngine::Mariadb,
        tls: TlsMode::Disable,
        images: &[
            "mariadb",
            "bitnami/mariadb",
            "bitnami/mariadb-galera",
            "linuxserver/mariadb",
            "yobasystems/alpine-mariadb",
        ],
        base_vars: &["MARIADB_MAJOR", "MARIADB_VERSION"],
        port: 3306,
        port_vars: MYSQL_PORT_VARS,
        accounts: MYSQL_ACCOUNTS,
        databases: MYSQL_DATABASES,
    },
    Rule {
        engine: DbEngine::Mssql,
        tls: TlsMode::NoVerify,
        images: &["mssql/server", "mssql/rhel/server", "azure-sql-edge"],
        base_vars: &[],
        port: 1433,
        port_vars: &["MSSQL_TCP_PORT"],
        accounts: &[Account {
            users: &[],
            default_user: "sa",
            passwords: &["MSSQL_SA_PASSWORD", "SA_PASSWORD"],
        }],
        databases: &[],
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Via {
    Published,
    Container,
    HostNetwork,
    /// Installed on the host itself, outside any container.
    Native,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub host: String,
    pub port: u16,
    pub via: Via,
    pub network: Option<String>,
}

/// A database reached on its container's current address, looked up on the jump host at connect time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContainerRef {
    pub name: String,
    pub runtime: Runtime,
    pub port: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FoundKind {
    Container,
    Native,
}

/// Serialises as the plain text; `Debug` never shows it.
#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct Secret(String);

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("<redacted>")
    }
}

impl std::ops::Deref for Secret {
    type Target = str;
    fn deref(&self) -> &str {
        &self.0
    }
}

impl From<String> for Secret {
    fn from(text: String) -> Self {
        Self(text)
    }
}

impl From<&str> for Secret {
    fn from(text: &str) -> Self {
        Self(text.to_string())
    }
}

/// `container`, `image` and `runtime` are set for a container and `process` for a native database.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundDatabase {
    /// A container's id, or `native:<engine>:<host>:<port>`.
    pub id: String,
    pub kind: FoundKind,
    pub container: Option<String>,
    pub image: Option<String>,
    pub runtime: Option<Runtime>,
    pub process: Option<String>,
    /// Rootless Podman: container addresses live in a namespace the jump host cannot reach.
    pub rootless: bool,
    pub engine: DbEngine,
    pub tls_mode: TlsMode,
    pub label: Option<String>,
    pub target: Option<Target>,
    pub database: Option<String>,
    pub username: Option<String>,
    pub password: Option<Secret>,
    pub password_file: Option<String>,
    /// Installed on the host, or a container's port: only the port number named it while the container search failed.
    pub uncertain: bool,
}

/// What "Find databases" returns: the rows, and the container search's error when rows exist anyway.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Discovery {
    pub found: Vec<FoundDatabase>,
    pub container_error: Option<String>,
}

/// The TLS mode the engine's stock image serves; a database installed on the host gets the same.
pub(crate) fn tls_for(engine: DbEngine) -> TlsMode {
    RULES
        .iter()
        .find(|r| r.engine == engine)
        .map_or(TlsMode::NoVerify, |r| r.tls)
}

/// `docker.io/library/postgres:16@sha256:…` → `postgres`; any registry host is dropped.
fn repository(image: &str) -> String {
    let image = image
        .split('@')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let tag_at = image.rfind(':').filter(|&i| !image[i..].contains('/'));
    let repo = &image[..tag_at.unwrap_or(image.len())];
    let repo = match repo.split_once('/') {
        Some((first, rest)) if first.contains(['.', ':']) || first == "localhost" => rest,
        _ => repo,
    };
    repo.strip_prefix("library/").unwrap_or(repo).to_string()
}

fn rule_for(image: &str) -> Option<&'static Rule> {
    let repo = repository(image);
    RULES.iter().find(|r| r.images.contains(&repo.as_str()))
}

type Env<'a> = HashMap<&'a str, &'a str>;

/// Custom images built on a database image fall back to its env, then to its exposed port.
fn rule_of(c: &InspectContainer, env: &Env) -> Option<&'static Rule> {
    rule_for(&c.config.image)
        .or_else(|| {
            RULES
                .iter()
                .find(|r| r.base_vars.iter().any(|k| env.contains_key(k)))
        })
        .or_else(|| {
            RULES.iter().find(|r| {
                c.network_settings
                    .ports
                    .contains_key(&format!("{}/tcp", r.port))
            })
        })
}

fn env_of(vars: &[String]) -> Env<'_> {
    vars.iter().filter_map(|v| v.split_once('=')).collect()
}

fn first<'a>(env: &Env<'a>, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|k| env.get(k).copied().filter(|v| !v.is_empty()))
}

struct Login {
    user: Option<String>,
    password: Option<String>,
    password_file: Option<String>,
}

fn pick<'a>(
    rule: &Rule,
    user_of: impl Fn(&Account) -> Option<&'a str>,
    secret_of: impl Fn(&Account) -> Option<&'a str>,
) -> Option<(String, String)> {
    rule.accounts
        .iter()
        .find_map(|a| Some((user_of(a)?.to_string(), secret_of(a)?.to_string())))
}

fn login(rule: &Rule, env: &Env) -> Login {
    let user_of = |a: &Account| {
        first(env, a.users).or_else(|| (!a.default_user.is_empty()).then_some(a.default_user))
    };
    let password_of = |a: &Account| first(env, a.passwords);
    let file_of = |a: &Account| {
        a.passwords
            .iter()
            .find_map(|k| first(env, &[format!("{k}_FILE").as_str()]))
    };
    if let Some((user, password)) = pick(rule, user_of, password_of) {
        return Login {
            user: Some(user),
            password: Some(password),
            password_file: None,
        };
    }
    if let Some((user, file)) = pick(rule, user_of, file_of) {
        return Login {
            user: Some(user),
            password: None,
            password_file: Some(file),
        };
    }
    Login {
        user: rule.accounts.iter().find_map(user_of).map(str::to_string),
        password: None,
        password_file: None,
    }
}

fn published(bindings: &[PortBinding]) -> Option<(String, u16)> {
    bindings
        .iter()
        .filter_map(|b| {
            let port = b.host_port.parse::<u16>().ok().filter(|&p| p != 0)?;
            let host = match b.host_ip.as_str() {
                "" | "0.0.0.0" | "::" => LOOPBACK.to_string(),
                ip => ip.to_string(),
            };
            Some((host, port))
        })
        .min_by_key(|(host, _)| host.contains(':'))
}

fn container_ip(c: &InspectContainer) -> Option<(&str, &str)> {
    c.network_settings
        .networks
        .iter()
        .filter(|(_, ep)| !ep.ip_address.is_empty())
        .map(|(name, ep)| (name.as_str(), ep.ip_address.as_str()))
        .min_by_key(|(name, _)| *name)
}

fn target(c: &InspectContainer, port: u16, rootless: bool) -> Option<Target> {
    if c.host_config.network_mode == "host" {
        return Some(Target {
            host: LOOPBACK.to_string(),
            port,
            via: Via::HostNetwork,
            network: None,
        });
    }
    let bindings = c
        .network_settings
        .ports
        .get(&format!("{port}/tcp"))
        .and_then(Option::as_deref);
    if let Some((host, port)) = bindings.and_then(published) {
        return Some(Target {
            host,
            port,
            via: Via::Published,
            network: None,
        });
    }
    if rootless {
        return None;
    }
    container_ip(c).map(|(network, ip)| Target {
        host: ip.to_string(),
        port,
        via: Via::Container,
        network: Some(network.to_string()),
    })
}

/// Coolify names its containers by uuid; its labels carry the names the user gave.
fn coolify_label(labels: &HashMap<String, String>) -> Option<String> {
    let get = |k: &str| labels.get(k).map(|v| v.trim()).filter(|v| !v.is_empty());
    let resource = get("coolify.resourceName")
        .or_else(|| get("coolify.serviceName"))
        .or_else(|| get("coolify.name"))?;
    Some(match get("coolify.projectName") {
        Some(project) if project != resource => format!("{project} / {resource}"),
        _ => resource.to_string(),
    })
}

fn found(c: &InspectContainer, runtime: Runtime, rootless: bool) -> Option<FoundDatabase> {
    let env = env_of(&c.config.env);
    let rule = rule_of(c, &env)?;
    let port = first(&env, rule.port_vars)
        .and_then(|p| p.parse().ok())
        .unwrap_or(rule.port);
    let account = login(rule, &env);
    Some(FoundDatabase {
        id: c.id.clone(),
        kind: FoundKind::Container,
        container: Some(c.name.trim_start_matches('/').to_string()),
        image: Some(c.config.image.clone()),
        runtime: Some(runtime),
        process: None,
        rootless,
        engine: rule.engine,
        tls_mode: rule.tls,
        label: coolify_label(&c.config.labels),
        target: target(c, port, rootless),
        database: first(&env, rule.databases).map(str::to_string),
        username: account.user,
        password: account.password.map(Secret::from),
        password_file: account.password_file,
        uncertain: false,
    })
}

pub fn found_in(
    containers: &[InspectContainer],
    runtime: Runtime,
    rootless: bool,
) -> Vec<FoundDatabase> {
    containers
        .iter()
        .filter_map(|c| found(c, runtime, rootless))
        .collect()
}

fn running_ids(ps: &str) -> Vec<String> {
    ps.lines()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(shell_quote)
        .collect()
}

fn inspect_line(quoted: &[String]) -> String {
    format!("docker inspect --type container -- {}", quoted.join(" "))
}

fn says_rootless(info: &str) -> bool {
    info.trim().eq_ignore_ascii_case("true")
}

/// A stable code the UI words, with docker's own message after it when there is no better one.
pub fn engine_error(code: Option<i32>, stderr: &str) -> String {
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("permission denied") || lower.contains("sudo") {
        "docker_permission_denied".into()
    } else if code == Some(127) || lower.contains("command not found") {
        NO_ENGINE.into()
    } else if lower.contains("cannot connect to the docker daemon")
        || lower.contains("is the docker daemon running")
    {
        "docker_daemon_down".into()
    } else {
        format!("docker_failed: {}", stderr.trim())
    }
}

async fn run_ok(host: &Machine, cmd: &str, limit: Duration) -> Result<String, String> {
    let out = engine_captured(host, cmd, limit).await?;
    match out.code {
        Some(0) => Ok(out.stdout_text()),
        code => Err(engine_error(code, &out.stderr)),
    }
}

/// Long enough to stay quiet, short enough that a dead link ends a silent command.
const KEEPALIVE_SECS: u64 = 30;

/// Signs in to `target` through `via` without a terminal; the hops must outlive the machine.
pub async fn reach(
    target: &JumpHostConnect,
    via: &[JumpHostConnect],
    route: &HopRoute,
    legacy_algorithms: bool,
    known_hosts: &Arc<KnownHostsStore>,
    progress: &Progress<'_>,
) -> Result<(Machine, Vec<Arc<Handle<SshClient>>>), AppError> {
    let config = Arc::new(client_config(
        KEEPALIVE_SECS,
        russh::client::Config::default().keepalive_max,
        legacy_algorithms,
    ));
    let step = progress.step;
    let signing_in = format!("{}@{}", target.username, target.host);
    progress.knocking(route);
    let (handle, hops) = if via.is_empty() {
        let (mut handle, dialed, link) =
            target.connect_first(&config, route, known_hosts, 1).await?;
        let detail = hop_detail(&target.host, target.port, "", dialed.as_deref());
        step(SshStep::TcpConnected, detail);
        step(SshStep::Authenticating, signing_in);
        target
            .authenticate(&mut handle, link, None, progress.ask)
            .await?;
        (handle, Vec::new())
    } else {
        let (last, mut hops) = connect_jumps(
            via,
            &config,
            route,
            known_hosts,
            1,
            None,
            progress.ask,
            |detail| step(SshStep::TcpConnected, detail),
        )
        .await?;
        step(SshStep::Authenticating, signing_in);
        let handle = target
            .reach_through(&last, &config, known_hosts, None, progress.ask)
            .await?;
        hops.push(Arc::new(last));
        (handle, hops)
    };
    Ok((Machine::over(Arc::new(handle), None), hops))
}

/// Every running container is inspected: `ps` shows an image id once its tag was pulled again.
pub async fn discover(host: Machine) -> Result<Vec<FoundDatabase>, String> {
    let runtime = match host.engine {
        Some(runtime) => runtime,
        None => *detect(&host)
            .await?
            .first()
            .ok_or_else(|| NO_ENGINE.to_string())?,
    };
    let host = host.using(Some(runtime));
    let ids = running_ids(&run_ok(&host, "docker ps -q --no-trunc", PS_TIMEOUT).await?);
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let rootless = runtime == Runtime::Podman
        && run_ok(&host, ROOTLESS_INFO, PS_TIMEOUT)
            .await
            .is_ok_and(|info| says_rootless(&info));
    let out = engine_captured(&host, &inspect_line(&ids), INSPECT_TIMEOUT).await?;
    match parse_inspect_all(&out.stdout_text()) {
        Ok(list) if !list.is_empty() || out.code == Some(0) => {
            Ok(found_in(&list, runtime, rootless))
        }
        _ => Err(engine_error(out.code, &out.stderr)),
    }
}

// Docker and Podman fall back to an id prefix, so a name like `cafe` can match another container.
fn address_in(inspect: &str, name: &str) -> Result<String, String> {
    parse_inspect_all(inspect)?
        .iter()
        .find(|c| c.name.trim_start_matches('/') == name)
        .and_then(container_ip)
        .map(|(_, ip)| ip.to_string())
        .ok_or_else(|| format!("Container {name} has no address on its host: is it running?"))
}

/// A Coolify Compose container's name without its deployment stamp: `db-<uuid>-20261206T131600` → `db-<uuid>`.
fn deployment_base(name: &str) -> Option<&str> {
    let (base, stamp) = name.rsplit_once('-')?;
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    let stamped = match stamp.split_once('T') {
        Some((date, time)) => date.len() == 8 && time.len() == 6 && digits(date) && digits(time),
        None => stamp.len() >= 12 && digits(stamp),
    };
    (stamped && !base.is_empty()).then_some(base)
}

fn redeployed<'a>(running: &'a str, name: &str) -> Vec<&'a str> {
    let Some(base) = deployment_base(name) else {
        return Vec::new();
    };
    running
        .lines()
        .map(str::trim)
        .filter(|n| *n != name && deployment_base(n) == Some(base))
        .collect()
}

/// `Err` when the engine itself fails; `Ok(Err)` when no running container answers to `name`.
async fn address_on(host: &Machine, name: &str) -> Result<Result<String, String>, String> {
    match run_ok(host, &inspect_line(&[shell_quote(name)]), INSPECT_TIMEOUT).await {
        Ok(out) => Ok(address_in(&out, name)),
        Err(code) if code.starts_with("docker_failed") => Ok(Err(resolve_error(&code, name))),
        Err(code) => Err(resolve_error(&code, name)),
    }
}

pub struct ContainerAt {
    pub name: String,
    pub ip: String,
}

/// The container's address now: Docker hands out another one when it restarts or is recreated,
/// and a Coolify Compose redeploy renames it.
pub async fn container_address(
    handle: Arc<Handle<SshClient>>,
    container: &ContainerRef,
) -> Result<ContainerAt, String> {
    let host = Machine::over(handle, Some(container.runtime));
    let name = container.name.as_str();
    let at = |name: &str, ip| ContainerAt {
        name: name.to_string(),
        ip,
    };
    let missing = match address_on(&host, name).await? {
        Ok(ip) => return Ok(at(name, ip)),
        Err(missing) => missing,
    };
    if deployment_base(name).is_none() {
        return Err(missing);
    }
    let Ok(running) = run_ok(&host, RUNNING_NAMES, PS_TIMEOUT).await else {
        return Err(missing);
    };
    match redeployed(&running, name).as_slice() {
        &[renamed] => Ok(at(renamed, address_on(&host, renamed).await??)),
        [] => Err(missing),
        several => Err(format!(
            "{missing}. It may have been redeployed as one of {}",
            several.join(", ")
        )),
    }
}

fn resolve_error(code: &str, name: &str) -> String {
    match code {
        "docker_timeout" => "The container engine on the host didn't answer in time".into(),
        "docker_permission_denied" => {
            "No permission to run the container engine on the host".into()
        }
        NO_ENGINE => "The container engine isn't installed on the host".into(),
        "docker_daemon_down" => "The container engine on the host isn't running".into(),
        other => format!(
            "Container {name} was not found on its host: {}",
            other.trim_start_matches("docker_failed: ")
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inspect(json: &str) -> Vec<FoundDatabase> {
        found_in(&parse_inspect_all(json).unwrap(), Runtime::Docker, false)
    }

    fn one(json: &str) -> FoundDatabase {
        let mut all = inspect(json);
        assert_eq!(all.len(), 1);
        all.remove(0)
    }

    fn container(image: &str, env: &[&str], ports: &str, networks: &str) -> String {
        format!(
            r#"[{{"Id":"abc123","Name":"/db","Config":{{"Image":"{image}","Env":{env},"Labels":null}},
            "HostConfig":{{"NetworkMode":"bridge"}},
            "NetworkSettings":{{"Ports":{ports},"Networks":{networks}}}}}]"#,
            env = serde_json::to_string(env).unwrap(),
        )
    }

    const BRIDGE: &str = r#"{"bridge":{"IPAddress":"172.17.0.3"}}"#;

    #[test]
    fn image_references_reduce_to_their_repository() {
        assert_eq!(repository("postgres"), "postgres");
        assert_eq!(repository("postgres:16-alpine"), "postgres");
        assert_eq!(repository("docker.io/library/postgres:16"), "postgres");
        assert_eq!(
            repository("Bitnami/PostgreSQL:latest"),
            "bitnami/postgresql"
        );
        assert_eq!(
            repository("mcr.microsoft.com/mssql/server:2022-latest"),
            "mssql/server"
        );
        assert_eq!(repository("localhost:5000/mariadb:11"), "mariadb");
        assert_eq!(
            repository("ghcr.io/supabase/postgres@sha256:00ff"),
            "supabase/postgres"
        );
    }

    #[test]
    fn the_rule_table_knows_each_image_family() {
        let engine = |image: &str| rule_for(image).map(|r| r.engine);
        for image in [
            "postgres:16",
            "bitnami/postgresql:15",
            "supabase/postgres:15.1.0",
            "timescale/timescaledb:latest-pg16",
            "timescale/timescaledb-ha:pg16",
            "postgis/postgis:16-3.4",
            "pgvector/pgvector:pg16",
        ] {
            assert_eq!(engine(image), Some(DbEngine::Postgres), "{image}");
        }
        for image in ["mysql:8", "bitnami/mysql", "mysql/mysql-server:8.0"] {
            assert_eq!(engine(image), Some(DbEngine::Mysql), "{image}");
        }
        for image in [
            "mariadb:11",
            "bitnami/mariadb",
            "lscr.io/linuxserver/mariadb",
        ] {
            assert_eq!(engine(image), Some(DbEngine::Mariadb), "{image}");
        }
        for image in [
            "mcr.microsoft.com/mssql/server:2022-latest",
            "mcr.microsoft.com/azure-sql-edge",
        ] {
            assert_eq!(engine(image), Some(DbEngine::Mssql), "{image}");
        }
        for image in [
            "redis:7",
            "nginx",
            "postgrest/postgrest",
            "adminer",
            "my/postgres-backup",
        ] {
            assert_eq!(engine(image), None, "{image}");
        }
    }

    #[test]
    fn images_built_on_a_database_image_are_found() {
        let db = one(&container(
            "pg-walg:17-3.0.8",
            &["PG_MAJOR=17", "PG_VERSION=17.2", "POSTGRES_PASSWORD=s3cret"],
            r#"{"5432/tcp":[{"HostIp":"127.0.0.1","HostPort":"5433"}]}"#,
            BRIDGE,
        ));
        assert_eq!(db.engine, DbEngine::Postgres);
        assert_eq!(db.username.as_deref(), Some("postgres"));
        assert_eq!(db.password.as_deref(), Some("s3cret"));
        assert_eq!(db.target.unwrap().port, 5433);

        let db = one(&container(
            "my/mariadb",
            &["MARIADB_VERSION=11.4"],
            "{}",
            BRIDGE,
        ));
        assert_eq!(db.engine, DbEngine::Mariadb);
    }

    #[test]
    fn an_unknown_image_exposing_a_database_port_is_found() {
        let db = one(&container(
            "corp/sqlserver",
            &[],
            r#"{"1433/tcp":null}"#,
            BRIDGE,
        ));
        assert_eq!(db.engine, DbEngine::Mssql);
        assert!(inspect(&container(
            "nginx",
            &["NGINX_VERSION=1.27"],
            r#"{"80/tcp":null}"#,
            BRIDGE
        ))
        .is_empty());
    }

    #[test]
    fn official_postgres_with_a_published_port() {
        let db = one(&container(
            "postgres:16",
            &[
                "POSTGRES_USER=app",
                "POSTGRES_PASSWORD=s3cret",
                "POSTGRES_DB=shop",
                "PATH=/usr/bin",
            ],
            r#"{"5432/tcp":[{"HostIp":"0.0.0.0","HostPort":"15432"},{"HostIp":"::","HostPort":"15432"}]}"#,
            BRIDGE,
        ));
        assert_eq!(db.engine, DbEngine::Postgres);
        assert_eq!(db.tls_mode, TlsMode::Disable);
        assert_eq!(db.container.as_deref(), Some("db"));
        assert_eq!(db.id, "abc123");
        assert_eq!(db.username.as_deref(), Some("app"));
        assert_eq!(db.password.as_deref(), Some("s3cret"));
        assert_eq!(db.database.as_deref(), Some("shop"));
        assert_eq!(
            db.target,
            Some(Target {
                host: "127.0.0.1".into(),
                port: 15432,
                via: Via::Published,
                network: None
            })
        );
    }

    #[test]
    fn an_unpublished_port_is_reached_on_the_container_ip() {
        let db = one(&container(
            "postgres:16",
            &["POSTGRES_PASSWORD=pw"],
            r#"{"5432/tcp":null}"#,
            r#"{"zeta":{"IPAddress":"10.0.9.4"},"app_net":{"IPAddress":"172.20.0.5"},"none":{"IPAddress":""}}"#,
        ));
        assert_eq!(db.username.as_deref(), Some("postgres"));
        assert_eq!(db.database, None);
        assert_eq!(
            db.target,
            Some(Target {
                host: "172.20.0.5".into(),
                port: 5432,
                via: Via::Container,
                network: Some("app_net".into())
            })
        );
    }

    #[test]
    fn a_port_bound_to_one_address_targets_that_address() {
        let db = one(&container(
            "mariadb:11",
            &["MARIADB_ROOT_PASSWORD=r"],
            r#"{"3306/tcp":[{"HostIp":"10.1.2.3","HostPort":"3307"}]}"#,
            BRIDGE,
        ));
        let target = db.target.unwrap();
        assert_eq!((target.host.as_str(), target.port), ("10.1.2.3", 3307));
    }

    #[test]
    fn host_networking_listens_on_the_host_loopback() {
        let json = r#"[{"Id":"h","Name":"/pg","Config":{"Image":"postgres","Env":[]},
            "HostConfig":{"NetworkMode":"host"},"NetworkSettings":{"Ports":{},"Networks":{"host":{"IPAddress":""}}}}]"#;
        let target = one(json).target.unwrap();
        assert_eq!(target.via, Via::HostNetwork);
        assert_eq!((target.host.as_str(), target.port), ("127.0.0.1", 5432));
    }

    #[test]
    fn no_route_when_the_container_has_no_address() {
        let db = one(&container("postgres", &[], "{}", "{}"));
        assert_eq!(db.target, None);
    }

    #[test]
    fn bitnami_postgres_reads_its_own_variables_and_port() {
        let db = one(&container(
            "bitnami/postgresql:16",
            &[
                "POSTGRESQL_USERNAME=bn",
                "POSTGRESQL_PASSWORD=bnpw",
                "POSTGRESQL_DATABASE=bndb",
                "POSTGRESQL_PORT_NUMBER=5433",
            ],
            r#"{"5433/tcp":[{"HostIp":"","HostPort":"5433"}]}"#,
            BRIDGE,
        ));
        assert_eq!(db.username.as_deref(), Some("bn"));
        assert_eq!(db.password.as_deref(), Some("bnpw"));
        assert_eq!(db.database.as_deref(), Some("bndb"));
        assert_eq!(db.target.unwrap().port, 5433);
    }

    #[test]
    fn bitnami_postgres_falls_back_to_the_superuser_password() {
        let db = one(&container(
            "bitnami/postgresql",
            &["POSTGRESQL_POSTGRES_PASSWORD=super"],
            "{}",
            BRIDGE,
        ));
        assert_eq!(db.username.as_deref(), Some("postgres"));
        assert_eq!(db.password.as_deref(), Some("super"));
    }

    #[test]
    fn mysql_prefers_the_app_user_then_root() {
        let app = one(&container(
            "mysql:8",
            &[
                "MYSQL_ROOT_PASSWORD=root",
                "MYSQL_USER=wp",
                "MYSQL_PASSWORD=wppw",
                "MYSQL_DATABASE=wordpress",
            ],
            "{}",
            BRIDGE,
        ));
        assert_eq!(app.engine, DbEngine::Mysql);
        assert_eq!(app.username.as_deref(), Some("wp"));
        assert_eq!(app.password.as_deref(), Some("wppw"));
        assert_eq!(app.database.as_deref(), Some("wordpress"));

        let root = one(&container(
            "mysql:8",
            &["MYSQL_ROOT_PASSWORD=root", "MYSQL_PASSWORD=orphan"],
            "{}",
            BRIDGE,
        ));
        assert_eq!(root.username.as_deref(), Some("root"));
        assert_eq!(root.password.as_deref(), Some("root"));

        let empty = one(&container(
            "mysql:8",
            &["MYSQL_ALLOW_EMPTY_PASSWORD=yes"],
            "{}",
            BRIDGE,
        ));
        assert_eq!(empty.username.as_deref(), Some("root"));
        assert_eq!(empty.password, None);
    }

    #[test]
    fn mariadb_reads_both_prefixes() {
        let db = one(&container(
            "mariadb:11",
            &[
                "MARIADB_USER=m",
                "MARIADB_PASSWORD=mp",
                "MYSQL_DATABASE=legacy",
            ],
            "{}",
            BRIDGE,
        ));
        assert_eq!(db.engine, DbEngine::Mariadb);
        assert_eq!(db.username.as_deref(), Some("m"));
        assert_eq!(db.password.as_deref(), Some("mp"));
        assert_eq!(db.database.as_deref(), Some("legacy"));

        let bitnami = one(&container(
            "bitnami/mariadb",
            &[
                "MARIADB_ROOT_USER=admin",
                "MARIADB_ROOT_PASSWORD=ap",
                "MARIADB_PORT_NUMBER=3310",
            ],
            "{}",
            BRIDGE,
        ));
        assert_eq!(bitnami.username.as_deref(), Some("admin"));
        assert_eq!(bitnami.target.unwrap().port, 3310);
    }

    #[test]
    fn sql_server_signs_in_as_sa() {
        for var in ["MSSQL_SA_PASSWORD", "SA_PASSWORD"] {
            let db = one(&container(
                "mcr.microsoft.com/mssql/server:2022-latest",
                &["ACCEPT_EULA=Y", &format!("{var}=Str0ng!")],
                r#"{"1433/tcp":[{"HostIp":"127.0.0.1","HostPort":"1433"}]}"#,
                BRIDGE,
            ));
            assert_eq!(db.engine, DbEngine::Mssql);
            assert_eq!(db.tls_mode, TlsMode::NoVerify);
            assert_eq!(db.username.as_deref(), Some("sa"));
            assert_eq!(db.password.as_deref(), Some("Str0ng!"));
            assert_eq!(db.target.unwrap().via, Via::Published);
        }
    }

    #[test]
    fn a_password_file_is_noted_not_read() {
        let db = one(&container(
            "postgres",
            &["POSTGRES_USER=u", "POSTGRES_PASSWORD_FILE=/run/secrets/pg"],
            "{}",
            BRIDGE,
        ));
        assert_eq!(db.username.as_deref(), Some("u"));
        assert_eq!(db.password, None);
        assert_eq!(db.password_file.as_deref(), Some("/run/secrets/pg"));
    }

    #[test]
    fn debug_never_shows_a_password() {
        let db = one(&container(
            "postgres",
            &["POSTGRES_PASSWORD=hunter2"],
            "{}",
            BRIDGE,
        ));
        let shown = format!("{db:?}");
        assert!(!shown.contains("hunter2"), "{shown}");
        assert!(shown.contains("<redacted>"));
        assert_eq!(serde_json::to_value(&db).unwrap()["password"], "hunter2");
    }

    #[test]
    fn an_env_value_may_hold_an_equals_sign() {
        let db = one(&container(
            "postgres",
            &["POSTGRES_PASSWORD=a=b=c"],
            "{}",
            BRIDGE,
        ));
        assert_eq!(db.password.as_deref(), Some("a=b=c"));
    }

    #[test]
    fn coolify_labels_name_the_database() {
        let json = r#"[{"Id":"c","Name":"/x8k2m","Config":{"Image":"postgres:16-alpine","Env":[],
            "Labels":{"coolify.managed":"true","coolify.type":"database","coolify.projectName":"Shop","coolify.resourceName":"orders-db"}},
            "HostConfig":{"NetworkMode":"coolify"},"NetworkSettings":{"Ports":{"5432/tcp":null},"Networks":{"coolify":{"IPAddress":"10.0.1.7"}}}}]"#;
        let db = one(json);
        assert_eq!(db.label.as_deref(), Some("Shop / orders-db"));
        assert_eq!(db.container.as_deref(), Some("x8k2m"));
        assert_eq!(db.target.unwrap().network.as_deref(), Some("coolify"));

        let plain = one(&container("postgres", &[], "{}", BRIDGE));
        assert_eq!(plain.label, None);
    }

    #[test]
    fn podman_inspect_reads_the_same_way() {
        let json = r#"[{"Id":"p1","Name":"pg","Config":{"Image":"docker.io/library/postgres:16","Env":["POSTGRES_PASSWORD=pp"],"Labels":null},
            "HostConfig":{"NetworkMode":"bridge","PortBindings":{}},
            "NetworkSettings":{"Ports":{"5432/tcp":[{"HostIp":"","HostPort":"5432"}]},"Networks":{"podman":{"IPAddress":"10.88.0.2"}}}}]"#;
        let db = one(json);
        assert_eq!(db.container.as_deref(), Some("pg"));
        assert_eq!(db.target.unwrap().via, Via::Published);
    }

    #[test]
    fn other_containers_are_left_out() {
        let json = r#"[{"Id":"r","Name":"/cache","Config":{"Image":"redis:7","Env":["REDIS_PASSWORD=x"]},"HostConfig":{},"NetworkSettings":{}}]"#;
        assert!(inspect(json).is_empty());
    }

    #[test]
    fn a_container_whose_tag_was_pulled_again_is_still_found() {
        let ps = "4f2a9c1e0b7d\n\n  9e8d7c6b5a43  \n";
        assert_eq!(running_ids(ps), ["'4f2a9c1e0b7d'", "'9e8d7c6b5a43'"]);
        let json = r#"[{"Id":"4f2a9c1e0b7d","Name":"/pg","Image":"sha256:0b1c2d3e4f","Config":{"Image":"postgres:16","Env":[]},
            "HostConfig":{"NetworkMode":"bridge"},"NetworkSettings":{"Ports":{},"Networks":{"bridge":{"IPAddress":"172.17.0.2"}}}},
            {"Id":"9e8d7c6b5a43","Name":"/web","Image":"sha256:aa","Config":{"Image":"nginx","Env":[]},"HostConfig":{},"NetworkSettings":{}}]"#;
        let db = one(json);
        assert_eq!(db.container.as_deref(), Some("pg"));
        assert_eq!(db.engine, DbEngine::Postgres);
        assert_eq!(db.runtime, Some(Runtime::Docker));
    }

    #[test]
    fn rootless_podman_offers_only_published_ports() {
        let rootless = |ports: &str| {
            let json = container("postgres", &[], ports, BRIDGE);
            let mut all = found_in(&parse_inspect_all(&json).unwrap(), Runtime::Podman, true);
            all.remove(0)
        };
        let hidden = rootless(r#"{"5432/tcp":null}"#);
        assert!(hidden.rootless);
        assert_eq!(hidden.target, None);
        let published = rootless(r#"{"5432/tcp":[{"HostIp":"","HostPort":"15432"}]}"#);
        assert_eq!(published.target.unwrap().via, Via::Published);
    }

    #[test]
    fn podman_info_names_a_rootless_engine() {
        assert!(says_rootless("true\n"));
        assert!(!says_rootless("false\n"));
        assert!(!says_rootless(""));
    }

    #[test]
    fn a_container_reference_resolves_to_its_current_address() {
        let json = r#"[{"Id":"c","Name":"/orders","Config":{"Image":"postgres"},
            "NetworkSettings":{"Networks":{"zeta":{"IPAddress":"10.0.9.4"},"coolify":{"IPAddress":"10.0.1.9"}}}}]"#;
        assert_eq!(address_in(json, "orders").unwrap(), "10.0.1.9");

        let stopped = r#"[{"Id":"c","Name":"/orders","NetworkSettings":{"Networks":{"coolify":{"IPAddress":""}}}}]"#;
        assert!(address_in(stopped, "orders")
            .unwrap_err()
            .contains("orders"));
        assert!(address_in("[]", "orders").is_err());
        assert!(address_in("Error: no such object", "orders").is_err());
    }

    #[test]
    fn an_id_prefix_match_never_stands_in_for_a_missing_name() {
        let other = r#"[{"Id":"cafe1234","Name":"/billing","NetworkSettings":{"Networks":{"n":{"IPAddress":"10.0.2.2"}}}}]"#;
        assert!(address_in(other, "cafe").is_err());
    }

    #[test]
    fn coolify_deployment_stamps_are_dropped() {
        assert_eq!(
            deployment_base("db-x2k9q-20261206T131600"),
            Some("db-x2k9q")
        );
        assert_eq!(deployment_base("db-x2k9q-123456789012"), Some("db-x2k9q"));
        for name in [
            "x2k9q",
            "app-db-1",
            "db-x2k9q-2026T131600",
            "db-x2k9q-20261206T1316",
            "db-x2k9q-12345678901",
            "-20261206T131600",
        ] {
            assert_eq!(deployment_base(name), None, "{name}");
        }
    }

    #[test]
    fn a_redeployed_container_is_found_by_its_service_and_resource() {
        let running = "web-x2k9q-20261207T090000\ndb-x2k9q-20261207T090000\ndb-other-20261207T090000\ndb-x2k9q\n";
        assert_eq!(
            redeployed(running, "db-x2k9q-20261206T131600"),
            ["db-x2k9q-20261207T090000"]
        );
        assert_eq!(
            redeployed(
                "db-x2k9q-20261207T090000\ndb-x2k9q-123456789012",
                "db-x2k9q-20261206T131600"
            ),
            ["db-x2k9q-20261207T090000", "db-x2k9q-123456789012"]
        );
        assert!(redeployed(running, "db-x2k9q").is_empty());
        assert!(redeployed("db-x2k9q-20261206T131600", "db-x2k9q-20261206T131600").is_empty());
    }

    #[test]
    fn names_cannot_be_read_as_options() {
        assert_eq!(
            inspect_line(&[shell_quote("--latest")]),
            "docker inspect --type container -- '--latest'"
        );
    }

    #[test]
    fn resolve_errors_are_worded() {
        assert!(resolve_error("docker_timeout", "db").contains("in time"));
        assert!(resolve_error("docker_permission_denied", "db").contains("permission"));
        assert!(
            resolve_error("docker_failed: Error: No such container: db", "db")
                .starts_with("Container db was not found on its host: Error: No such container")
        );
    }

    #[test]
    fn a_container_reference_round_trips() {
        let r: ContainerRef =
            serde_json::from_str(r#"{"name":"pg","runtime":"podman","port":5432}"#).unwrap();
        assert_eq!(
            r,
            ContainerRef {
                name: "pg".into(),
                runtime: Runtime::Podman,
                port: 5432
            }
        );
        assert_eq!(
            serde_json::to_value(&r).unwrap(),
            serde_json::json!({"name":"pg","runtime":"podman","port":5432})
        );
    }

    #[test]
    fn engine_errors_have_codes() {
        assert_eq!(
            engine_error(
                Some(1),
                "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock"
            ),
            "docker_permission_denied"
        );
        assert_eq!(
            engine_error(Some(127), "sh: docker: command not found"),
            "docker_not_found"
        );
        assert_eq!(
            engine_error(
                Some(1),
                "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?"
            ),
            "docker_daemon_down"
        );
        assert_eq!(
            engine_error(Some(1), "Error: boom\n"),
            "docker_failed: Error: boom"
        );
    }

    #[tokio::test]
    async fn the_jump_host_and_the_host_each_ask_their_code() {
        use crate::port_forward::test_ssh::{serve_code_gate, served_key, CODE};
        use crate::ssh::auth_prompt::answering;

        let (jump_port, host_port) = (serve_code_gate().await, serve_code_gate().await);
        let at = |port| JumpHostConnect {
            host: LOOPBACK.into(),
            port,
            username: "u".into(),
            password: Some("p".into()),
            private_key: None,
            passphrase: None,
            auth_timeout_secs: None,
        };
        let known_hosts = Arc::new(KnownHostsStore::pinned(&[
            (LOOPBACK, jump_port, &served_key()),
            (LOOPBACK, host_port, &served_key()),
        ]));
        let (ask, asked) = answering(|_| Some(vec![CODE.into()]));
        let steps = std::sync::Mutex::new(Vec::new());
        let step = |kind: SshStep, detail: String| {
            steps.lock().unwrap().push(format!("{kind:?} {detail}"))
        };
        let progress = Progress {
            ask: Some(&ask),
            step: &step,
        };

        let (_, hops) = reach(
            &at(host_port),
            &[at(jump_port)],
            &HopRoute::default(),
            false,
            &known_hosts,
            &progress,
        )
        .await
        .unwrap();

        assert_eq!(hops.len(), 1);
        let asked = asked.lock().unwrap();
        let askers: Vec<_> = asked.iter().map(|e| e.hop.jump_index).collect();
        assert_eq!(askers, [Some(0), None]);
        assert_eq!(asked[0].hop.port, jump_port);
        assert_eq!(
            steps.into_inner().unwrap(),
            [
                format!("TcpConnected {LOOPBACK}:{jump_port} (jump 1)"),
                format!("Authenticating u@{LOOPBACK}"),
            ]
        );
    }
}
