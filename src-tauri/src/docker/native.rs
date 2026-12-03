//! Databases installed on the host itself, outside any container.

use voltius_db::Engine as DbEngine;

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
