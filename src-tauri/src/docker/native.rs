//! Databases installed on the host itself, outside any container.

use std::time::Duration;

use voltius_db::Engine as DbEngine;

use super::discover::{tls_for, Discovery, FoundDatabase, FoundKind, Target, Via};
use crate::ssh::exec::{run_captured_with_stdin, sh_c, shell_quote, Captured};
use crate::ssh::session::Machine;

const LOOPBACK: &str = "127.0.0.1";
const HIDDEN_DATABASES: &[&str] = &[
    "information_schema",
    "performance_schema",
    "mysql",
    "sys",
    "postgres",
];
/// Later sections override earlier ones, as the mariadb and mysql clients read them.
const CLIENT_SECTIONS: &[&str] = &["client", "mysql", "mariadb-client"];

/// A TCP port something listens on, with the process `ss` names when it may say.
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
    pub password: String,
}

/// `ss -H -ltnp` lines, one listener per server: the same process (or, without process
/// names, the same port) on several addresses is one server, reached on loopback when it listens there.
pub fn listeners(ss: &str) -> Vec<Listener> {
    let mut found: Vec<Listener> = Vec::new();
    for line in ss.lines() {
        let fields: Vec<&str> = line.split_whitespace().collect();
        let Some(local) = fields.get(3) else { continue };
        let Some((addr, port)) = local.rsplit_once(':') else {
            continue;
        };
        let Ok(port) = port.parse::<u16>() else {
            continue;
        };
        let addr = addr.trim_start_matches('[').trim_end_matches(']');
        let host = match addr {
            "0.0.0.0" | "*" | "::" | "127.0.0.1" | "::1" => LOOPBACK.to_string(),
            ip => ip.split('%').next().unwrap_or(ip).to_string(),
        };
        let users = fields.iter().find_map(|f| f.strip_prefix("users:((\""));
        let process = users
            .and_then(|rest| rest.split('"').next())
            .map(str::to_string);
        let pid = users
            .and_then(|rest| rest.split("pid=").nth(1))
            .and_then(|rest| rest.split(|c: char| !c.is_ascii_digit()).next())
            .and_then(|n| n.parse().ok());
        let same_server = |l: &Listener| l.port == port && l.pid == pid;
        match found.iter_mut().find(|l| same_server(l)) {
            Some(known) if host == LOOPBACK => known.host = host,
            Some(_) => {}
            None => found.push(Listener {
                host,
                port,
                process,
                pid,
            }),
        }
    }
    found
}

