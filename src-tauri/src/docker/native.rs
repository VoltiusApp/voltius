//! Databases installed on the host itself, outside any container.

use std::time::Duration;

use voltius_db::Engine as DbEngine;

use crate::ssh::exec::{run_captured_with_stdin, shell_quote, Captured};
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
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Login {
    pub user: String,
    pub password: String,
}

/// `ss -H -ltnp` lines, one listener per address and port; IPv4 and IPv6 of one port collapse into one.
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
        let process = fields
            .iter()
            .find_map(|f| f.strip_prefix("users:((\""))
            .and_then(|rest| rest.split('"').next())
            .map(str::to_string);
        if !found.iter().any(|l| l.host == host && l.port == port) {
            found.push(Listener {
                host,
                port,
                process,
            });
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
const FACTS_SCRIPT: &str = r#"echo @@uid; id -u
echo @@user; id -un
echo @@mariadbd; { command -v mariadbd || [ -x /usr/sbin/mariadbd ]; } >/dev/null 2>&1 && echo yes
echo @@ss; if [ "$(id -u)" = 0 ]; then ss -H -ltnp; else sudo -n ss -H -ltnp 2>/dev/null || ss -H -ltnp; fi 2>/dev/null
echo @@mycnf; cat ~/.my.cnf 2>/dev/null
echo @@pgpass; cat ~/.pgpass 2>/dev/null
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
                let (_, text) = parts.last_mut()?;
                text.push_str(line);
                text.push('\n');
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
pub(crate) fn list_command(engine: DbEngine, port: u16, root: bool) -> String {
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
    let address = if port == 3306 {
        String::new()
    } else {
        format!("-h {LOOPBACK} -P {port} ")
    };
    format!(
        "{sudo}{} {address}-N -B -e {} </dev/null",
        client(engine),
        shell_quote(LIST_SQL)
    )
}

/// Signs in over TCP as the saved host will. The password comes on stdin, so no process list shows it.
pub(crate) fn probe_command(
    engine: DbEngine,
    port: u16,
    database: Option<&str>,
    login: &Login,
) -> String {
    let user = shell_quote(&login.user);
    if engine == DbEngine::Postgres {
        let db = shell_quote(database.unwrap_or("postgres"));
        return format!(
            "IFS= read -r PGPASSWORD; export PGPASSWORD; psql -X -w -h {LOOPBACK} -p {port} -U {user} -d {db} -Atc 'SELECT 1' </dev/null"
        );
    }
    let db = database
        .map(|d| format!(" -D {}", shell_quote(d)))
        .unwrap_or_default();
    format!(
        "IFS= read -r MYSQL_PWD; export MYSQL_PWD; {} -h {LOOPBACK} -P {port} -u {user}{db} -N -e 'SELECT 1' </dev/null",
        client(engine)
    )
}

async fn run(host: &Machine, cmd: &str, stdin: Option<&[u8]>) -> Option<Captured> {
    let line = format!("sh -c {}", shell_quote(cmd));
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
    port: u16,
    root: bool,
) -> Option<Vec<String>> {
    let out = run(host, &list_command(engine, port, root), None).await?;
    (out.code == Some(0)).then(|| database_names(&out.stdout_text()))
}

pub(crate) async fn login_works(
    host: &Machine,
    engine: DbEngine,
    port: u16,
    database: Option<&str>,
    login: &Login,
) -> bool {
    let stdin = format!("{}\n", login.password);
    let cmd = probe_command(engine, port, database, login);
    run(host, &cmd, Some(stdin.as_bytes()))
        .await
        .is_some_and(|out| out.code == Some(0))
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
        }
    }

    #[test]
    fn listeners_merge_v4_v6_and_normalise() {
        let found = listeners(SS);
        let postgres = listener("127.0.0.1", 5432, Some("postgres"));
        assert_eq!(found.iter().filter(|l| **l == postgres).count(), 1);
        assert!(found
            .iter()
            .any(|l| l.host == "10.66.0.1" && l.port == 9104));
        assert!(found.contains(&listener("127.0.0.1", 3306, Some("mariadbd"))));
        assert_eq!(found.len(), 5);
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
            list_command(DbEngine::Mariadb, 3306, true),
            "mariadb -N -B -e 'SHOW DATABASES' </dev/null"
        );
        assert_eq!(
            list_command(DbEngine::Mariadb, 3307, true),
            "mariadb -h 127.0.0.1 -P 3307 -N -B -e 'SHOW DATABASES' </dev/null"
        );
        assert_eq!(
            list_command(DbEngine::Mysql, 3306, false),
            "sudo -n mysql -N -B -e 'SHOW DATABASES' </dev/null"
        );
    }

    #[test]
    fn list_command_root_postgres() {
        let query = "-Atc 'SELECT datname FROM pg_database WHERE NOT datistemplate' </dev/null";
        assert_eq!(
            list_command(DbEngine::Postgres, 5432, true),
            format!("runuser -u postgres -- psql -X -P pager=off -p 5432 {query}")
        );
        assert_eq!(
            list_command(DbEngine::Postgres, 5433, false),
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
            let cmd = probe_command(engine, 3306, Some("app"), &l);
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
