//! Databases installed on the host itself, outside any container.

use std::net::{Ipv4Addr, Ipv6Addr};
use std::time::Duration;

use voltius_db::Engine as DbEngine;

use super::discover::{
    tls_for, Discovery, FoundDatabase, FoundKind, Secret, Target, Via, NO_ENGINE,
};
use crate::ssh::exec::{run_captured_with_stdin, sh_c, Captured};
use crate::ssh::session::Machine;

const LOOPBACK: &str = "127.0.0.1";
/// Every PostgreSQL server has it, and PUBLIC may connect to it unless an admin revoked that.
const PG_MAINTENANCE_DB: &str = "postgres";
/// Later sections override earlier ones, as the mariadb and mysql clients read them.
const CLIENT_SECTIONS: &[&str] = &["client", "mysql", "mariadb-client"];

/// A TCP port something listens on, with the process when the listing may name it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listener {
    pub host: String,
    pub port: u16,
    pub process: Option<String>,
    pub pid: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Login {
    pub user: String,
    pub password: Secret,
}

fn local_host(addr: &str) -> String {
    let addr = addr.trim_start_matches('[').trim_end_matches(']');
    let addr = addr.split('%').next().unwrap_or(addr);
    let addr = addr.strip_prefix("::ffff:").unwrap_or(addr);
    match addr {
        "0.0.0.0" | "*" | "::" | "127.0.0.1" | "::1" => LOOPBACK.to_string(),
        ip => ip.to_string(),
    }
}

fn split_port(local: &str) -> Option<(&str, u16)> {
    let (addr, port) = local.rsplit_once(':')?;
    Some((addr, port.parse().ok()?))
}

/// The kernel prints each 32-bit word in host order; the hosts searched are little-endian.
fn proc_address(hex: &str) -> Option<String> {
    let bytes = (0..hex.len())
        .step_by(8)
        .map(|i| u32::from_str_radix(hex.get(i..i + 8)?, 16).ok())
        .collect::<Option<Vec<u32>>>()?
        .into_iter()
        .flat_map(u32::to_le_bytes)
        .collect::<Vec<u8>>();
    match bytes.len() {
        4 => Some(Ipv4Addr::from(<[u8; 4]>::try_from(bytes).ok()?).to_string()),
        16 => Some(Ipv6Addr::from(<[u8; 16]>::try_from(bytes).ok()?).to_string()),
        _ => None,
    }
}

fn leading_number(text: &str) -> Option<u32> {
    text.split(|c: char| !c.is_ascii_digit())
        .next()?
        .parse()
        .ok()
}

/// A listening socket from a line of `ss -ltnp`, `netstat -ltn[p]` or `/proc/net/tcp{,6}`.
fn socket(line: &str) -> Option<Listener> {
    let fields: Vec<&str> = line.split_whitespace().collect();
    let at = |addr: &str, port, process: Option<&str>, pid| Listener {
        host: local_host(addr),
        port,
        process: process.map(|p| p.trim_end_matches(':').to_string()),
        pid,
    };
    match *fields.first()? {
        "LISTEN" => {
            let (addr, port) = split_port(fields.get(3)?)?;
            let users = fields.iter().find_map(|f| f.strip_prefix("users:((\""));
            let process = users.and_then(|rest| rest.split('"').next());
            let pid = users
                .and_then(|rest| rest.split("pid=").nth(1))
                .and_then(leading_number);
            Some(at(addr, port, process, pid))
        }
        "tcp" | "tcp4" | "tcp6" if fields.get(5) == Some(&"LISTEN") => {
            let (addr, port) = split_port(fields.get(3)?)?;
            let (pid, process) = fields.get(6).and_then(|p| p.split_once('/')).unzip();
            Some(at(addr, port, process, pid.and_then(leading_number)))
        }
        slot if slot.ends_with(':') && fields.get(3) == Some(&"0A") => {
            let (addr, port) = fields.get(1)?.split_once(':')?;
            let port = u16::from_str_radix(port, 16).ok()?;
            Some(at(&proc_address(addr)?, port, None, None))
        }
        _ => None,
    }
}

/// The same process (or, without process names, the same port) on several addresses is one server,
/// reached on loopback when it listens there.
pub fn listeners(listing: &str) -> Vec<Listener> {
    let mut found: Vec<Listener> = Vec::new();
    for socket in listing.lines().filter_map(socket) {
        let same_server = |l: &Listener| l.port == socket.port && l.pid == socket.pid;
        match found.iter_mut().find(|l| same_server(l)) {
            Some(known) if socket.host == LOOPBACK => known.host = socket.host,
            Some(_) => {}
            None => found.push(socket),
        }
    }
    found
}

/// The engine behind a listener: its process name, else a PostgreSQL socket file on its port, else the engine's standard port.
pub(crate) fn engine_of(listener: &Listener, facts: &HostFacts) -> Option<DbEngine> {
    let mysql = if facts.mariadbd_installed {
        DbEngine::Mariadb
    } else {
        DbEngine::Mysql
    };
    match listener.process.as_deref() {
        Some("mariadbd") => Some(DbEngine::Mariadb),
        Some("mysqld") => Some(mysql),
        Some("postgres") => Some(DbEngine::Postgres),
        Some("sqlservr") => Some(DbEngine::Mssql),
        Some(_) => None,
        None if facts.pg_sockets.contains(&listener.port) => Some(DbEngine::Postgres),
        None => match listener.port {
            3306 => Some(mysql),
            5432 => Some(DbEngine::Postgres),
            1433 => Some(DbEngine::Mssql),
            _ => None,
        },
    }
}

/// Only the port number says what it is: a container's published port looks the same.
fn named_by_port_only(listener: &Listener, facts: &HostFacts) -> bool {
    listener.process.is_none() && !facts.pg_sockets.contains(&listener.port)
}

fn unquote(value: &str) -> &str {
    let v = value.trim();
    for q in ['"', '\''] {
        if let Some(inner) = v.strip_prefix(q).and_then(|s| s.strip_suffix(q)) {
            return inner;
        }
    }
    v
}