/// The engine behind a listener. Without a process name only the standard ports count.
pub fn engine_of(listener: &Listener, mariadbd_installed: bool) -> Option<DbEngine> {
    let mysql = if mariadbd_installed {
        DbEngine::Mariadb
    } else {
        DbEngine::Mysql
    };
    match listener.process.as_deref() {
        Some("mariadbd") => Some(DbEngine::Mariadb),
        Some("mysqld") => Some(mysql),
        Some("postgres") => Some(DbEngine::Postgres),
        Some(_) => None,
        None => match listener.port {
            3306 => Some(mysql),
            5432 => Some(DbEngine::Postgres),
            _ => None,
        },
    }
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
        password: password?,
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

/// The first `~/.pgpass` entry for a local server on `port` and `database`.
pub fn pgpass_login(pgpass: &str, port: u16, database: &str) -> Option<Login> {
    let port = port.to_string();
    pgpass
        .lines()
        .filter(|l| !l.trim_start().starts_with('#'))
        .map(pgpass_fields)
        .find_map(|f| {
            let [host, p, db, user, password] = <[String; 5]>::try_from(f).ok()?;
            let local = matches!(host.as_str(), "localhost" | LOOPBACK | "*");
            let matches = |field: &str, want: &str| field == "*" || field == want;
            (local && matches(&p, &port) && matches(&db, database))
                .then_some(Login { user, password })
        })
}

const COMMAND_TIMEOUT: Duration = Duration::from_secs(15);
const LIST_SQL: &str = "SHOW DATABASES";
const PG_LIST_SQL: &str = "SELECT datname FROM pg_database WHERE NOT datistemplate";
/// One run collects everything the search needs; a header line opens each part.
/// Each header starts on a line of its own: a file without a final newline must not swallow the next one.
/// MariaDB before 10.4 runs as `mysqld`, and RHEL keeps `mariadbd` in `/usr/libexec`.
const FACTS_SCRIPT: &str = r#"printf '\n@@uid\n'; id -u
printf '\n@@user\n'; id -un
printf '\n@@mariadbd\n'; { command -v mariadbd || [ -x /usr/sbin/mariadbd ] || [ -x /usr/libexec/mariadbd ] || for m in mysqld /usr/sbin/mysqld /usr/libexec/mysqld; do "$m" --version 2>/dev/null; done | grep -qi mariadb; } >/dev/null 2>&1 && echo yes
printf '\n@@ss\n'; if [ "$(id -u)" = 0 ]; then ss -H -ltnp; else sudo -n ss -H -ltnp 2>/dev/null || ss -H -ltnp; fi 2>/dev/null
printf '\n@@mycnf\n'; cat ~/.my.cnf 2>/dev/null
printf '\n@@pgpass\n'; cat ~/.pgpass 2>/dev/null
true"#;

/// What the host says about itself, from [`FACTS_SCRIPT`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct HostFacts {
    pub root: bool,
    pub mariadbd_installed: bool,
    pub ssh_user: String,
    pub ss: String,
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
    let uid = part("uid")?;
    Some(HostFacts {
        root: uid.trim() == "0",
        mariadbd_installed: part("mariadbd").is_some_and(|t| t.trim() == "yes"),
        ssh_user: part("user").unwrap_or_default().trim().to_string(),
        ss: part("ss").unwrap_or_default(),
        my_cnf: part("mycnf").unwrap_or_default(),
        pgpass: part("pgpass").unwrap_or_default(),
    })
}

fn client(engine: DbEngine) -> &'static str {
    match engine {
        DbEngine::Mysql => "mysql",
        _ => "mariadb",
    }
}

/// Lists the databases with the server's own local login: root's socket, else `sudo -n`, never a prompt.
pub(crate) fn list_command(engine: DbEngine, host: &str, port: u16, root: bool) -> String {
    if engine == DbEngine::Postgres {
        let run_as = if root {
            "runuser -u postgres --"
        } else {
            "sudo -n -u postgres"
        };
        return format!(
            "{run_as} psql -X -P pager=off -p {port} -Atc {} </dev/null",
            shell_quote(PG_LIST_SQL)
        );
    }
    let sudo = if root { "" } else { "sudo -n " };
    // The default socket answers for the server on 3306 whatever address it listens on.
    let address = if port == 3306 {
        String::new()
    } else {
        format!("-h {} -P {port} ", shell_quote(host))
    };
    // -r keeps names with a backslash, tab or newline as they are.
    format!(
        "{sudo}{} {address}-N -B -r -e {} </dev/null",
        client(engine),
        shell_quote(LIST_SQL)
    )
}

/// Signs in over TCP as the saved host will. The password comes on stdin, so no process list shows it.
pub(crate) fn probe_command(
    engine: DbEngine,
    host: &str,
    port: u16,
    database: Option<&str>,
    login: &Login,
) -> String {
    let user = shell_quote(&login.user);
    let host = shell_quote(host);
    if engine == DbEngine::Postgres {
        let db = shell_quote(database.unwrap_or("postgres"));
        return format!(
            "IFS= read -r PGPASSWORD; export PGPASSWORD; psql -X -w -h {host} -p {port} -U {user} -d {db} -Atc 'SELECT 1' </dev/null"
        );
    }
    let db = database
        .map(|d| format!(" -D {}", shell_quote(d)))
        .unwrap_or_default();
    format!(
        "IFS= read -r MYSQL_PWD; export MYSQL_PWD; {} --no-defaults -h {host} -P {port} -u {user}{db} -N -e 'SELECT 1' </dev/null",
        client(engine)
    )
}

async fn run(host: &Machine, cmd: &str, stdin: Option<&[u8]>) -> Option<Captured> {
    let line = sh_c(cmd, &[]);
    tokio::time::timeout(
        COMMAND_TIMEOUT,
        run_captured_with_stdin(&host.handle, &line, stdin),
    )
    .await
    .ok()?
    .ok()
}

pub(crate) async fn host_facts(host: &Machine) -> Option<HostFacts> {
    let out = run(host, FACTS_SCRIPT, None).await?;
    parse_facts(&out.stdout_text())
}

pub(crate) async fn list_databases(
    host: &Machine,
    engine: DbEngine,
    listener: &Listener,
    root: bool,
) -> Option<Vec<String>> {
    let cmd = list_command(engine, &listener.host, listener.port, root);
    let out = run(host, &cmd, None).await?;
    (out.code == Some(0)).then(|| database_names(&out.stdout_text()))
}

pub(crate) async fn login_works(host: &Machine, probe: &Candidate) -> bool {
    // A MySQL login belongs to the account, not the database; Postgres signs in to one.
    let database = (probe.engine == DbEngine::Postgres)
        .then_some(probe.database.as_deref())
        .flatten();
    let stdin = format!("{}\n", probe.login.password);
    let cmd = probe_command(
        probe.engine,
        &probe.host,
        probe.port,
        database,
        &probe.login,
    );
    run(host, &cmd, Some(stdin.as_bytes()))
        .await
        .is_some_and(|out| out.code == Some(0))
}

/// LXC shells and hosts without a POSIX shell are not searched: what runs there is not on `127.0.0.1` of the SSH host.
pub(crate) fn searchable(inside: Option<&str>, platform: Option<&str>) -> bool {
    inside.is_none() && platform.is_none()
}

/// Listeners a container search has not already claimed; those are left out before anything is listed.
pub(crate) fn free_listeners(found: Vec<Listener>, containers: &[FoundDatabase]) -> Vec<Listener> {
    found
        .into_iter()
        .filter(|l| !taken_by_container(containers, &l.host, l.port))
        .collect()
}

/// What a container search left a port to: a native row there would be the same server twice.
fn taken_by_container(containers: &[FoundDatabase], host: &str, port: u16) -> bool {
    containers
        .iter()
        .filter_map(|c| c.target.as_ref())
        .any(|t| {
            matches!(t.via, Via::HostNetwork | Via::Published) && t.host == host && t.port == port
        })
}

fn native_row(
    listener: &Listener,
    engine: DbEngine,
    database: Option<String>,
    login: Option<Login>,
) -> FoundDatabase {
    let name = format!("{engine:?}").to_lowercase();
    let (host, port) = (listener.host.clone(), listener.port);
    let (username, password) = login.map(|l| (l.user, l.password)).unzip();
    FoundDatabase {
        id: format!(
            "native:{name}:{host}:{port}:{}",
            database.as_deref().unwrap_or("")
        ),
        kind: FoundKind::Native,
        container: None,
        image: None,
        runtime: None,
        process: listener.process.clone(),
        rootless: false,
        engine,
        tls_mode: tls_for(engine),
        label: None,
        target: Some(Target {
            host,
            port,
            via: Via::Native,
            network: None,
        }),
        database,
        username,
        password,
        password_file: None,
    }
}

/// One row per listed database, or one per server whose databases could not be listed.
pub(crate) fn native_rows(
    found: Vec<(Listener, DbEngine, Option<Vec<String>>)>,
    login: impl Fn(DbEngine, &Listener, Option<&str>) -> Option<Login>,
) -> Vec<FoundDatabase> {
    let mut rows = Vec::new();
    for (listener, engine, databases) in found {
        let databases = databases.map_or(vec![None], |names| names.into_iter().map(Some).collect());
        for database in databases {
            let found_login = login(engine, &listener, database.as_deref());
            rows.push(native_row(&listener, engine, database, found_login));
        }
    }
    rows
}