/// The login `~/.my.cnf` gives the mariadb and mysql clients, if it carries a password.
pub fn my_cnf_login(cnf: &str, ssh_user: &str) -> Option<Login> {
    let (mut user, mut password) = (None, None);
    let mut reading = false;
    for line in cnf.lines().map(str::trim) {
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if let Some(section) = line.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            reading = CLIENT_SECTIONS.contains(&section.trim());
            continue;
        }
        let Some((key, value)) = line.split_once('=').filter(|_| reading) else {
            continue;
        };
        match key.trim() {
            "user" => user = Some(unquote(value).to_string()),
            "password" => password = Some(unquote(value).to_string()),
            _ => {}
        }
    }
    Some(Login {
        user: user.unwrap_or_else(|| ssh_user.to_string()),
        password: password?.into(),
    })
}

/// Splits a `.pgpass` line at unescaped colons, resolving `\:` and `\\`.
fn pgpass_fields(line: &str) -> Vec<String> {
    let (mut fields, mut field) = (Vec::new(), String::new());
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => field.extend(chars.next()),
            ':' => fields.push(std::mem::take(&mut field)),
            c => field.push(c),
        }
    }
    fields.push(field);
    fields
}

/// The first `~/.pgpass` entry for a local server on `port`, and the database it signs in to.
pub fn pgpass_login(pgpass: &str, port: u16) -> Option<(Login, String)> {
    let port = port.to_string();
    pgpass
        .lines()
        .filter(|l| !l.trim_start().starts_with('#'))
        .map(pgpass_fields)
        .find_map(|f| {
            let [host, p, db, user, password] = <[String; 5]>::try_from(f).ok()?;
            let local = matches!(host.as_str(), "localhost" | LOOPBACK | "*");
            let database = if db == "*" {
                PG_MAINTENANCE_DB.to_string()
            } else {
                db
            };
            (local && (p == "*" || p == port)).then_some((
                Login {
                    user,
                    password: password.into(),
                },
                database,
            ))
        })
}

const COMMAND_TIMEOUT: Duration = Duration::from_secs(15);
/// One run collects everything the search needs; a header line opens each part.
/// Each header starts on a line of its own: a file without a final newline must not swallow the next one.
/// MariaDB before 10.4 runs as `mysqld`, and RHEL keeps `mariadbd` in `/usr/libexec`.
/// BusyBox hosts have no `ss`, and some no `netstat` either: the kernel's own table names no process.
/// `sudo -n` only for sudo/wheel/admin members: sudo reports anyone else to root as an incident.
const FACTS_SCRIPT: &str = r#"printf '\n@@uid\n'; id -u
printf '\n@@user\n'; id -un
printf '\n@@mariadbd\n'; { command -v mariadbd || [ -x /usr/sbin/mariadbd ] || [ -x /usr/libexec/mariadbd ] || for m in mysqld /usr/sbin/mysqld /usr/libexec/mysqld; do "$m" --version 2>/dev/null; done | grep -qi mariadb; } >/dev/null 2>&1 && echo yes
printf '\n@@listen\n'; { if command -v ss; then l='ss -ltnp'; elif command -v netstat; then l='netstat -ltnp'; else l=; fi >/dev/null 2>&1
if [ -z "$l" ]; then false
elif [ "$(id -u)" = 0 ]; then $l
else case " $(id -Gn) " in *" sudo "*|*" wheel "*|*" admin "*) sudo -n $l || $l;; *) $l;; esac; fi || netstat -ltn || cat /proc/net/tcp /proc/net/tcp6; } 2>/dev/null
printf '\n@@proxies\n'; { for f in $(grep -ls docker-proxy /proc/[0-9]*/cmdline); do tr '\0' ' ' <"$f"; echo; done; } 2>/dev/null
printf '\n@@pgsock\n'; for s in /run/postgresql/.s.PGSQL.* /var/run/postgresql/.s.PGSQL.* /tmp/.s.PGSQL.*; do [ -S "$s" ] && echo "${s##*.}"; done
printf '\n@@mycnf\n'; cat ~/.my.cnf 2>/dev/null
printf '\n@@pgpass\n'; cat ~/.pgpass 2>/dev/null
true"#;

/// What the host says about itself, from [`FACTS_SCRIPT`].
#[derive(Clone, Default)]
pub(crate) struct HostFacts {
    pub mariadbd_installed: bool,
    pub ssh_user: String,
    pub listening: String,
    /// `docker-proxy` command lines, which name the host ports it forwards without root.
    pub proxies: String,
    /// Ports with a PostgreSQL socket file on the host, readable without root.
    pub pg_sockets: Vec<u16>,
    pub my_cnf: String,
    pub pgpass: String,
}

pub(crate) fn parse_facts(out: &str) -> Option<HostFacts> {
    let mut parts: Vec<(&str, String)> = Vec::new();
    for line in out.lines() {
        match line.strip_prefix("@@") {
            Some(name) => parts.push((name, String::new())),
            None => {
                if let Some((_, text)) = parts.last_mut() {
                    text.push_str(line);
                    text.push('\n');
                }
            }
        }
    }
    let part = |name: &str| {
        parts
            .iter()
            .find(|(n, _)| *n == name)
            .map(|(_, t)| t.clone())
    };
    part("uid")?;
    let pg_sockets = part("pgsock")
        .unwrap_or_default()
        .lines()
        .filter_map(|l| l.trim().parse().ok())
        .collect();
    Some(HostFacts {
        mariadbd_installed: part("mariadbd").is_some_and(|t| t.trim() == "yes"),
        ssh_user: part("user").unwrap_or_default().trim().to_string(),
        listening: part("listen").unwrap_or_default(),
        proxies: part("proxies").unwrap_or_default(),
        pg_sockets,
        my_cnf: part("mycnf").unwrap_or_default(),
        pgpass: part("pgpass").unwrap_or_default(),
    })
}

/// The values reach these scripts as `$1…`; the password comes on stdin, so no process list shows it.
const PG_PROBE: &str = r#"IFS= read -r PGPASSWORD; export PGPASSWORD; psql -X -w -h "$1" -p "$2" -U "$3" -d "$4" -Atc 'SELECT 1' </dev/null"#;
const MY_PROBE: &str = r#"IFS= read -r MYSQL_PWD; export MYSQL_PWD; c=$(command -v "$4" || command -v mysql) && "$c" --no-defaults -h "$1" -P "$2" -u "$3" -N -e 'SELECT 1' </dev/null"#;