/// A login found for one database of one server, before it is probed.
#[derive(Debug, Clone)]
pub(crate) struct Candidate {
    pub engine: DbEngine,
    pub host: String,
    pub port: u16,
    pub database: Option<String>,
    pub login: Login,
}

fn same_login(a: &Candidate, b: &Candidate) -> bool {
    (a.engine, &a.host, a.port, &a.login) == (b.engine, &b.host, b.port, &b.login)
}

/// One probe per distinct login: a stale password is tried once, not once per database.
fn first_per_login(candidates: &[Candidate]) -> Vec<Candidate> {
    let mut probes: Vec<Candidate> = Vec::new();
    for c in candidates {
        if !probes.iter().any(|p| same_login(p, c)) {
            probes.push(c.clone());
        }
    }
    probes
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
        Err(e) if e == "docker_not_found" => (native, None),
        Err(e) if !native.is_empty() => (native, Some(e)),
        Err(e) => return Err(e),
    };
    Ok(Discovery {
        found,
        container_error,
    })
}

/// Native databases on `host`; nothing when its shell runs in an LXC or the host can't be read.
pub async fn discover_native(host: &Machine, containers: &[FoundDatabase]) -> Vec<FoundDatabase> {
    if !searchable(host.inside.as_deref(), host.platform) {
        return Vec::new();
    }
    let Some(facts) = host_facts(host).await else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for listener in free_listeners(listeners(&facts.ss), containers) {
        let Some(engine) = engine_of(&listener, facts.mariadbd_installed) else {
            continue;
        };
        let databases = list_databases(host, engine, &listener, facts.root).await;
        found.push((listener, engine, databases));
    }
    let mut candidates: Vec<Candidate> = Vec::new();
    for (listener, engine, databases) in &found {
        let names: Vec<Option<&str>> = match databases {
            Some(list) => list.iter().map(|n| Some(n.as_str())).collect(),
            None => vec![None],
        };
        for name in names {
            let candidate = match engine {
                DbEngine::Postgres => {
                    pgpass_login(&facts.pgpass, listener.port, name.unwrap_or("postgres"))
                }
                _ => my_cnf_login(&facts.my_cnf, &facts.ssh_user),
            };
            if let Some(login) = candidate {
                candidates.push(Candidate {
                    engine: *engine,
                    host: listener.host.clone(),
                    port: listener.port,
                    database: name.map(str::to_string),
                    login,
                });
            }
        }
    }
    let mut working: Vec<Candidate> = Vec::new();
    for probe in first_per_login(&candidates) {
        if login_works(host, &probe).await {
            working.push(probe);
        }
    }
    let logins: Vec<Candidate> = candidates
        .into_iter()
        .filter(|c| working.iter().any(|w| same_login(w, c)))
        .collect();
    native_rows(found, |engine, listener, db| {
        logins
            .iter()
            .find(|c| {
                c.engine == engine
                    && c.host == listener.host
                    && c.port == listener.port
                    && c.database.as_deref() == db
            })
            .map(|c| c.login.clone())
    })
}

/// The databases a listing names, without the servers' own.
pub fn database_names(listing: &str) -> Vec<String> {
    listing
        .lines()
        .map(str::trim)
        .filter(|n| !n.is_empty() && !HIDDEN_DATABASES.contains(n))
        .map(str::to_string)
        .collect()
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

    #[test]
    fn docker_proxy_and_exporters_are_not_databases() {
        for process in ["docker-proxy", "mysqld_exporter", "postgres_export"] {
            assert_eq!(
                engine_of(&listener("127.0.0.1", 5432, Some(process)), true),
                None,
                "{process}"
            );
        }
    }

    #[test]
    fn mariadbd_is_mariadb() {
        let l = listener("127.0.0.1", 3306, Some("mariadbd"));
        assert_eq!(engine_of(&l, false), Some(DbEngine::Mariadb));
    }

    #[test]
    fn mysqld_follows_the_installed_server() {
        let l = listener("127.0.0.1", 3306, Some("mysqld"));
        assert_eq!(engine_of(&l, true), Some(DbEngine::Mariadb));
        assert_eq!(engine_of(&l, false), Some(DbEngine::Mysql));
    }

    #[test]
    fn bare_3306_with_mariadbd_is_mariadb() {
        let l = listener("127.0.0.1", 3306, None);
        assert_eq!(engine_of(&l, true), Some(DbEngine::Mariadb));
        assert_eq!(engine_of(&l, false), Some(DbEngine::Mysql));
    }

    #[test]
    fn bare_5432_is_postgres() {
        assert_eq!(
            engine_of(&listener("127.0.0.1", 5432, None), false),
            Some(DbEngine::Postgres)
        );
        assert_eq!(engine_of(&listener("127.0.0.1", 8080, None), false), None);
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
    fn pgpass_first_match_with_wildcards() {
        let pgpass =
            "# local\nother:5432:*:x:no\nlocalhost:5432:app:alice:first\n*:*:*:bob:second\n";
        assert_eq!(pgpass_login(pgpass, 5432, "app"), login("alice", "first"));
        assert_eq!(pgpass_login(pgpass, 5432, "other"), login("bob", "second"));
    }

    #[test]
    fn pgpass_escapes() {
        let pgpass = "127.0.0.1:5432:app:alice:pa\\:ss\\\\word\n";
        assert_eq!(
            pgpass_login(pgpass, 5432, "app"),
            login("alice", "pa:ss\\word")
        );
    }

    #[test]
    fn pgpass_other_port_no_match() {
        let pgpass = "localhost:5433:*:alice:pw\n";
        assert_eq!(pgpass_login(pgpass, 5432, "app"), None);
    }

    #[test]
    fn list_command_root_mariadb() {
        assert_eq!(
            list_command(DbEngine::Mariadb, "127.0.0.1", 3306, true),
            "mariadb -N -B -r -e 'SHOW DATABASES' </dev/null"
        );
        assert_eq!(
            list_command(DbEngine::Mariadb, "127.0.0.1", 3307, true),
            "mariadb -h '127.0.0.1' -P 3307 -N -B -r -e 'SHOW DATABASES' </dev/null"
        );
        assert_eq!(
            list_command(DbEngine::Mysql, "10.66.0.1", 3306, false),
            "sudo -n mysql -N -B -r -e 'SHOW DATABASES' </dev/null"
        );
        assert_eq!(
            list_command(DbEngine::Mariadb, "10.66.0.1", 3307, true),
            "mariadb -h '10.66.0.1' -P 3307 -N -B -r -e 'SHOW DATABASES' </dev/null"
        );
    }

    #[test]
    fn list_command_root_postgres() {
        let query = "-Atc 'SELECT datname FROM pg_database WHERE NOT datistemplate' </dev/null";
        assert_eq!(
            list_command(DbEngine::Postgres, "127.0.0.1", 5432, true),
            format!("runuser -u postgres -- psql -X -P pager=off -p 5432 {query}")
        );
        assert_eq!(
            list_command(DbEngine::Postgres, "10.0.0.5", 5433, false),
            format!("sudo -n -u postgres psql -X -P pager=off -p 5433 {query}")
        );
    }

    #[test]
    fn probe_command_keeps_password_off_argv() {
        let l = Login {
            user: "o'brien".into(),
            password: "top secret".into(),
        };
        for engine in [DbEngine::Mariadb, DbEngine::Mysql, DbEngine::Postgres] {
            let cmd = probe_command(engine, "127.0.0.1", 3306, Some("app"), &l);
            assert!(!cmd.contains("top secret"), "{cmd}");
            assert!(cmd.starts_with("IFS= read -r "), "{cmd}");
            assert!(cmd.contains(r"'o'\''brien'"), "{cmd}");
            assert!(cmd.contains("127.0.0.1"), "{cmd}");
        }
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
        let out = "@@uid\n0\n@@user\nroot\n@@mariadbd\nyes\n@@ss\nLISTEN 0 1 127.0.0.1:3306 0.0.0.0:*\n@@mycnf\n[client]\npassword=x\n@@pgpass\n";
        let facts = parse_facts(out).unwrap();
        assert!(facts.root && facts.mariadbd_installed);
        assert_eq!(facts.ssh_user, "root");
        assert_eq!(facts.ss.trim(), "LISTEN 0 1 127.0.0.1:3306 0.0.0.0:*");
        assert_eq!(facts.my_cnf.trim(), "[client]\npassword=x");
        assert_eq!(facts.pgpass, "");
        let plain =
            parse_facts("@@uid\n1000\n@@user\ndeploy\n@@mariadbd\n@@ss\n@@mycnf\n@@pgpass\n")
                .unwrap();
        assert!(!plain.root && !plain.mariadbd_installed);
        assert!(parse_facts("sh: not found").is_none());
    }

    fn container_row(host: &str, port: u16, via: Via) -> FoundDatabase {
        let mut row = native_rows(
            vec![(
                listener(host, port, Some("postgres")),
                DbEngine::Postgres,
                None,
            )],
            |_, _, _| None,
        )
        .remove(0);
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
    fn container_ports_are_left_out_before_listing() {
        let found = || vec![listener("127.0.0.1", 5432, Some("postgres"))];
        for via in [Via::HostNetwork, Via::Published] {
            let containers = [container_row("127.0.0.1", 5432, via)];
            assert!(free_listeners(found(), &containers).is_empty(), "{via:?}");
        }
        let elsewhere = [container_row("172.18.0.2", 5432, Via::Container)];
        assert_eq!(free_listeners(found(), &elsewhere).len(), 1);
    }

    #[test]
    fn lxc_and_windows_shells_are_not_searched() {
        assert!(searchable(None, None));
        assert!(!searchable(Some("101"), None));
        assert!(!searchable(None, Some("windows")));
    }

    #[test]
    fn unlisted_server_gives_one_row() {
        let rows = native_rows(
            vec![(
                listener("127.0.0.1", 3306, Some("mariadbd")),
                DbEngine::Mariadb,
                None,
            )],
            |_, _, _| None,
        );
        assert_eq!(rows.len(), 1);
        let row = &rows[0];
        assert_eq!(row.database, None);
        assert_eq!(row.id, "native:mariadb:127.0.0.1:3306:");
        assert_eq!(row.kind, FoundKind::Native);
        assert_eq!(row.process.as_deref(), Some("mariadbd"));
        assert_eq!(row.tls_mode, voltius_db::TlsMode::Disable);
        let target = row.target.as_ref().unwrap();
        assert_eq!(
            (target.host.as_str(), target.port, target.via),
            ("127.0.0.1", 3306, Via::Native)
        );
    }

    #[test]
    fn rows_per_database_carry_login() {
        let rows = native_rows(
            vec![(
                listener("127.0.0.1", 5432, Some("postgres")),
                DbEngine::Postgres,
                Some(vec!["app".to_string(), "shop".to_string()]),
            )],
            |engine, l, db| {
                (engine == DbEngine::Postgres && l.port == 5432 && db == Some("app")).then(|| {
                    Login {
                        user: "alice".into(),
                        password: "pw".into(),
                    }
                })
            },
        );
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].database.as_deref(), Some("app"));
        assert_eq!(rows[0].username.as_deref(), Some("alice"));
        assert_eq!(rows[0].password.as_deref(), Some("pw"));
        assert_eq!(rows[1].id, "native:postgres:127.0.0.1:5432:shop");
        assert_eq!(rows[1].password, None);
    }

    fn one_native() -> Vec<FoundDatabase> {
        native_rows(
            vec![(
                listener("127.0.0.1", 3306, Some("mariadbd")),
                DbEngine::Mariadb,
                None,
            )],
            |_, _, _| None,
        )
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
        assert_eq!(json["id"], "native:mariadb:127.0.0.1:3306:");
        assert_eq!(json["container"], serde_json::Value::Null);
        assert_eq!(json["runtime"], serde_json::Value::Null);
        assert_eq!(json["process"], "mariadbd");
        assert_eq!(json["target"]["via"], "native");
    }

    #[test]
    fn probe_command_ignores_option_files() {
        let l = Login {
            user: "app".into(),
            password: "pw".into(),
        };
        let local = |engine| probe_command(engine, "127.0.0.1", 3306, None, &l);
        assert!(local(DbEngine::Mariadb).contains("; mariadb --no-defaults -h"));
        assert!(local(DbEngine::Mysql).contains("; mysql --no-defaults -h"));
    }

    #[test]
    fn probe_uses_the_listener_address() {
        let l = Login {
            user: "app".into(),
            password: "pw".into(),
        };
        for engine in [DbEngine::Mariadb, DbEngine::Postgres] {
            let cmd = probe_command(engine, "10.66.0.1", 5432, None, &l);
            assert!(cmd.contains("-h '10.66.0.1'"), "{cmd}");
        }
    }

    #[test]
    fn facts_markers_start_on_their_own_line() {
        assert_eq!(FACTS_SCRIPT.matches("echo @@").count(), 0);
        assert_eq!(FACTS_SCRIPT.matches(r"printf '\n@@").count(), 6);
        let out = "\n@@uid\n0\n\n@@user\nroot\n\n@@mariadbd\n\n@@ss\n\n@@mycnf\n[client]\npassword=x\n@@pgpass\n*:*:*:u:p\n";
        let facts = parse_facts(out).unwrap();
        assert!(facts.root);
        assert_eq!(facts.my_cnf.trim(), "[client]\npassword=x");
        assert_eq!(facts.pgpass.trim(), "*:*:*:u:p");
    }

    #[test]
    fn mariadb_is_recognised_on_rhel_and_before_10_4() {
        assert!(FACTS_SCRIPT.contains("/usr/libexec/mariadbd"));
        assert!(FACTS_SCRIPT.contains("--version"));
        assert!(FACTS_SCRIPT.contains("grep -qi mariadb"));
    }

    #[test]
    fn one_probe_per_login() {
        let c = |engine, port, db: &str, password: &str| Candidate {
            engine,
            host: "127.0.0.1".into(),
            port,
            database: Some(db.to_string()),
            login: Login {
                user: "root".into(),
                password: password.into(),
            },
        };
        let candidates = vec![
            c(DbEngine::Mariadb, 3306, "a", "x"),
            c(DbEngine::Mariadb, 3306, "b", "x"),
            c(DbEngine::Mariadb, 3306, "c", "y"),
            c(DbEngine::Postgres, 5432, "a", "x"),
        ];
        let probes = first_per_login(&candidates);
        assert_eq!(
            probes
                .iter()
                .map(|p| (p.engine, p.database.as_deref(), p.login.password.as_str()))
                .collect::<Vec<_>>(),
            [
                (DbEngine::Mariadb, Some("a"), "x"),
                (DbEngine::Mariadb, Some("c"), "y"),
                (DbEngine::Postgres, Some("a"), "x"),
            ]
        );
    }

    #[test]
    fn database_names_hide_system() {
        let maria = "discord_giveaway\ndiscord_tickets\nes_extended\ninformation_schema\nmsk_multibot\nmsk_paste\nmsk_shortener\nmsk_tickets\nmysql\nmysql-certs\nnextcloud\nperformance_schema\nphpmyadmin\nqbox\nsrh_checklisten\nsrh_checklisten_shadow\nsys\nteaspeak_license\n";
        let names = database_names(maria);
        assert_eq!(names.len(), 14);
        for hidden in ["information_schema", "mysql", "performance_schema", "sys"] {
            assert!(!names.iter().any(|n| n == hidden), "{hidden}");
        }
        assert_eq!(names[0], "discord_giveaway");
        assert_eq!(
            database_names("ds\nmsk_forms\npostgres\nsshcraft\nvoltius\n"),
            ["ds", "msk_forms", "sshcraft", "voltius"]
        );
    }
}