/// Signs in over TCP as the saved host will: the script and its `$1…` arguments.
pub(crate) fn probe_command(
    engine: DbEngine,
    host: &str,
    port: u16,
    database: Option<&str>,
    login: &Login,
) -> (&'static str, Vec<String>) {
    let mut args = vec![host.to_string(), port.to_string(), login.user.clone()];
    if engine == DbEngine::Postgres {
        args.push(database.unwrap_or(PG_MAINTENANCE_DB).to_string());
        return (PG_PROBE, args);
    }
    args.push(client(engine).to_string());
    (MY_PROBE, args)
}

fn client(engine: DbEngine) -> &'static str {
    match engine {
        DbEngine::Mysql => "mysql",
        _ => "mariadb",
    }
}

async fn run(
    host: &Machine,
    script: &str,
    args: &[String],
    stdin: Option<&[u8]>,
) -> Option<Captured> {
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let line = sh_c(script, &args);
    tokio::time::timeout(
        COMMAND_TIMEOUT,
        run_captured_with_stdin(&host.handle, &line, stdin),
    )
    .await
    .ok()?
    .ok()
}

pub(crate) async fn host_facts(host: &Machine) -> Option<HostFacts> {
    let out = run(host, FACTS_SCRIPT, &[], None).await?;
    parse_facts(&out.stdout_text())
}

async fn login_works(host: &Machine, server: &Server) -> bool {
    let Some(login) = &server.login else {
        return false;
    };
    let (script, args) = probe_command(
        server.engine,
        &server.listener.host,
        server.listener.port,
        server.database.as_deref(),
        login,
    );
    let stdin = format!("{}\n", &*login.password);
    run(host, script, &args, Some(stdin.as_bytes()))
        .await
        .is_some_and(|out| out.code == Some(0))
}

/// LXC shells and hosts without a POSIX shell are not searched: what runs there is not on `127.0.0.1` of the SSH host.
pub(crate) fn searchable(inside: Option<&str>, platform: Option<&str>) -> bool {
    inside.is_none() && platform.is_none()
}

/// docker-proxy names the ports it forwards even when the container search failed.
fn container_ports(containers: &[FoundDatabase], proxies: &str) -> Vec<(String, u16)> {
    let found = containers
        .iter()
        .filter_map(|c| c.target.as_ref())
        .filter(|t| matches!(t.via, Via::HostNetwork | Via::Published))
        .map(|t| (local_host(&t.host), t.port));
    found.chain(proxied(proxies)).collect()
}

fn proxied(cmdlines: &str) -> Vec<(String, u16)> {
    cmdlines
        .lines()
        .filter_map(|line| {
            let args: Vec<&str> = line.split_whitespace().collect();
            let program = args.first()?.rsplit('/').next()?;
            let flag = |name: &str| {
                let at = args
                    .iter()
                    .position(|a| a.trim_start_matches('-') == name)?;
                args.get(at + 1).copied()
            };
            if program != "docker-proxy" || flag("proto").is_some_and(|p| p != "tcp") {
                return None;
            }
            let port = flag("host-port")?.parse().ok()?;
            Some((local_host(flag("host-ip").unwrap_or("0.0.0.0")), port))
        })
        .collect()
}

/// Listeners no container holds; those are left out before anything is probed.
pub(crate) fn free_listeners(found: Vec<Listener>, taken: &[(String, u16)]) -> Vec<Listener> {
    found
        .into_iter()
        .filter(|l| {
            !taken
                .iter()
                .any(|(host, port)| *host == l.host && *port == l.port)
        })
        .collect()
}

/// A login from the client files is kept only if it signs in.
#[derive(Debug, Clone)]
pub(crate) struct Server {
    pub listener: Listener,
    pub engine: DbEngine,
    pub database: Option<String>,
    pub login: Option<Login>,
    pub uncertain: bool,
}

/// `containers_known`: the container search ran, or the host has no container engine.
pub(crate) fn servers(
    listeners: Vec<Listener>,
    facts: &HostFacts,
    containers_known: bool,
) -> Vec<Server> {
    listeners
        .into_iter()
        .filter_map(|listener| {
            let engine = engine_of(&listener, facts)?;
            let (login, database) = match engine {
                DbEngine::Postgres => match pgpass_login(&facts.pgpass, listener.port) {
                    Some((login, database)) => (Some(login), Some(database)),
                    None => (None, Some(PG_MAINTENANCE_DB.to_string())),
                },
                DbEngine::Mysql | DbEngine::Mariadb => {
                    (my_cnf_login(&facts.my_cnf, &facts.ssh_user), None)
                }
                _ => (None, None),
            };
            let uncertain = !containers_known && named_by_port_only(&listener, facts);
            Some(Server {
                listener,
                engine,
                database,
                login,
                uncertain,
            })
        })
        .collect()
}

/// One row per server; the explorer lists the databases its login can open.
pub(crate) fn native_row(server: Server) -> FoundDatabase {
    let Server {
        listener,
        engine,
        database,
        login,
        uncertain,
    } = server;
    let name = format!("{engine:?}").to_lowercase();
    let (username, password) = login.map(|l| (l.user, l.password)).unzip();
    FoundDatabase {
        id: format!("native:{name}:{}:{}", listener.host, listener.port),
        kind: FoundKind::Native,
        container: None,
        image: None,
        runtime: None,
        process: listener.process,
        rootless: false,
        engine,
        tls_mode: tls_for(engine),
        label: None,
        target: Some(Target {
            host: listener.host,
            port: listener.port,
            via: Via::Native,
            network: None,
        }),
        database,
        username,
        password,
        password_file: None,
        uncertain,
    }
}

/// A host without a container engine still shows what is installed on it.
/// A container error that leaves native rows to show travels with them, so the dialog can still say it.
pub(crate) fn merge(
    containers: Result<Vec<FoundDatabase>, String>,
    native: Vec<FoundDatabase>,
) -> Result<Discovery, String> {
    let (found, container_error) = match containers {
        Ok(mut rows) => {
            rows.extend(native);
            (rows, None)
        }
        Err(e) if e == NO_ENGINE => (native, None),
        Err(e) if !native.is_empty() => (native, Some(e)),
        Err(e) => return Err(e),
    };
    Ok(Discovery {
        found,
        container_error,
    })
}

/// Native database servers on `host`; nothing when its shell runs in an LXC or the host can't be read.
pub async fn discover_native(
    host: &Machine,
    containers: &Result<Vec<FoundDatabase>, String>,
) -> Vec<FoundDatabase> {
    if !searchable(host.inside.as_deref(), host.platform) {
        return Vec::new();
    }
    let Some(facts) = host_facts(host).await else {
        return Vec::new();
    };
    let (found, known) = match containers {
        Ok(rows) => (rows.as_slice(), true),
        Err(e) => (&[][..], e == NO_ENGINE),
    };
    let free = free_listeners(
        listeners(&facts.listening),
        &container_ports(found, &facts.proxies),
    );
    let mut rows = Vec::new();
    for mut server in servers(free, &facts, known) {
        if !login_works(host, &server).await {
            server.login = None;
        }
        rows.push(native_row(server));
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::docker::discover::{FoundKind, Target, Via};

    const SS: &str = "\
LISTEN 0      4096       127.0.0.1:23700      0.0.0.0:*    users:((\"docker-proxy\",pid=1032483,fd=8))
LISTEN 0      200        127.0.0.1:5432       0.0.0.0:*    users:((\"postgres\",pid=1698,fd=7))
LISTEN 0      100        127.0.0.1:3306       0.0.0.0:*    users:((\"mariadbd\",pid=1149,fd=842))
LISTEN 0      4096       10.66.0.1:9104       0.0.0.0:*    users:((\"mysqld_exporter\",pid=3851,fd=3))
LISTEN 0      4096       10.66.0.1:9187       0.0.0.0:*    users:((\"postgres_export\",pid=3074,fd=4))
LISTEN 0      200            [::1]:5432          [::]:*    users:((\"postgres\",pid=1698,fd=6))
";

    fn listener(host: &str, port: u16, process: Option<&str>) -> Listener {
        Listener {
            host: host.into(),
            port,
            process: process.map(Into::into),
            pid: None,
        }
    }

    fn shape(l: &Listener) -> (&str, u16, Option<&str>) {
        (l.host.as_str(), l.port, l.process.as_deref())
    }

    #[test]
    fn listeners_merge_v4_v6_and_normalise() {
        let found = listeners(SS);
        let shapes: Vec<_> = found.iter().map(shape).collect();
        let postgres = ("127.0.0.1", 5432, Some("postgres"));
        assert_eq!(shapes.iter().filter(|s| **s == postgres).count(), 1);
        assert!(shapes.contains(&("10.66.0.1", 9104, Some("mysqld_exporter"))));
        assert!(shapes.contains(&("127.0.0.1", 3306, Some("mariadbd"))));
        assert_eq!(found.len(), 5);
        assert_eq!(
            found.iter().find(|l| l.port == 3306).unwrap().pid,
            Some(1149)
        );
    }

    #[test]
    fn one_server_on_two_addresses_is_one_listener() {
        let ss = "LISTEN 0 1 10.0.0.5:5432 0.0.0.0:* users:((\"postgres\",pid=7,fd=5))\nLISTEN 0 1 127.0.0.1:5432 0.0.0.0:* users:((\"postgres\",pid=7,fd=6))\n";
        let shapes: Vec<_> = listeners(ss)
            .iter()
            .map(|l| shape(l).0.to_string())
            .collect();
        assert_eq!(shapes, ["127.0.0.1"]);
        let bare = "LISTEN 0 1 10.0.0.5:5432 0.0.0.0:*\nLISTEN 0 1 127.0.0.1:5432 0.0.0.0:*\n";
        let hosts: Vec<_> = listeners(bare).into_iter().map(|l| l.host).collect();
        assert_eq!(hosts, ["127.0.0.1"]);
        let only_remote = "LISTEN 0 1 10.0.0.5:5432 0.0.0.0:* users:((\"postgres\",pid=7,fd=5))\n";
        assert_eq!(listeners(only_remote)[0].host, "10.0.0.5");
    }

    #[test]
    fn different_servers_on_one_port_stay_apart() {
        let ss = "LISTEN 0 1 10.0.0.5:5432 0.0.0.0:* users:((\"postgres\",pid=7,fd=5))\nLISTEN 0 1 10.0.0.6:5432 0.0.0.0:* users:((\"postgres\",pid=9,fd=5))\n";
        assert_eq!(listeners(ss).len(), 2);
    }

    #[test]
    fn wildcard_addresses_mean_loopback() {
        let ss = "LISTEN 0 80 0.0.0.0:3306 0.0.0.0:*\nLISTEN 0 80 *:5433 *:*\nLISTEN 0 80 [::]:5434 [::]:*\n";
        let hosts: Vec<_> = listeners(ss)
            .into_iter()
            .map(|l| (l.host, l.port, l.process))
            .collect();
        assert_eq!(
            hosts,
            [
                ("127.0.0.1".to_string(), 3306, None),
                ("127.0.0.1".to_string(), 5433, None),
                ("127.0.0.1".to_string(), 5434, None),
            ]
        );
    }

    fn with_mariadbd(installed: bool) -> HostFacts {
        HostFacts {
            mariadbd_installed: installed,
            ..HostFacts::default()
        }
    }

    #[test]
    fn docker_proxy_and_exporters_are_not_databases() {
        for process in ["docker-proxy", "mysqld_exporter", "postgres_export"] {
            assert_eq!(
                engine_of(
                    &listener("127.0.0.1", 5432, Some(process)),
                    &with_mariadbd(true)
                ),
                None,
                "{process}"
            );
        }
    }

    #[test]
    fn mariadbd_is_mariadb() {
        let l = listener("127.0.0.1", 3306, Some("mariadbd"));
        assert_eq!(
            engine_of(&l, &with_mariadbd(false)),
            Some(DbEngine::Mariadb)
        );
    }

    #[test]
    fn mysqld_follows_the_installed_server() {
        let l = listener("127.0.0.1", 3306, Some("mysqld"));
        assert_eq!(engine_of(&l, &with_mariadbd(true)), Some(DbEngine::Mariadb));
        assert_eq!(engine_of(&l, &with_mariadbd(false)), Some(DbEngine::Mysql));
    }

    #[test]
    fn bare_3306_with_mariadbd_is_mariadb() {
        let l = listener("127.0.0.1", 3306, None);
        assert_eq!(engine_of(&l, &with_mariadbd(true)), Some(DbEngine::Mariadb));
        assert_eq!(engine_of(&l, &with_mariadbd(false)), Some(DbEngine::Mysql));
    }

    #[test]
    fn bare_standard_ports_name_their_engine() {
        let none = HostFacts::default();
        let bare = |port| engine_of(&listener("127.0.0.1", port, None), &none);
        assert_eq!(bare(5432), Some(DbEngine::Postgres));
        assert_eq!(bare(1433), Some(DbEngine::Mssql));
        assert_eq!(bare(8080), None);
        assert_eq!(bare(5433), None);
        assert_eq!(bare(33060), None);
    }

    #[test]
    fn sql_server_is_known_by_its_process() {
        let l = listener("127.0.0.1", 14330, Some("sqlservr"));
        assert_eq!(engine_of(&l, &HostFacts::default()), Some(DbEngine::Mssql));
    }

    #[test]
    fn a_postgres_socket_file_names_a_bare_port() {
        let facts = HostFacts {
            pg_sockets: vec![5433],
            ..HostFacts::default()
        };
        let l = listener("127.0.0.1", 5433, None);
        assert_eq!(engine_of(&l, &facts), Some(DbEngine::Postgres));
        assert!(!named_by_port_only(&l, &facts));
        assert!(named_by_port_only(
            &listener("127.0.0.1", 5432, None),
            &facts
        ));
        assert!(!named_by_port_only(
            &listener("127.0.0.1", 5432, Some("postgres")),
            &facts
        ));
    }

    fn login(user: &str, password: &str) -> Option<Login> {
        Some(Login {
            user: user.into(),
            password: password.into(),
        })
    }

    #[test]
    fn client_section_login() {
        let cnf = "[client]\nuser = admin\npassword = s3cret\n";
        assert_eq!(my_cnf_login(cnf, "root"), login("admin", "s3cret"));
    }

    #[test]
    fn later_section_wins() {
        let cnf = "[client]\nuser=a\npassword=one\n[mysql]\npassword=two\n";
        assert_eq!(my_cnf_login(cnf, "root"), login("a", "two"));
    }

    #[test]
    fn quoted_password_unquoted() {
        let cnf = "[mariadb-client]\nuser=\"admin\"\npassword='p w#1'\n";
        assert_eq!(my_cnf_login(cnf, "root"), login("admin", "p w#1"));
    }

    #[test]
    fn dump_only_cnf_gives_no_login() {
        let cnf = "[mariadb-dump]\nuser=srh_checklisten\npassword=x\n";
        assert_eq!(my_cnf_login(cnf, "root"), None);
    }

    #[test]
    fn cnf_without_user_uses_ssh_user() {
        let cnf = "# comment\n[client]\npassword=pw\n";
        assert_eq!(my_cnf_login(cnf, "deploy"), login("deploy", "pw"));
    }

    #[test]
    fn pgpass_first_local_entry_for_the_port() {
        let pgpass =
            "# local\nother:5432:*:x:no\nlocalhost:5432:app:alice:first\n*:*:*:bob:second\n";
        assert_eq!(
            pgpass_login(pgpass, 5432),
            login("alice", "first").map(|l| (l, "app".to_string()))
        );
        assert_eq!(
            pgpass_login(pgpass, 5433),
            login("bob", "second").map(|l| (l, "postgres".to_string()))
        );
    }

    #[test]
    fn pgpass_escapes() {
        let pgpass = "127.0.0.1:5432:app:alice:pa\\:ss\\\\word\n";
        assert_eq!(
            pgpass_login(pgpass, 5432).map(|(l, _)| l),
            login("alice", "pa:ss\\word")
        );
    }

    #[test]
    fn pgpass_other_port_no_match() {
        let pgpass = "localhost:5433:*:alice:pw\n";
        assert_eq!(pgpass_login(pgpass, 5432), None);
    }

    #[test]
    fn probe_values_reach_the_script_as_arguments() {
        let l = Login {
            user: "o'brien; rm -rf ~".into(),
            password: "top secret".into(),
        };
        for engine in [DbEngine::Mariadb, DbEngine::Mysql, DbEngine::Postgres] {
            let (script, args) = probe_command(engine, "10.66.0.1", 3306, Some("a$(id)"), &l);
            assert!(script.starts_with("IFS= read -r "), "{script}");
            assert!(
                !script.contains("brien") && !script.contains("10.66"),
                "{script}"
            );
            assert!(!args.iter().any(|a| a.contains("top secret")), "{args:?}");
            assert_eq!(args[..3], ["10.66.0.1", "3306", "o'brien; rm -rf ~"]);
            let refs: Vec<&str> = args.iter().map(String::as_str).collect();
            let line = crate::ssh::exec::sh_c(script, &refs);
            assert!(!line.contains("top secret"), "{line}");
        }
        let (_, pg) = probe_command(DbEngine::Postgres, "127.0.0.1", 5432, None, &l);
        assert_eq!(pg[3], "postgres");
        let (_, maria) = probe_command(DbEngine::Mariadb, "127.0.0.1", 3306, Some("x"), &l);
        assert_eq!(maria[3], "mariadb");
        let (_, mysql) = probe_command(DbEngine::Mysql, "127.0.0.1", 3306, None, &l);
        assert_eq!(mysql[3], "mysql");
    }

    #[test]
    fn mysql_probe_ignores_option_files_and_falls_back_to_mysql() {
        assert!(MY_PROBE.contains("\"$c\" --no-defaults -h"));
        assert!(MY_PROBE.contains("command -v \"$4\" || command -v mysql"));
        assert!(PG_PROBE.contains("psql -X -w"));
    }

    #[test]
    fn tls_for_matches_rules() {
        use voltius_db::TlsMode;
        assert_eq!(
            super::super::discover::tls_for(DbEngine::Postgres),
            TlsMode::Disable
        );
        assert_eq!(
            super::super::discover::tls_for(DbEngine::Mariadb),
            TlsMode::Disable
        );
        assert_eq!(
            super::super::discover::tls_for(DbEngine::Mysql),
            TlsMode::NoVerify
        );
    }

    #[test]
    fn facts_read_their_sections() {
        let out = "@@uid\n0\n@@user\nroot\n@@mariadbd\nyes\n@@listen\nLISTEN 0 1 127.0.0.1:3306 0.0.0.0:*\n@@proxies\n/usr/bin/docker-proxy -proto tcp\n@@pgsock\n5432\n5433\n5432\nlock\n@@mycnf\n[client]\npassword=x\n@@pgpass\n";
        let facts = parse_facts(out).unwrap();
        assert!(facts.mariadbd_installed);
        assert_eq!(facts.ssh_user, "root");
        assert_eq!(
            facts.listening.trim(),
            "LISTEN 0 1 127.0.0.1:3306 0.0.0.0:*"
        );
        assert_eq!(facts.proxies.trim(), "/usr/bin/docker-proxy -proto tcp");
        assert_eq!(facts.pg_sockets, [5432, 5433, 5432]);
        assert_eq!(facts.my_cnf.trim(), "[client]\npassword=x");
        assert_eq!(facts.pgpass, "");
        let plain = parse_facts(
            "@@uid\n1000\n@@user\ndeploy\n@@mariadbd\n@@listen\n@@proxies\n@@pgsock\n@@mycnf\n@@pgpass\n",
        )
        .unwrap();
        assert!(!plain.mariadbd_installed);
        assert!(plain.pg_sockets.is_empty());
        assert!(parse_facts("sh: not found").is_none());
    }

    #[test]
    fn sudo_is_tried_only_by_sudo_group_members() {
        assert!(FACTS_SCRIPT.contains(
            r#"case " $(id -Gn) " in *" sudo "*|*" wheel "*|*" admin "*) sudo -n $l || $l;;"#
        ));
        assert_eq!(FACTS_SCRIPT.matches("sudo -n").count(), 1);
        assert!(!FACTS_SCRIPT.contains("grep -qw"));
        assert!(!FACTS_SCRIPT.contains("ss -H"));
    }

    #[test]
    fn the_listing_falls_back_from_ss_to_netstat_to_the_kernel_table() {
        assert!(FACTS_SCRIPT.contains(
            "if command -v ss; then l='ss -ltnp'; elif command -v netstat; then l='netstat -ltnp'"
        ));
        assert!(FACTS_SCRIPT.contains("|| netstat -ltn || cat /proc/net/tcp /proc/net/tcp6;"));
    }

    const NETSTAT_ROOT: &str = "\
Active Internet connections (only servers)
Proto Recv-Q Send-Q Local Address           Foreign Address         State       PID/Program name
tcp        0      0 127.0.0.1:5432          0.0.0.0:*               LISTEN      1698/postgres
tcp        0      0 0.0.0.0:3306            0.0.0.0:*               LISTEN      1149/mariadbd
tcp        0      0 0.0.0.0:15432           0.0.0.0:*               LISTEN      2210/docker-proxy
tcp6       0      0 ::1:5432                :::*                    LISTEN      1698/postgres
tcp6       0      0 :::3306                 :::*                    LISTEN      1149/mariadbd
";

    #[test]
    fn net_tools_netstat_names_processes() {
        let found = listeners(NETSTAT_ROOT);
        let shapes: Vec<_> = found.iter().map(|l| (shape(l), l.pid)).collect();
        assert_eq!(
            shapes,
            [
                (("127.0.0.1", 5432, Some("postgres")), Some(1698)),
                (("127.0.0.1", 3306, Some("mariadbd")), Some(1149)),
                (("127.0.0.1", 15432, Some("docker-proxy")), Some(2210)),
            ]
        );
    }

    #[test]
    fn netstat_without_root_names_no_process() {
        let netstat = "\
(Not all processes could be identified, non-owned process info
 will not be shown, you would have to be root to see it all.)
Active Internet connections (only servers)
Proto Recv-Q Send-Q Local Address           Foreign Address         State       PID/Program name
tcp        0      0 10.0.0.5:5432           0.0.0.0:*               LISTEN      -
tcp6       0      0 :::5432                 :::*                    LISTEN      -
tcp6       0      0 ::ffff:10.0.0.7:3306    :::*                    LISTEN      -
tcp        0      0 0.0.0.0:22              0.0.0.0:*               LISTEN      901/sshd: deploy
";
        let found = listeners(netstat);
        let shapes: Vec<_> = found.iter().map(|l| (shape(l), l.pid)).collect();
        assert_eq!(
            shapes,
            [
                (("127.0.0.1", 5432, None), None),
                (("10.0.0.7", 3306, None), None),
                (("127.0.0.1", 22, Some("sshd")), Some(901)),
            ]
        );
    }

    #[test]
    fn busybox_netstat_without_pids() {
        let netstat = "\
Active Internet connections (only servers)
Proto Recv-Q Send-Q Local Address           Foreign Address         State
tcp        0      0 0.0.0.0:5432            0.0.0.0:*               LISTEN
tcp        0      0 :::5432                 :::*                    LISTEN
tcp        0      0 127.0.0.1:3306          0.0.0.0:*               LISTEN
tcp        0      0 10.0.0.5:41234          10.0.0.9:5432           ESTABLISHED
";
        let found = listeners(netstat);
        let shapes: Vec<_> = found.iter().map(shape).collect();
        assert_eq!(
            shapes,
            [("127.0.0.1", 5432, None), ("127.0.0.1", 3306, None)]
        );
    }

    #[test]
    fn the_kernel_table_is_read_without_any_tool() {
        let table = "\
  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:1538 00000000:0000 0A 00000000:00000000 00:00000000 00000000   113        0 23456 1 0000000000000000 100 0 0 10 0
   1: 0500000A:0CEA 00000000:0000 0A 00000000:00000000 00:00000000 00000000   999        0 23457 1 0000000000000000 100 0 0 10 0
   2: 0500000A:A1B2 0900000A:1538 01 00000000:00000000 00:00000000 00000000  1000        0 23458 1 0000000000000000 20 4 30 10 -1
  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000000000000000000001000000:1538 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000   113        0 23459 1 0000000000000000 100 0 0 10 0
   1: 00000000000000000000000000000000:0599 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 23460 1 0000000000000000 100 0 0 10 0
   2: 0000000000000000FFFF00000700000A:0CEB 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 23461 1 0000000000000000 100 0 0 10 0
";
        let found = listeners(table);
        let shapes: Vec<_> = found.iter().map(shape).collect();
        assert_eq!(
            shapes,
            [
                ("127.0.0.1", 5432, None),
                ("10.0.0.5", 3306, None),
                ("127.0.0.1", 1433, None),
                ("10.0.0.7", 3307, None),
            ]
        );
    }

    #[test]
    fn kernel_addresses_decode() {
        assert_eq!(proc_address("0100007F").as_deref(), Some("127.0.0.1"));
        assert_eq!(proc_address("00000000").as_deref(), Some("0.0.0.0"));
        assert_eq!(
            proc_address("00000000000000000000000001000000").as_deref(),
            Some("::1")
        );
        assert_eq!(
            proc_address("B80D0120000000000000000001000000").as_deref(),
            Some("2001:db8::1")
        );
        assert_eq!(proc_address("0100007"), None);
        assert_eq!(proc_address("zz00007F"), None);
    }

    #[test]
    fn the_ss_header_is_not_a_listener() {
        let ss = "State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process\nLISTEN 0 80 127.0.0.1:3306 0.0.0.0:*\n";
        let found = listeners(ss);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].port, 3306);
    }

    fn facts(listening: &str, my_cnf: &str, pgpass: &str) -> HostFacts {
        HostFacts {
            mariadbd_installed: true,
            ssh_user: "deploy".into(),
            listening: listening.into(),
            my_cnf: my_cnf.into(),
            pgpass: pgpass.into(),
            ..HostFacts::default()
        }
    }

    fn server(host: &str, port: u16, process: &str, engine: DbEngine) -> Server {
        Server {
            listener: listener(host, port, Some(process)),
            engine,
            database: None,
            login: None,
            uncertain: false,
        }
    }

    fn container_row(host: &str, port: u16, via: Via) -> FoundDatabase {
        let mut row = native_row(server(host, port, "postgres", DbEngine::Postgres));
        row.kind = FoundKind::Container;
        row.target = Some(Target {
            host: host.into(),
            port,
            via,
            network: None,
        });
        row
    }

    #[test]
    fn container_ports_are_left_out_before_probing() {
        let found = || vec![listener("127.0.0.1", 5432, Some("postgres"))];
        for (host, via) in [
            ("127.0.0.1", Via::HostNetwork),
            ("127.0.0.1", Via::Published),
            ("::1", Via::Published),
        ] {
            let taken = container_ports(&[container_row(host, 5432, via)], "");
            assert!(free_listeners(found(), &taken).is_empty(), "{via:?}");
        }
        let elsewhere = container_ports(&[container_row("172.18.0.2", 5432, Via::Container)], "");
        assert_eq!(free_listeners(found(), &elsewhere).len(), 1);
    }

    const PROXIES: &str = "\
/usr/bin/docker-proxy -proto tcp -host-ip 0.0.0.0 -host-port 5432 -container-ip 172.17.0.2 -container-port 5432 -use-listen-fd
/usr/libexec/docker/docker-proxy -proto tcp -host-ip 10.0.0.5 -host-port 3306 -container-ip 172.17.0.3 -container-port 3306
/usr/bin/docker-proxy -proto udp -host-ip 0.0.0.0 -host-port 1433 -container-ip 172.17.0.4 -container-port 1433
sh -c printf '\\n@@proxies\\n'; grep -ls docker-proxy -host-port 1433
grep -ls docker-proxy /proc/1/cmdline -host-port 3307
";

    #[test]
    fn docker_proxy_command_lines_name_the_ports_it_holds() {
        assert_eq!(
            proxied(PROXIES),
            [
                ("127.0.0.1".to_string(), 5432),
                ("10.0.0.5".to_string(), 3306)
            ]
        );
    }

    #[test]
    fn a_proxied_port_is_no_installed_server_even_when_containers_were_not_searched() {
        let bare = "LISTEN 0 4096 0.0.0.0:5432 0.0.0.0:*\nLISTEN 0 4096 10.0.0.5:3306 0.0.0.0:*\nLISTEN 0 4096 127.0.0.1:1433 0.0.0.0:*\n";
        let mut facts = facts(bare, "", "");
        facts.proxies = PROXIES.into();
        let free = free_listeners(listeners(bare), &container_ports(&[], &facts.proxies));
        let left: Vec<_> = servers(free, &facts, false)
            .into_iter()
            .map(|s| (s.engine, s.listener.port, s.uncertain))
            .collect();
        assert_eq!(left, [(DbEngine::Mssql, 1433, true)]);
    }

    #[test]
    fn a_bare_port_is_uncertain_only_when_containers_were_not_searched() {
        let listing = "LISTEN 0 1 127.0.0.1:5432 0.0.0.0:*\n\
                       LISTEN 0 1 127.0.0.1:5433 0.0.0.0:*\n\
                       LISTEN 0 1 127.0.0.1:3306 0.0.0.0:* users:((\"mariadbd\",pid=1,fd=5))\n";
        let mut facts = facts(listing, "", "");
        facts.pg_sockets = vec![5433];
        let uncertain = |known| {
            servers(listeners(listing), &facts, known)
                .into_iter()
                .map(|s| (s.listener.port, s.uncertain))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            uncertain(false),
            [(5432, true), (5433, false), (3306, false)]
        );
        assert_eq!(
            uncertain(true),
            [(5432, false), (5433, false), (3306, false)]
        );
        let row = native_row(servers(listeners(listing), &facts, false).remove(0));
        assert!(row.uncertain);
        assert_eq!(serde_json::to_value(&row).unwrap()["uncertain"], true);
    }

    #[test]
    fn sql_server_rows_carry_no_client_file_login() {
        let listing = "LISTEN 0 1 127.0.0.1:1433 0.0.0.0:* users:((\"sqlservr\",pid=4,fd=5))\n";
        let found = servers(
            listeners(listing),
            &facts(listing, "[client]\npassword=pw\n", ""),
            true,
        );
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].engine, DbEngine::Mssql);
        assert!(found[0].login.is_none() && found[0].database.is_none());
    }

    #[test]
    fn debug_never_shows_a_password() {
        let mut s = server("127.0.0.1", 5432, "postgres", DbEngine::Postgres);
        s.login = login("alice", "hunter2");
        let shown = format!("{s:?} {:?}", native_row(s.clone()));
        assert!(!shown.contains("hunter2"), "{shown}");
        assert_eq!(shown.matches("<redacted>").count(), 2);
    }

    #[test]
    fn lxc_and_windows_shells_are_not_searched() {
        assert!(searchable(None, None));
        assert!(!searchable(Some("101"), None));
        assert!(!searchable(None, Some("windows")));
    }

    #[test]
    fn one_server_per_listener_with_its_client_file_login() {
        let ss = "LISTEN 0 1 127.0.0.1:3306 0.0.0.0:* users:((\"mariadbd\",pid=1,fd=5))\n\
                  LISTEN 0 1 127.0.0.1:5432 0.0.0.0:* users:((\"postgres\",pid=2,fd=5))\n\
                  LISTEN 0 1 127.0.0.1:5433 0.0.0.0:* users:((\"postgres\",pid=3,fd=5))\n\
                  LISTEN 0 1 127.0.0.1:8080 0.0.0.0:* users:((\"nginx\",pid=4,fd=5))\n";
        let facts = facts(
            ss,
            "[client]\npassword=pw\n",
            "localhost:5432:app:alice:first\n",
        );
        let found = servers(listeners(&facts.listening), &facts, true);
        let shape: Vec<_> = found
            .iter()
            .map(|s| {
                (
                    s.engine,
                    s.listener.port,
                    s.database.as_deref(),
                    s.login.as_ref().map(|l| l.user.as_str()),
                )
            })
            .collect();
        assert_eq!(
            shape,
            [
                (DbEngine::Mariadb, 3306, None, Some("deploy")),
                (DbEngine::Postgres, 5432, Some("app"), Some("alice")),
                (DbEngine::Postgres, 5433, Some("postgres"), None),
            ]
        );
    }

    #[test]
    fn a_server_row_carries_its_login() {
        let mut s = server("127.0.0.1", 5432, "postgres", DbEngine::Postgres);
        s.database = Some("app".into());
        s.login = login("alice", "pw");
        let row = native_row(s);
        assert_eq!(row.id, "native:postgres:127.0.0.1:5432");
        assert_eq!(row.kind, FoundKind::Native);
        assert_eq!(row.database.as_deref(), Some("app"));
        assert_eq!(row.username.as_deref(), Some("alice"));
        assert_eq!(row.password.as_deref(), Some("pw"));
        assert!(!row.uncertain);
        assert_eq!(row.tls_mode, voltius_db::TlsMode::Disable);
        let target = row.target.as_ref().unwrap();
        assert_eq!(
            (target.host.as_str(), target.port, target.via),
            ("127.0.0.1", 5432, Via::Native)
        );
    }

    fn one_native() -> Vec<FoundDatabase> {
        vec![native_row(server(
            "127.0.0.1",
            3306,
            "mariadbd",
            DbEngine::Mariadb,
        ))]
    }

    #[test]
    fn docker_not_found_with_native_rows_returns_rows() {
        let merged = merge(Err("docker_not_found".into()), one_native()).unwrap();
        assert_eq!(merged.found.len(), 1);
        assert_eq!(merged.container_error, None);
    }

    #[test]
    fn docker_not_found_without_rows_is_empty_ok() {
        assert!(merge(Err("docker_not_found".into()), Vec::new())
            .unwrap()
            .found
            .is_empty());
    }

    #[test]
    fn other_docker_error_without_rows_is_returned() {
        assert_eq!(
            merge(Err("docker_daemon_down".into()), Vec::new()).unwrap_err(),
            "docker_daemon_down"
        );
        let merged = merge(Err("docker_daemon_down".into()), one_native()).unwrap();
        assert_eq!(merged.found.len(), 1);
        assert_eq!(
            merged.container_error.as_deref(),
            Some("docker_daemon_down")
        );
    }

    #[test]
    fn containers_come_first() {
        let container = container_row("172.18.0.2", 5432, Via::Container);
        let merged = merge(Ok(vec![container]), one_native()).unwrap();
        assert_eq!(
            merged.found.iter().map(|r| r.kind).collect::<Vec<_>>(),
            [FoundKind::Container, FoundKind::Native]
        );
        assert_eq!(merged.container_error, None);
        let json = serde_json::to_value(&merged).unwrap();
        assert!(json["found"].is_array() && json["containerError"].is_null());
    }

    #[test]
    fn found_database_wire_shape() {
        let json = serde_json::to_value(&one_native()[0]).unwrap();
        assert_eq!(json["kind"], "native");
        assert_eq!(json["id"], "native:mariadb:127.0.0.1:3306");
        assert_eq!(json["container"], serde_json::Value::Null);
        assert_eq!(json["runtime"], serde_json::Value::Null);
        assert_eq!(json["process"], "mariadbd");
        assert_eq!(json["target"]["via"], "native");
    }

    #[test]
    fn facts_markers_start_on_their_own_line() {
        assert_eq!(FACTS_SCRIPT.matches("echo @@").count(), 0);
        assert_eq!(FACTS_SCRIPT.matches(r"printf '\n@@").count(), 8);
        let out = "\n@@uid\n0\n\n@@user\nroot\n\n@@mariadbd\n\n@@listen\n\n@@proxies\n\n@@pgsock\n\n@@mycnf\n[client]\npassword=x\n@@pgpass\n*:*:*:u:p\n";
        let facts = parse_facts(out).unwrap();
        assert_eq!(facts.ssh_user, "root");
        assert_eq!(facts.my_cnf.trim(), "[client]\npassword=x");
        assert_eq!(facts.pgpass.trim(), "*:*:*:u:p");
    }

    #[test]
    fn mariadb_is_recognised_on_rhel_and_before_10_4() {
        assert!(FACTS_SCRIPT.contains("/usr/libexec/mariadbd"));
        assert!(FACTS_SCRIPT.contains("--version"));
        assert!(FACTS_SCRIPT.contains("grep -qi mariadb"));
    }
}
