use crate::export::string_literal;
use crate::monitor::{server_or, Server};
use crate::session::{bound_rows, guarded, no_open_transaction, settled, Driver, Guard, Tx};
use crate::sql::{quote_ident, quote_qualified};
use crate::value::opt_text;
use crate::{DbError, DbErrorKind, Engine, Value};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrincipalId {
    pub name: String,
    pub host: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PrincipalKind {
    User,
    Role,
    Login,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PrincipalFlag {
    Superuser,
    CreateDb,
    CreateRole,
    Replication,
    BypassRls,
    Locked,
    PasswordExpired,
    Disabled,
    Contained,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Principal {
    pub id: PrincipalId,
    pub kind: PrincipalKind,
    pub can_login: bool,
    pub flags: Vec<PrincipalFlag>,
    pub member_of: Vec<PrincipalId>,
    pub current: bool,
    pub fixed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GrantObjectKind {
    Server,
    Database,
    Schema,
    Table,
    Sequence,
    Function,
    Procedure,
    Column,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrantObject {
    pub kind: GrantObjectKind,
    pub schema: Option<String>,
    pub name: Option<String>,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GrantState {
    Granted,
    WithGrantOption,
    Denied,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Grant {
    pub object: GrantObject,
    pub privilege: String,
    pub state: GrantState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivilegeSet {
    pub object: GrantObjectKind,
    pub names: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum UsersNote {
    AccountsFromGrants,
    LoginsLimited,
    GrantsUnavailable { message: String },
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsersOverview {
    pub principals: Vec<Principal>,
    pub grantable: Vec<PrivilegeSet>,
    pub notes: Vec<UsersNote>,
}

// No Debug or Serialize: a change can carry a password, which must never be printed.
#[derive(Clone, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PrincipalChange {
    Create {
        name: String,
        host: Option<String>,
        role: bool,
        login: bool,
        password: Option<String>,
        for_login: Option<String>,
    },
    Drop {
        id: PrincipalId,
        principal: PrincipalKind,
    },
    Password {
        id: PrincipalId,
        principal: PrincipalKind,
        password: String,
    },
    SetLogin {
        id: PrincipalId,
        principal: PrincipalKind,
        enabled: bool,
    },
    Grant {
        id: PrincipalId,
        object: GrantObject,
        privileges: Vec<String>,
        grant_option: bool,
    },
    Revoke {
        id: PrincipalId,
        principal: PrincipalKind,
        object: GrantObject,
        privileges: Vec<String>,
    },
    Membership {
        id: PrincipalId,
        role: PrincipalId,
        add: bool,
    },
}

const MASK: &str = "********";
const DISABLE_SELF: &str = "You can't disable the login you are connected as";
const ROLE_PASSWORD: &str = "A role has no password";
const ROLES_HAVE_MEMBERS: &str = "Only a role can have members";
const ROLE_LOGIN: &str = "A role can't log in";
const KIND_CHANGED: &str = "That principal changed on the server; refresh the list and try again";
const NAME_LIMIT: usize = 128;

fn server(engine: Engine) -> Result<Server, DbError> {
    server_or(engine, "SQLite has no users or privileges")
}

pub(crate) fn check_supported(engine: Engine) -> Result<(), DbError> {
    server(engine).map(drop)
}

fn mysql_family(server: Server) -> bool {
    matches!(server, Server::Mysql | Server::Mariadb)
}

fn refused(message: impl Into<String>) -> DbError {
    DbError::new(DbErrorKind::Other, message)
}

const PG_PRINCIPALS: &str = "SELECT r.rolname::text, NULL::text, \
    CASE WHEN r.rolcanlogin THEN 'user' ELSE 'role' END, r.rolcanlogin, \
    concat_ws(',', CASE WHEN r.rolsuper THEN 'superuser' END, \
    CASE WHEN r.rolcreatedb THEN 'createDb' END, CASE WHEN r.rolcreaterole THEN 'createRole' END, \
    CASE WHEN r.rolreplication THEN 'replication' END, \
    CASE WHEN r.rolbypassrls THEN 'bypassRls' END, \
    CASE WHEN r.rolvaliduntil < now() THEN 'passwordExpired' END) \
    FROM pg_catalog.pg_roles r WHERE r.rolname !~ '^pg_' ORDER BY r.rolname";

const MYSQL_ACCOUNT_COLUMNS: &str = "u.User, u.Host, u.Super_priv, u.Create_priv, \
    u.Create_user_priv, u.Repl_slave_priv, u.password_expired";

// MySQL roles are locked accounts without a password; MariaDB keeps the lock in global_priv.
fn mysql_principals(server: Server) -> String {
    let (accounts, host) = if server == Server::Mariadb {
        (
            format!(
                "SELECT {MYSQL_ACCOUNT_COLUMNS}, u.is_role = 'Y' AS v_role, \
                 COALESCE(JSON_VALUE(g.Priv, '$.account_locked'), '') IN ('true', '1') AS v_locked \
                 FROM mysql.user u LEFT JOIN mysql.global_priv g ON g.Host = u.Host AND g.User = u.User"
            ),
            "IF(x.v_role, NULL, x.Host)",
        )
    } else {
        (
            format!(
                "SELECT {MYSQL_ACCOUNT_COLUMNS}, \
                 (u.account_locked = 'Y' AND u.authentication_string = '') OR EXISTS \
                 (SELECT 1 FROM mysql.role_edges e WHERE e.FROM_USER = u.User AND e.FROM_HOST = u.Host) \
                 AS v_role, u.account_locked = 'Y' AS v_locked FROM mysql.user u"
            ),
            "x.Host",
        )
    };
    format!(
        "SELECT x.User, {host}, IF(x.v_role, 'role', 'user'), NOT x.v_role AND NOT x.v_locked, \
         CONCAT_WS(',', IF(x.Super_priv = 'Y', 'superuser', NULL), \
         IF(x.Create_priv = 'Y', 'createDb', NULL), IF(x.Create_user_priv = 'Y', 'createRole', NULL), \
         IF(x.Repl_slave_priv = 'Y', 'replication', NULL), \
         IF(x.v_locked AND NOT x.v_role, 'locked', NULL), \
         IF(x.password_expired = 'Y', 'passwordExpired', NULL)) \
         FROM ({accounts}) x ORDER BY x.User, x.Host"
    )
}

const MYSQL_GRANTEES: &str =
    "SELECT DISTINCT GRANTEE FROM information_schema.USER_PRIVILEGES ORDER BY GRANTEE";

// IS_SRVROLEMEMBER with a NULL login answers for the connected login instead.
const MSSQL_LOGIN_FLAGS: &str =
    "CASE WHEN sp.name IS NOT NULL AND IS_SRVROLEMEMBER('sysadmin', sp.name) = 1 \
    THEN 'superuser,' END, \
    CASE WHEN sp.is_disabled = 1 THEN 'disabled,' END, \
    CASE WHEN CAST(LOGINPROPERTY(sp.name, 'IsLocked') AS int) = 1 THEN 'locked,' END, \
    CASE WHEN CAST(LOGINPROPERTY(sp.name, 'IsExpired') AS int) = 1 THEN 'passwordExpired,' END";

fn mssql_principals() -> String {
    format!(
        "SELECT dp.name, NULL, CASE WHEN dp.type = 'R' THEN 'role' ELSE 'user' END, \
         CASE WHEN dp.type <> 'R' AND dp.authentication_type IN (1, 2, 3) \
         AND COALESCE(sp.is_disabled, 0) = 0 THEN 1 ELSE 0 END, \
         CONCAT(CASE WHEN dp.name = 'dbo' THEN 'superuser,' END, \
         CASE WHEN dp.authentication_type = 2 THEN 'contained,' END, {MSSQL_LOGIN_FLAGS}) \
         FROM sys.database_principals dp \
         LEFT JOIN sys.server_principals sp ON sp.sid = dp.sid AND dp.type <> 'R' \
         WHERE dp.type IN ('S', 'U', 'G', 'E', 'X', 'R') \
         AND dp.name NOT IN ('sys', 'INFORMATION_SCHEMA', 'guest') \
         UNION ALL \
         SELECT sp.name COLLATE DATABASE_DEFAULT, NULL, 'login', \
         CASE WHEN sp.is_disabled = 0 THEN 1 ELSE 0 END, CONCAT(NULL, {MSSQL_LOGIN_FLAGS}) \
         FROM sys.server_principals sp \
         WHERE sp.type IN ('S', 'U', 'G', 'E', 'X') AND sp.name NOT LIKE '##%' \
         AND NOT EXISTS (SELECT 1 FROM sys.database_principals d WHERE d.sid = sp.sid) \
         ORDER BY 1"
    )
}

/// Columns: name, host, kind, can login, comma-separated flags.
fn principals_sql(server: Server) -> String {
    match server {
        Server::Postgres => PG_PRINCIPALS.to_owned(),
        Server::Mysql | Server::Mariadb => mysql_principals(server),
        Server::Mssql => mssql_principals(),
    }
}

/// Columns: member name, member host, role name, role host.
fn memberships_sql(server: Server) -> &'static str {
    match server {
        Server::Postgres => {
            "SELECT m.rolname::text, NULL::text, g.rolname::text, NULL::text \
             FROM pg_catalog.pg_auth_members am \
             JOIN pg_catalog.pg_roles m ON m.oid = am.member \
             JOIN pg_catalog.pg_roles g ON g.oid = am.roleid"
        }
        Server::Mysql => {
            "SELECT e.TO_USER, e.TO_HOST, e.FROM_USER, e.FROM_HOST FROM mysql.role_edges e"
        }
        Server::Mariadb => {
            "SELECT m.User, NULLIF(m.Host, ''), m.Role, NULL FROM mysql.roles_mapping m"
        }
        Server::Mssql => {
            "SELECT m.name, NULL, r.name, NULL FROM sys.database_role_members rm \
             JOIN sys.database_principals r ON r.principal_id = rm.role_principal_id \
             JOIN sys.database_principals m ON m.principal_id = rm.member_principal_id"
        }
    }
}

const MSSQL_LOGINS_VISIBLE: &str =
    "SELECT CASE WHEN HAS_PERMS_BY_NAME(NULL, NULL, 'VIEW ANY DEFINITION') = 1 \
    OR HAS_PERMS_BY_NAME(NULL, NULL, 'ALTER ANY LOGIN') = 1 THEN 1 ELSE 0 END";

const MYSQL_ROUTINE_GRANTS_READABLE: &str = "SELECT 1 FROM mysql.procs_priv LIMIT 0";

fn identity_sql(server: Server) -> &'static str {
    match server {
        Server::Postgres => "SELECT current_user::text",
        Server::Mysql | Server::Mariadb => "SELECT CURRENT_USER()",
        Server::Mssql => "SELECT USER_NAME(), SUSER_NAME()",
    }
}

const PG_USER_SCHEMA: &str = "n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'";

/// Columns: object kind, schema, name, detail, privilege, state.
fn pg_grants() -> String {
    format!(
        "SELECT o.kind, o.sch, o.nm, o.det, a.privilege_type, \
         CASE WHEN a.is_grantable THEN 'withGrantOption' ELSE 'granted' END \
         FROM (SELECT CASE WHEN c.relkind = 'S' THEN 'sequence' ELSE 'table' END AS kind, \
         n.nspname::text AS sch, c.relname::text AS nm, NULL::text AS det, c.relacl AS acl \
         FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
         WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND {PG_USER_SCHEMA} \
         UNION ALL SELECT 'schema', n.nspname::text, NULL, NULL, n.nspacl \
         FROM pg_catalog.pg_namespace n WHERE {PG_USER_SCHEMA} \
         UNION ALL SELECT CASE WHEN p.prokind = 'p' THEN 'procedure' ELSE 'function' END, \
         n.nspname::text, p.proname::text, pg_catalog.pg_get_function_identity_arguments(p.oid), \
         p.proacl FROM pg_catalog.pg_proc p \
         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE {PG_USER_SCHEMA} \
         UNION ALL SELECT 'database', NULL, d.datname::text, NULL, d.datacl \
         FROM pg_catalog.pg_database d \
         UNION ALL SELECT 'column', n.nspname::text, c.relname::text, t.attname::text, t.attacl \
         FROM pg_catalog.pg_attribute t JOIN pg_catalog.pg_class c ON c.oid = t.attrelid \
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
         WHERE t.attacl IS NOT NULL AND t.attnum > 0 AND NOT t.attisdropped AND {PG_USER_SCHEMA}) o \
         CROSS JOIN LATERAL pg_catalog.aclexplode(o.acl) a \
         WHERE a.grantee = (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = $1) \
         AND a.grantor <> a.grantee \
         ORDER BY 1, 2, 3, 4, 5"
    )
}

fn mysql_grants() -> String {
    let state = "IF(p.IS_GRANTABLE = 'YES', 'withGrantOption', 'granted')";
    let from = |table: &str| format!("FROM information_schema.{table} p WHERE p.GRANTEE IN (?, ?)");
    format!(
        "SELECT 'server', NULL, NULL, NULL, p.PRIVILEGE_TYPE, {state} {} \
         AND p.PRIVILEGE_TYPE <> 'USAGE' \
         UNION ALL SELECT 'database', NULL, p.TABLE_SCHEMA, NULL, p.PRIVILEGE_TYPE, {state} {} \
         UNION ALL SELECT 'table', p.TABLE_SCHEMA, p.TABLE_NAME, NULL, p.PRIVILEGE_TYPE, {state} {} \
         UNION ALL SELECT 'column', p.TABLE_SCHEMA, p.TABLE_NAME, p.COLUMN_NAME, p.PRIVILEGE_TYPE, \
         {state} {} ORDER BY 1, 2, 3, 4, 5",
        from("USER_PRIVILEGES"),
        from("SCHEMA_PRIVILEGES"),
        from("TABLE_PRIVILEGES"),
        from("COLUMN_PRIVILEGES"),
    )
}

fn mysql_routine_grants() -> String {
    let branch = |privilege: &str, set: &str| {
        format!(
            "SELECT IF(p.Routine_type = 'PROCEDURE', 'procedure', 'function'), p.Db, \
             p.Routine_name, NULL, '{privilege}', \
             IF(FIND_IN_SET('Grant', p.Proc_priv), 'withGrantOption', 'granted') \
             FROM mysql.procs_priv p WHERE p.User = ? AND p.Host = ? \
             AND FIND_IN_SET('{set}', p.Proc_priv)"
        )
    };
    format!(
        "{} UNION ALL {} ORDER BY 2, 3, 5",
        branch("EXECUTE", "Execute"),
        branch("ALTER ROUTINE", "Alter Routine")
    )
}

// A login row is the login itself; a database principal's login is the one sharing its SID.
fn mssql_login_sid(kind: PrincipalKind) -> &'static str {
    match kind {
        PrincipalKind::Login => "SUSER_SID(@P1)",
        _ => "(SELECT d.sid FROM sys.database_principals d WHERE d.name = @P1)",
    }
}

fn mssql_login_sql(kind: PrincipalKind) -> String {
    format!(
        "SELECT sp.name FROM sys.server_principals sp \
         WHERE sp.sid = {} AND sp.type IN ('S', 'U', 'G', 'E', 'X')",
        mssql_login_sid(kind)
    )
}

// A login row has no database principal here, so a same-named one's grants aren't its own.
fn mssql_grants(kind: PrincipalKind) -> String {
    let state = "CASE pe.state WHEN 'D' THEN 'denied' WHEN 'W' THEN 'withGrantOption' \
        ELSE 'granted' END";
    let server = |sid: &str| {
        format!(
            "SELECT 'server', NULL, NULL, NULL, pe.permission_name, {state} \
             FROM sys.server_permissions pe \
             JOIN sys.server_principals sp ON sp.principal_id = pe.grantee_principal_id \
             WHERE sp.sid = {sid} AND pe.class = 100 ORDER BY 1, 2, 3, 4, 5"
        )
    };
    if kind == PrincipalKind::Login {
        return server(mssql_login_sid(kind));
    }
    format!(
        "SELECT CASE WHEN pe.class = 0 THEN 'database' WHEN pe.class = 3 THEN 'schema' \
         WHEN pe.minor_id <> 0 THEN 'column' \
         WHEN o.type IN ('P', 'PC', 'X', 'RF') THEN 'procedure' \
         WHEN o.type IN ('FN', 'IF', 'TF', 'FS', 'FT', 'AF') THEN 'function' \
         WHEN o.type = 'SO' THEN 'sequence' ELSE 'table' END, \
         CASE pe.class WHEN 1 THEN SCHEMA_NAME(o.schema_id) WHEN 3 THEN SCHEMA_NAME(pe.major_id) END, \
         CASE pe.class WHEN 0 THEN DB_NAME() WHEN 1 THEN o.name END, \
         CASE WHEN pe.class = 1 AND pe.minor_id <> 0 THEN COL_NAME(pe.major_id, pe.minor_id) END, \
         pe.permission_name, {state} \
         FROM sys.database_permissions pe \
         JOIN sys.database_principals pr ON pr.principal_id = pe.grantee_principal_id \
         LEFT JOIN sys.all_objects o ON pe.class = 1 AND o.object_id = pe.major_id \
         WHERE pr.name = @P1 AND pe.class IN (0, 1, 3) UNION ALL {}",
        server(mssql_login_sid(kind))
    )
}

struct GrantQuery {
    sql: String,
    params: Vec<Option<String>>,
    optional: bool,
}

fn grant_queries(server: Server, id: &PrincipalId, kind: PrincipalKind) -> Vec<GrantQuery> {
    let name = Some(id.name.clone());
    let one = |sql| GrantQuery {
        sql,
        params: vec![name.clone()],
        optional: false,
    };
    match server {
        Server::Postgres => vec![one(pg_grants())],
        Server::Mssql => vec![one(mssql_grants(kind))],
        Server::Mysql | Server::Mariadb => {
            let host = id.host.clone().unwrap_or_default();
            // information_schema names a grantee 'user'@'host', a MariaDB role just 'role'.
            let grantees = [format!("'{}'@'{host}'", id.name), format!("'{}'", id.name)];
            let account = [name.clone(), Some(host)];
            vec![
                GrantQuery {
                    sql: mysql_grants(),
                    params: grantees.iter().cycle().take(8).cloned().map(Some).collect(),
                    optional: false,
                },
                GrantQuery {
                    sql: mysql_routine_grants(),
                    params: account.iter().cycle().take(4).cloned().collect(),
                    optional: true,
                },
            ]
        }
    }
}

fn token<T: DeserializeOwned>(text: &str) -> Option<T> {
    serde_json::from_value(serde_json::Value::String(text.to_owned())).ok()
}

fn flag_list(text: &str) -> Vec<PrincipalFlag> {
    let mut flags: Vec<PrincipalFlag> = Vec::new();
    for part in text.split(',') {
        if let Some(flag) = token(part.trim()).filter(|f| !flags.contains(f)) {
            flags.push(flag);
        }
    }
    flags
}

fn principal(
    id: PrincipalId,
    kind: PrincipalKind,
    can_login: bool,
    flags: Vec<PrincipalFlag>,
) -> Principal {
    Principal {
        id,
        kind,
        can_login,
        flags,
        member_of: Vec::new(),
        current: false,
        fixed: false,
    }
}

fn principal_row(row: Vec<Value>) -> Option<Principal> {
    let [name, host, kind, can_login, flags] = <[Value; 5]>::try_from(row).ok()?;
    let id = PrincipalId {
        name: opt_text(&name)?,
        host: opt_text(&host),
    };
    let kind = token(&kind.text())?;
    Some(principal(
        id,
        kind,
        can_login.truthy(),
        flag_list(&flags.text()),
    ))
}

fn grantee(text: &str) -> Option<PrincipalId> {
    let inner = text.strip_prefix('\'')?.strip_suffix('\'')?;
    Some(match inner.rsplit_once("'@'") {
        Some((name, host)) => PrincipalId {
            name: name.to_owned(),
            host: Some(host.to_owned()),
        },
        None => PrincipalId {
            name: inner.to_owned(),
            host: None,
        },
    })
}

fn grantee_row(row: Vec<Value>) -> Option<Principal> {
    let id = grantee(&opt_text(row.first()?)?)?;
    let role = id.host.is_none();
    let kind = if role {
        PrincipalKind::Role
    } else {
        PrincipalKind::User
    };
    Some(principal(id, kind, !role, Vec::new()))
}

fn attach_memberships(principals: &mut [Principal], rows: Vec<Vec<Value>>) {
    for row in rows {
        let Ok([name, host, role, role_host]) = <[Value; 4]>::try_from(row) else {
            continue;
        };
        let (Some(name), Some(role)) = (opt_text(&name), opt_text(&role)) else {
            continue;
        };
        let member = PrincipalId {
            name,
            host: opt_text(&host),
        };
        let role = PrincipalId {
            name: role,
            host: opt_text(&role_host),
        };
        for found in principals.iter_mut().filter(|p| p.id == member) {
            if !found.member_of.contains(&role) {
                found.member_of.push(role.clone());
            }
        }
    }
}

fn grant_row(row: Vec<Value>) -> Option<Grant> {
    let [kind, schema, name, detail, privilege, state] = <[Value; 6]>::try_from(row).ok()?;
    Some(Grant {
        object: GrantObject {
            kind: token(&kind.text())?,
            schema: opt_text(&schema),
            name: opt_text(&name),
            detail: opt_text(&detail),
        },
        privilege: opt_text(&privilege)?,
        state: token(&state.text())?,
    })
}

fn identity(server: Server, text: String) -> PrincipalId {
    match text.rsplit_once('@').filter(|_| mysql_family(server)) {
        Some((name, host)) => PrincipalId {
            name: name.to_owned(),
            host: Some(host.to_owned()),
        },
        None => PrincipalId {
            name: text,
            host: None,
        },
    }
}

async fn identities<D: Driver>(
    driver: &mut D,
    server: Server,
) -> Result<Vec<PrincipalId>, DbError> {
    let (rows, _) = bound_rows(driver, identity_sql(server), &[]).await?;
    let row = rows.into_iter().next().unwrap_or_default();
    let names = row.iter().filter_map(opt_text);
    Ok(names.map(|text| identity(server, text)).collect())
}

const MSSQL_FIXED: [&str; 15] = [
    "sa",
    "dbo",
    "guest",
    "public",
    "sys",
    "INFORMATION_SCHEMA",
    "db_owner",
    "db_accessadmin",
    "db_securityadmin",
    "db_ddladmin",
    "db_backupoperator",
    "db_datareader",
    "db_datawriter",
    "db_denydatareader",
    "db_denydatawriter",
];
const MYSQL_SYSTEM: [&str; 4] = [
    "mysql.sys",
    "mysql.session",
    "mysql.infoschema",
    "mariadb.sys",
];

fn fixed(server: Server, id: &PrincipalId) -> bool {
    match server {
        Server::Postgres => id.name.starts_with("pg_"),
        Server::Mariadb if id.host.is_none() => id.name == "PUBLIC",
        Server::Mysql | Server::Mariadb => {
            id.host.as_deref() == Some("localhost") && MYSQL_SYSTEM.contains(&id.name.as_str())
        }
        Server::Mssql => {
            id.name.starts_with("##")
                || MSSQL_FIXED.iter().any(|f| f.eq_ignore_ascii_case(&id.name))
        }
    }
}

// SQL Server names compare case-insensitively under the default collation.
fn same(server: Server, a: &PrincipalId, b: &PrincipalId) -> bool {
    match server {
        Server::Mssql => a.name.eq_ignore_ascii_case(&b.name),
        _ => a == b,
    }
}

async fn limit<D: Driver>(driver: &mut D, server: Server) -> Result<Option<UsersNote>, DbError> {
    Ok(match server {
        Server::Postgres => None,
        Server::Mssql => {
            let full = settled(driver.scalar(MSSQL_LOGINS_VISIBLE).await)?;
            (!full.is_ok_and(|v| v.truthy())).then_some(UsersNote::LoginsLimited)
        }
        Server::Mysql | Server::Mariadb => {
            let read = settled(driver.batch(MYSQL_ROUTINE_GRANTS_READABLE).await)?;
            read.err()
                .map(|e| UsersNote::GrantsUnavailable { message: e.message })
        }
    })
}

pub(crate) async fn overview<D: Driver>(
    driver: &mut D,
    engine: Engine,
) -> Result<UsersOverview, DbError> {
    let server = server(engine)?;
    let current = identities(driver, server).await?;
    let mut notes = Vec::new();
    let listed = settled(bound_rows(driver, &principals_sql(server), &[]).await)?;
    let mut principals: Vec<Principal> = match listed {
        Ok((rows, _)) => rows.into_iter().filter_map(principal_row).collect(),
        Err(_) if mysql_family(server) => {
            notes.push(UsersNote::AccountsFromGrants);
            let (rows, _) = bound_rows(driver, MYSQL_GRANTEES, &[]).await?;
            rows.into_iter().filter_map(grantee_row).collect()
        }
        Err(e) => return Err(e),
    };
    if notes.is_empty() {
        let members = settled(bound_rows(driver, memberships_sql(server), &[]).await)?;
        if let Ok((rows, _)) = members {
            attach_memberships(&mut principals, rows);
        }
    }
    for found in &mut principals {
        found.current = current.iter().any(|c| same(server, c, &found.id));
        found.fixed = fixed(server, &found.id);
    }
    notes.extend(limit(driver, server).await?);
    Ok(UsersOverview {
        principals,
        grantable: grantable(server),
        notes,
    })
}

pub(crate) async fn grants<D: Driver>(
    driver: &mut D,
    engine: Engine,
    id: &PrincipalId,
    kind: PrincipalKind,
) -> Result<Vec<Grant>, DbError> {
    let mut grants = Vec::new();
    for query in grant_queries(server(engine)?, id, kind) {
        let read = bound_rows(driver, &query.sql, &query.params).await;
        let rows = match settled(read)? {
            Ok((rows, _)) => rows,
            Err(_) if query.optional => continue,
            Err(e) => return Err(e),
        };
        grants.extend(rows.into_iter().filter_map(grant_row));
    }
    Ok(grants)
}

const MYSQL_TABLE: &[&str] = &[
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "CREATE",
    "DROP",
    "ALTER",
    "INDEX",
    "REFERENCES",
    "CREATE VIEW",
    "SHOW VIEW",
    "TRIGGER",
];
const MYSQL_DATABASE: &[&str] = &[
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "CREATE",
    "DROP",
    "ALTER",
    "INDEX",
    "REFERENCES",
    "CREATE VIEW",
    "SHOW VIEW",
    "TRIGGER",
    "EXECUTE",
    "CREATE ROUTINE",
    "ALTER ROUTINE",
    "EVENT",
    "LOCK TABLES",
    "CREATE TEMPORARY TABLES",
];
const MSSQL_DATABASE: &[&str] = &[
    "CONNECT",
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "EXECUTE",
    "REFERENCES",
    "ALTER",
    "CONTROL",
    "VIEW DEFINITION",
    "CREATE TABLE",
    "CREATE VIEW",
    "CREATE PROCEDURE",
    "CREATE FUNCTION",
    "CREATE SCHEMA",
    "SHOWPLAN",
    "VIEW DATABASE STATE",
];
const MSSQL_SCHEMA: &[&str] = &[
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "EXECUTE",
    "REFERENCES",
    "ALTER",
    "CONTROL",
    "VIEW DEFINITION",
    "TAKE OWNERSHIP",
];
const MSSQL_TABLE: &[&str] = &[
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "REFERENCES",
    "ALTER",
    "CONTROL",
    "VIEW DEFINITION",
    "TAKE OWNERSHIP",
];

fn allowed(server: Server, kind: GrantObjectKind) -> &'static [&'static str] {
    use GrantObjectKind as K;
    match (server, kind) {
        (_, K::Server) => &[],
        (Server::Postgres, K::Database) => &["CONNECT", "CREATE", "TEMPORARY"],
        (Server::Postgres, K::Schema) => &["USAGE", "CREATE"],
        (Server::Postgres, K::Table) => &[
            "SELECT",
            "INSERT",
            "UPDATE",
            "DELETE",
            "TRUNCATE",
            "REFERENCES",
            "TRIGGER",
        ],
        (Server::Postgres, K::Sequence) => &["USAGE", "SELECT", "UPDATE"],
        (Server::Postgres, K::Function | K::Procedure) => &["EXECUTE"],
        (Server::Postgres | Server::Mysql | Server::Mariadb, K::Column) => {
            &["SELECT", "INSERT", "UPDATE", "REFERENCES"]
        }
        (Server::Mysql | Server::Mariadb, K::Database) => MYSQL_DATABASE,
        (Server::Mysql | Server::Mariadb, K::Table) => MYSQL_TABLE,
        (Server::Mysql | Server::Mariadb, K::Function | K::Procedure) => {
            &["EXECUTE", "ALTER ROUTINE"]
        }
        (Server::Mysql | Server::Mariadb, K::Schema | K::Sequence) => &[],
        (Server::Mssql, K::Database) => MSSQL_DATABASE,
        (Server::Mssql, K::Schema) => MSSQL_SCHEMA,
        (Server::Mssql, K::Table) => MSSQL_TABLE,
        (Server::Mssql, K::Sequence) => &[
            "UPDATE",
            "REFERENCES",
            "ALTER",
            "CONTROL",
            "VIEW DEFINITION",
        ],
        (Server::Mssql, K::Function) => &[
            "EXECUTE",
            "SELECT",
            "REFERENCES",
            "ALTER",
            "CONTROL",
            "VIEW DEFINITION",
        ],
        (Server::Mssql, K::Procedure) => &["EXECUTE", "ALTER", "CONTROL", "VIEW DEFINITION"],
        (Server::Mssql, K::Column) => &["SELECT", "UPDATE", "REFERENCES"],
    }
}

const OFFERED: [GrantObjectKind; 6] = [
    GrantObjectKind::Database,
    GrantObjectKind::Schema,
    GrantObjectKind::Table,
    GrantObjectKind::Sequence,
    GrantObjectKind::Function,
    GrantObjectKind::Procedure,
];

fn grantable(server: Server) -> Vec<PrivilegeSet> {
    let set = |object| {
        let names = allowed(server, object);
        (!names.is_empty()).then(|| PrivilegeSet {
            object,
            names: names.iter().map(|n| (*n).to_owned()).collect(),
        })
    };
    OFFERED.into_iter().filter_map(set).collect()
}

const CLAUSE_WORDS: [&str; 10] = [
    "ON", "TO", "FROM", "GRANT", "REVOKE", "DENY", "WITH", "EXEC", "AS", "CASCADE",
];

// Revoking takes any listed privilege, so it is checked by shape: keywords that start no clause.
fn keyword(privilege: &str) -> bool {
    let letter = |b: u8| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_';
    let word = |w: &str| w.bytes().all(letter) && !w.is_empty() && !CLAUSE_WORDS.contains(&w);
    (1..=64).contains(&privilege.len()) && privilege.split(' ').all(word)
}

// The list is written into the statement, so it must not be able to leave its parentheses.
fn routine_arguments(arguments: &str) -> Result<&str, DbError> {
    let invalid = || refused("The routine's argument list isn't valid");
    let (mut depth, mut quoted, mut previous) = (0usize, false, ' ');
    for c in arguments.chars() {
        let escapes = match c {
            '"' => {
                quoted = !quoted;
                false
            }
            _ if quoted => false,
            '(' => {
                depth += 1;
                false
            }
            ')' => match depth.checked_sub(1) {
                Some(d) => {
                    depth = d;
                    false
                }
                None => true,
            },
            ';' | '\'' | '$' | '\\' => true,
            '-' => previous == '-',
            '*' => previous == '/',
            _ => false,
        };
        if escapes {
            return Err(invalid());
        }
        previous = c;
    }
    if depth == 0 && !quoted {
        Ok(arguments)
    } else {
        Err(invalid())
    }
}

fn required(part: Option<&str>) -> Result<&str, DbError> {
    part.filter(|p| !p.is_empty())
        .ok_or_else(|| refused("Choose the object first"))
}

fn check_name(name: &str) -> Result<(), DbError> {
    if name.trim().is_empty() {
        return Err(refused("Enter a name"));
    }
    if name.chars().count() > NAME_LIMIT {
        return Err(refused("A name is at most 128 characters"));
    }
    no_nul(name)
}

fn no_nul(text: &str) -> Result<(), DbError> {
    if text.contains('\0') {
        return Err(refused("Names and passwords can't contain a NUL character"));
    }
    Ok(())
}

fn named(id: &PrincipalId) -> impl Iterator<Item = &str> {
    std::iter::once(id.name.as_str()).chain(id.host.as_deref())
}

fn names(change: &PrincipalChange) -> Vec<&str> {
    use PrincipalChange as C;
    match change {
        C::Create {
            name,
            host,
            for_login,
            ..
        } => std::iter::once(name.as_str())
            .chain(host.as_deref())
            .chain(for_login.as_deref())
            .collect(),
        C::Drop { id, .. } | C::Password { id, .. } | C::SetLogin { id, .. } => named(id).collect(),
        C::Grant { id, object, .. } | C::Revoke { id, object, .. } => named(id)
            .chain(object.schema.as_deref())
            .chain(object.name.as_deref())
            .collect(),
        C::Membership { id, role, .. } => named(id).chain(named(role)).collect(),
    }
}

fn password(change: &PrincipalChange) -> Option<&str> {
    match change {
        PrincipalChange::Create { password, .. } => password.as_deref(),
        PrincipalChange::Password { password, .. } => Some(password),
        _ => None,
    }
}

fn create_refusal(
    server: Server,
    role: bool,
    login: bool,
    password: bool,
    for_login: bool,
) -> Option<&'static str> {
    if role && login {
        Some("A role can't log in; create a user instead")
    } else if password && !login {
        Some("Only an account that can log in has a password")
    } else if for_login && server != Server::Mssql {
        Some("Only SQL Server creates a user for an existing login")
    } else if for_login && (role || password) {
        Some("A user for an existing login takes no password")
    } else if login && !password && (mysql_family(server) || server == Server::Mssql && !for_login)
    {
        Some("A new login needs a password")
    } else {
        None
    }
}

pub fn check_change(
    engine: Engine,
    change: &PrincipalChange,
    current: Option<&PrincipalId>,
) -> Result<(), DbError> {
    use PrincipalChange as C;
    let server = server(engine)?;
    for name in names(change) {
        check_name(name)?;
    }
    if let C::Grant { object, .. } | C::Revoke { object, .. } = change {
        no_nul(object.detail.as_deref().unwrap_or_default())?;
    }
    if let Some(password) = password(change) {
        if password.is_empty() {
            return Err(refused("Enter a password"));
        }
        no_nul(password)?;
    }
    let own = |id: &PrincipalId| current.is_some_and(|c| same(server, c, id));
    let refusal = match change {
        C::Create {
            role,
            login,
            password,
            for_login,
            ..
        } => create_refusal(
            server,
            *role,
            *login,
            password.is_some(),
            for_login.is_some(),
        ),
        C::Drop { id, .. } if own(id) => Some("You can't drop the account you are connected as"),
        C::Drop { id, .. } if fixed(server, id) => {
            Some("Built-in users and roles can't be dropped")
        }
        C::SetLogin {
            id, enabled: false, ..
        } if own(id) => Some(DISABLE_SELF),
        C::Password { id, .. } if mysql_family(server) && id.host.is_none() => Some(ROLE_PASSWORD),
        C::Grant { object, .. } if object.kind == GrantObjectKind::Server => {
            Some("Server-wide privileges can be revoked here, not granted")
        }
        C::Grant { privileges, .. } | C::Revoke { privileges, .. } if privileges.is_empty() => {
            Some("Choose at least one privilege")
        }
        C::Membership { id, role, .. } if same(server, id, role) => {
            Some("A role can't be a member of itself")
        }
        C::Membership { role, .. } if server == Server::Mariadb && role.host.is_some() => {
            Some(ROLES_HAVE_MEMBERS)
        }
        _ => None,
    };
    match refusal {
        Some(message) => Err(refused(message)),
        None => Ok(()),
    }
}

fn login_keyword(enabled: bool) -> &'static str {
    if enabled {
        "LOGIN"
    } else {
        "NOLOGIN"
    }
}

struct Sql<'a> {
    engine: Engine,
    server: Server,
    mask: bool,
    /// The SQL Server login the principal maps to, when it was read; else its own name.
    login: Option<&'a str>,
    /// MySQL's NO_BACKSLASH_ESCAPES: only quotes are doubled, as in standard SQL.
    standard_literals: bool,
}

impl Sql<'_> {
    fn new(engine: Engine, mask: bool) -> Result<Self, DbError> {
        Ok(Sql {
            engine,
            server: server(engine)?,
            mask,
            login: None,
            standard_literals: false,
        })
    }

    fn quote(&self, name: &str) -> String {
        quote_ident(self.engine, name)
    }

    fn literal(&self, text: &str) -> String {
        if self.standard_literals {
            string_literal(Engine::Postgres, text)
        } else {
            string_literal(self.engine, text)
        }
    }

    fn principal(&self, id: &PrincipalId) -> String {
        match &id.host {
            Some(host) if mysql_family(self.server) => {
                format!("{}@{}", self.literal(&id.name), self.literal(host))
            }
            _ => self.quote(&id.name),
        }
    }

    fn login(&self, id: &PrincipalId) -> String {
        self.quote(self.login.unwrap_or(&id.name))
    }

    // PostgreSQL gets a SCRAM verifier, as psql's \password sends, so the plain text never leaves.
    fn secret(&self, password: &str) -> String {
        let text = match (self.mask, self.server) {
            (true, _) => MASK.to_owned(),
            (false, Server::Postgres) => {
                postgres_protocol::password::scram_sha_256(password.as_bytes())
            }
            (false, _) => password.to_owned(),
        };
        self.literal(&text)
    }

    fn create(
        &self,
        name: &str,
        host: Option<&str>,
        role: bool,
        login: bool,
        password: Option<&str>,
        for_login: Option<&str>,
    ) -> Vec<String> {
        let who = self.quote(name);
        match self.server {
            Server::Postgres => {
                let password = password.map(|p| format!(" PASSWORD {}", self.secret(p)));
                let password = password.unwrap_or_default();
                vec![format!(
                    "CREATE ROLE {who} WITH {}{password}",
                    login_keyword(login)
                )]
            }
            Server::Mysql | Server::Mariadb => {
                let hosted = !role || self.server == Server::Mysql;
                let account = self.principal(&PrincipalId {
                    name: name.to_owned(),
                    host: hosted.then(|| host.unwrap_or("%").to_owned()),
                });
                if role {
                    return vec![format!("CREATE ROLE {account}")];
                }
                let password = password.map(|p| format!(" IDENTIFIED BY {}", self.secret(p)));
                let lock = if login { "" } else { " ACCOUNT LOCK" };
                vec![format!(
                    "CREATE USER {account}{}{lock}",
                    password.unwrap_or_default()
                )]
            }
            Server::Mssql => match (role, for_login, password) {
                (true, _, _) => vec![format!("CREATE ROLE {who}")],
                (_, Some(existing), _) => vec![format!(
                    "CREATE USER {who} FOR LOGIN {}",
                    self.quote(existing)
                )],
                (_, None, Some(password)) if login => vec![
                    format!(
                        "CREATE LOGIN {who} WITH PASSWORD = {}",
                        self.secret(password)
                    ),
                    format!("CREATE USER {who} FOR LOGIN {who}"),
                ],
                _ => vec![format!("CREATE USER {who} WITHOUT LOGIN")],
            },
        }
    }

    fn drop_principal(&self, id: &PrincipalId, kind: PrincipalKind) -> String {
        let who = self.quote(&id.name);
        match (self.server, kind) {
            (Server::Postgres, _) => format!("DROP ROLE {who}"),
            (Server::Mysql | Server::Mariadb, _) if id.host.is_none() => format!("DROP ROLE {who}"),
            (Server::Mysql | Server::Mariadb, _) => format!("DROP USER {}", self.principal(id)),
            (Server::Mssql, PrincipalKind::Role) => format!("DROP ROLE {who}"),
            (Server::Mssql, PrincipalKind::User) => format!("DROP USER {who}"),
            (Server::Mssql, PrincipalKind::Login) => format!("DROP LOGIN {who}"),
        }
    }

    fn password(&self, id: &PrincipalId, password: &str) -> String {
        let secret = self.secret(password);
        match self.server {
            Server::Postgres => {
                format!("ALTER ROLE {} WITH PASSWORD {secret}", self.quote(&id.name))
            }
            Server::Mysql | Server::Mariadb => {
                format!("ALTER USER {} IDENTIFIED BY {secret}", self.principal(id))
            }
            Server::Mssql => format!("ALTER LOGIN {} WITH PASSWORD = {secret}", self.login(id)),
        }
    }

    fn set_login(&self, id: &PrincipalId, enabled: bool) -> String {
        match self.server {
            Server::Postgres => format!(
                "ALTER ROLE {} WITH {}",
                self.quote(&id.name),
                login_keyword(enabled)
            ),
            Server::Mysql | Server::Mariadb => {
                let lock = if enabled { "UNLOCK" } else { "LOCK" };
                format!("ALTER USER {} ACCOUNT {lock}", self.principal(id))
            }
            Server::Mssql => {
                let state = if enabled { "ENABLE" } else { "DISABLE" };
                format!("ALTER LOGIN {} {state}", self.login(id))
            }
        }
    }

    fn membership(&self, id: &PrincipalId, role: &PrincipalId, add: bool) -> String {
        let (member, role) = (self.principal(id), self.principal(role));
        match (self.server, add) {
            (Server::Mssql, true) => format!("ALTER ROLE {role} ADD MEMBER {member}"),
            (Server::Mssql, false) => format!("ALTER ROLE {role} DROP MEMBER {member}"),
            (_, true) => format!("GRANT {role} TO {member}"),
            (_, false) => format!("REVOKE {role} FROM {member}"),
        }
    }

    /// `None`: SQL Server's server and database permissions name no securable.
    fn target(&self, object: &GrantObject) -> Result<Option<String>, DbError> {
        use GrantObjectKind as K;
        let qualified = || -> Result<String, DbError> {
            let schema = required(object.schema.as_deref())?;
            Ok(quote_qualified(
                self.engine,
                schema,
                required(object.name.as_deref())?,
            ))
        };
        let schema = || required(object.schema.as_deref()).map(|s| self.quote(s));
        let name = || required(object.name.as_deref()).map(|n| self.quote(n));
        let target = match (self.server, object.kind) {
            (Server::Mssql, K::Server | K::Database) => return Ok(None),
            (Server::Mssql, K::Schema) => format!("SCHEMA::{}", schema()?),
            (Server::Mssql, K::Column) => {
                let column = self.quote(required(object.detail.as_deref())?);
                format!("OBJECT::{} ({column})", qualified()?)
            }
            (Server::Mssql, _) => format!("OBJECT::{}", qualified()?),
            (Server::Postgres, K::Database) => format!("DATABASE {}", name()?),
            (Server::Postgres, K::Schema) => format!("SCHEMA {}", schema()?),
            (Server::Postgres, K::Table | K::Column) => format!("TABLE {}", qualified()?),
            (Server::Postgres, K::Sequence) => format!("SEQUENCE {}", qualified()?),
            (Server::Mysql | Server::Mariadb, K::Server) => "*.*".to_owned(),
            (Server::Mysql | Server::Mariadb, K::Database) => format!("{}.*", name()?),
            (Server::Mysql | Server::Mariadb, K::Table | K::Column) => qualified()?,
            (_, K::Function | K::Procedure) => {
                let keyword = if object.kind == K::Function {
                    "FUNCTION"
                } else {
                    "PROCEDURE"
                };
                let arguments = match (&object.detail, self.server) {
                    (Some(args), Server::Postgres) => format!("({})", routine_arguments(args)?),
                    _ => String::new(),
                };
                format!("{keyword} {}{arguments}", qualified()?)
            }
            (Server::Postgres, K::Server)
            | (Server::Mysql | Server::Mariadb, K::Schema | K::Sequence) => {
                return Err(refused(
                    "This engine has no privileges on that kind of object",
                ))
            }
        };
        Ok(Some(target))
    }

    /// A GRANT with `grant_option` set, a REVOKE without.
    fn grant(
        &self,
        id: &PrincipalId,
        object: &GrantObject,
        privileges: &[String],
        grant_option: Option<bool>,
    ) -> Result<String, DbError> {
        let allowed = allowed(self.server, object.kind);
        for privilege in privileges {
            let known = match grant_option {
                Some(_) => allowed.contains(&privilege.as_str()),
                None => keyword(privilege),
            };
            if !known {
                let message = format!("{privilege} isn't a privilege this object takes here");
                return Err(refused(message));
            }
        }
        let on = self.target(object)?.map(|t| format!(" ON {t}"));
        let on = on.unwrap_or_default();
        let column = match object.kind {
            GrantObjectKind::Column if self.server != Server::Mssql => {
                Some(self.quote(required(object.detail.as_deref())?))
            }
            _ => None,
        };
        let list: Vec<String> = privileges
            .iter()
            .map(|p| match &column {
                Some(column) => format!("{p} ({column})"),
                None => p.clone(),
            })
            .collect();
        let server_wide = self.server == Server::Mssql && object.kind == GrantObjectKind::Server;
        let grantee = if server_wide {
            self.login(id)
        } else {
            self.principal(id)
        };
        let list = list.join(", ");
        let statement = match grant_option {
            Some(option) => {
                let with = if option { " WITH GRANT OPTION" } else { "" };
                format!("GRANT {list}{on} TO {grantee}{with}")
            }
            // SQL Server refuses to revoke a grantable permission without CASCADE.
            None => {
                let cascade = if self.server == Server::Mssql {
                    " CASCADE"
                } else {
                    ""
                };
                format!("REVOKE {list}{on} FROM {grantee}{cascade}")
            }
        };
        Ok(if server_wide {
            // Server permissions change only from master (Msg 4621).
            let inner = self.literal(&statement);
            format!("EXEC master.sys.sp_executesql {inner}")
        } else {
            statement
        })
    }
}

fn statements(sql: &Sql, change: &PrincipalChange) -> Result<Vec<String>, DbError> {
    use PrincipalChange as C;
    check_change(sql.engine, change, None)?;
    Ok(match change {
        C::Create {
            name,
            host,
            role,
            login,
            password,
            for_login,
        } => sql.create(
            name,
            host.as_deref(),
            *role,
            *login,
            password.as_deref(),
            for_login.as_deref(),
        ),
        C::Drop { id, principal } => vec![sql.drop_principal(id, *principal)],
        C::Password { id, password, .. } => vec![sql.password(id, password)],
        C::SetLogin { id, enabled, .. } => vec![sql.set_login(id, *enabled)],
        C::Grant {
            id,
            object,
            privileges,
            grant_option,
        } => vec![sql.grant(id, object, privileges, Some(*grant_option))?],
        C::Revoke {
            id,
            object,
            privileges,
            ..
        } => vec![sql.grant(id, object, privileges, None)?],
        C::Membership { id, role, add } => vec![sql.membership(id, role, *add)],
    })
}

pub(crate) fn redacted(engine: Engine, change: &PrincipalChange, mut error: DbError) -> DbError {
    if let Some(password) = password(change).filter(|p| !p.is_empty()) {
        // MySQL quotes a truncated statement after `near '`, which can hold part of the password.
        if error.message.contains("near '") {
            error.message =
                "The server refused the statement (details hidden: they quote the password)".into();
            return error;
        }
        let literal = string_literal(engine, password);
        let start = literal.find('\'').map_or(0, |at| at + 1);
        let escaped = &literal[start..literal.len() - 1];
        let standard = password.replace('\'', "''");
        for text in [escaped, standard.as_str(), password] {
            error.message = error.message.replace(text, MASK);
        }
    }
    error
}

// The catalog decides what the pure check can only guess from the id.
fn kind_rule(
    server: Server,
    change: &PrincipalChange,
) -> Option<(&PrincipalId, &[PrincipalKind], &'static str)> {
    use PrincipalChange as C;
    const USER: &[PrincipalKind] = &[PrincipalKind::User];
    const ROLE: &[PrincipalKind] = &[PrincipalKind::Role];
    match change {
        C::Password { id, .. } if mysql_family(server) => Some((id, USER, ROLE_PASSWORD)),
        C::SetLogin {
            id, enabled: true, ..
        } if mysql_family(server) => Some((id, USER, ROLE_LOGIN)),
        // PostgreSQL and MySQL grant any account as a role; MariaDB and SQL Server keep roles apart.
        C::Membership { role, .. } if matches!(server, Server::Mariadb | Server::Mssql) => {
            Some((role, ROLE, ROLES_HAVE_MEMBERS))
        }
        C::Drop { id, principal }
        | C::Password { id, principal, .. }
        | C::SetLogin { id, principal, .. }
        | C::Revoke { id, principal, .. }
            if server == Server::Mssql =>
        {
            Some((id, std::slice::from_ref(principal), KIND_CHANGED))
        }
        _ => None,
    }
}

async fn kinds_of<D: Driver>(
    driver: &mut D,
    server: Server,
    id: &PrincipalId,
) -> Result<Vec<PrincipalKind>, DbError> {
    let Ok((rows, _)) = settled(bound_rows(driver, &principals_sql(server), &[]).await)? else {
        return Ok(Vec::new());
    };
    let listed = rows.into_iter().filter_map(principal_row);
    Ok(listed
        .filter(|p| same(server, &p.id, id))
        .map(|p| p.kind)
        .collect())
}

fn login_subject(
    server: Server,
    change: &PrincipalChange,
) -> Option<(&PrincipalId, PrincipalKind)> {
    use PrincipalChange as C;
    match change {
        _ if server != Server::Mssql => None,
        C::Password { id, principal, .. } | C::SetLogin { id, principal, .. } => {
            Some((id, *principal))
        }
        C::Revoke {
            id,
            principal,
            object,
            ..
        } if object.kind == GrantObjectKind::Server => Some((id, *principal)),
        _ => None,
    }
}

async fn first_text<D: Driver>(
    driver: &mut D,
    sql: &str,
    params: &[Option<String>],
) -> Result<Option<String>, DbError> {
    let (rows, _) = bound_rows(driver, sql, params).await?;
    Ok(rows.first().and_then(|row| row.first()).and_then(opt_text))
}

async fn login_of<D: Driver>(
    driver: &mut D,
    id: &PrincipalId,
    kind: PrincipalKind,
) -> Result<String, DbError> {
    let login = first_text(driver, &mssql_login_sql(kind), &[Some(id.name.clone())]).await?;
    login.ok_or_else(|| refused("This user has no login"))
}

const PG_VERSION: &str = "SELECT current_setting('server_version_num')";
const MYSQL_MODE: &str = "SELECT @@SESSION.sql_mode";
const SCRAM_VERSION: &str = "Setting a password here needs PostgreSQL 10 or later";

// Before PostgreSQL 10 the server would store a SCRAM verifier as the password's plain text.
async fn check_scram<D: Driver>(driver: &mut D) -> Result<(), DbError> {
    let version = first_text(driver, PG_VERSION, &[]).await?;
    match version.and_then(|v| v.parse::<u32>().ok()) {
        Some(v) if v < 100_000 => Err(refused(SCRAM_VERSION)),
        _ => Ok(()),
    }
}

async fn standard_literals<D: Driver>(
    driver: &mut D,
    server: Server,
    change: &PrincipalChange,
) -> Result<bool, DbError> {
    let mut texts = password(change).into_iter().chain(names(change));
    if !mysql_family(server) || !texts.any(|t| t.contains('\\')) {
        return Ok(false);
    }
    let mode = first_text(driver, MYSQL_MODE, &[]).await?;
    Ok(mode.is_some_and(|m| m.contains("NO_BACKSLASH_ESCAPES")))
}

/// The statements a change runs, after every check; the preview and the run both come from here.
pub(crate) async fn prepare<D: Driver>(
    driver: &mut D,
    engine: Engine,
    change: &PrincipalChange,
    mask: bool,
) -> Result<Vec<String>, DbError> {
    let server = server(engine)?;
    let current = identities(driver, server).await?;
    for own in &current {
        check_change(engine, change, Some(own))?;
    }
    if let Some((id, kinds, message)) = kind_rule(server, change) {
        let listed = kinds_of(driver, server, id).await?;
        if !listed.is_empty() && !listed.iter().any(|k| kinds.contains(k)) {
            return Err(refused(message));
        }
    }
    let login = match login_subject(server, change) {
        Some((id, kind)) => Some(login_of(driver, id, kind).await?),
        None => None,
    };
    if let (Some(login), PrincipalChange::SetLogin { enabled: false, .. }) = (&login, change) {
        let mapped = PrincipalId {
            name: login.clone(),
            host: None,
        };
        if current.iter().any(|c| same(server, c, &mapped)) {
            return Err(refused(DISABLE_SELF));
        }
    }
    if server == Server::Postgres && password(change).is_some() {
        check_scram(driver).await?;
    }
    let sql = Sql {
        login: login.as_deref(),
        standard_literals: standard_literals(driver, server, change).await?,
        ..Sql::new(engine, mask)?
    };
    statements(&sql, change)
}

// MySQL account statements commit implicitly, so each change there is one statement.
pub(crate) async fn apply<D: Driver>(
    driver: &mut D,
    engine: Engine,
    change: &PrincipalChange,
) -> Result<(), DbError> {
    let statements = prepare(driver, engine, change, false).await?;
    let tx = if mysql_family(server(engine)?) {
        no_open_transaction(driver).await?;
        None
    } else {
        Some(Guard::Tx(Tx::new(engine, false, true)))
    };
    guarded!(driver, tx, run_all(driver, &statements))
}

async fn run_all<D: Driver>(driver: &mut D, statements: &[String]) -> Result<(), DbError> {
    for sql in statements {
        driver.batch(sql).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::tests::Script;

    const ENGINES: [Engine; 4] = [
        Engine::Postgres,
        Engine::Mysql,
        Engine::Mariadb,
        Engine::Mssql,
    ];
    const SECRET: &str = "s3cr'et\\pw";

    fn id(name: &str) -> PrincipalId {
        PrincipalId {
            name: name.into(),
            host: None,
        }
    }

    fn account(name: &str, host: &str) -> PrincipalId {
        PrincipalId {
            name: name.into(),
            host: Some(host.into()),
        }
    }

    fn object(kind: GrantObjectKind, schema: Option<&str>, name: Option<&str>) -> GrantObject {
        GrantObject {
            kind,
            schema: schema.map(Into::into),
            name: name.map(Into::into),
            detail: None,
        }
    }

    fn column(schema: &str, table: &str, column: &str) -> GrantObject {
        GrantObject {
            detail: Some(column.into()),
            ..object(GrantObjectKind::Column, Some(schema), Some(table))
        }
    }

    fn grant(
        who: PrincipalId,
        on: GrantObject,
        privileges: &[&str],
        option: bool,
    ) -> PrincipalChange {
        PrincipalChange::Grant {
            id: who,
            object: on,
            privileges: privileges.iter().map(|p| (*p).to_owned()).collect(),
            grant_option: option,
        }
    }

    fn password_change(who: PrincipalId) -> PrincipalChange {
        PrincipalChange::Password {
            id: who,
            principal: PrincipalKind::User,
            password: SECRET.into(),
        }
    }

    fn login_change(who: PrincipalId, enabled: bool) -> PrincipalChange {
        PrincipalChange::SetLogin {
            id: who,
            principal: PrincipalKind::User,
            enabled,
        }
    }

    fn revoke(who: PrincipalId, on: GrantObject, privileges: &[&str]) -> PrincipalChange {
        PrincipalChange::Revoke {
            id: who,
            principal: PrincipalKind::User,
            object: on,
            privileges: privileges.iter().map(|p| (*p).to_owned()).collect(),
        }
    }

    fn placed(mut change: PrincipalChange, at: &str) -> PrincipalChange {
        if let PrincipalChange::Create { host, .. } = &mut change {
            *host = Some(at.into());
        }
        change
    }

    fn mapped_to(mut change: PrincipalChange, login: &str) -> PrincipalChange {
        if let PrincipalChange::Create { for_login, .. } = &mut change {
            *for_login = Some(login.into());
        }
        change
    }

    fn create(name: &str, role: bool, login: bool, password: Option<&str>) -> PrincipalChange {
        PrincipalChange::Create {
            name: name.into(),
            host: None,
            role,
            login,
            password: password.map(Into::into),
            for_login: None,
        }
    }

    fn principal_statements(
        engine: Engine,
        change: &PrincipalChange,
        mask: bool,
    ) -> Result<Vec<String>, DbError> {
        statements(&Sql::new(engine, mask)?, change)
    }

    fn dropping(id: PrincipalId) -> PrincipalChange {
        PrincipalChange::Drop {
            id,
            principal: PrincipalKind::User,
        }
    }

    fn sql(engine: Engine, change: &PrincipalChange) -> Vec<String> {
        principal_statements(engine, change, true).unwrap()
    }

    fn one(engine: Engine, change: &PrincipalChange) -> String {
        let mut statements = sql(engine, change);
        assert_eq!(statements.len(), 1, "{statements:?}");
        statements.remove(0)
    }

    fn refusal(engine: Engine, change: &PrincipalChange, current: Option<&PrincipalId>) -> String {
        let refused = check_change(engine, change, current).unwrap_err();
        assert_eq!(refused.kind, DbErrorKind::Other, "{}", refused.message);
        refused.message
    }

    #[test]
    fn postgres_statements_quote_every_name() {
        let pg = Engine::Postgres;
        let table = object(GrantObjectKind::Table, Some("public"), Some("t"));
        assert_eq!(
            one(pg, &grant(id("a\"b"), table, &["SELECT", "UPDATE"], true)),
            "GRANT SELECT, UPDATE ON TABLE \"public\".\"t\" TO \"a\"\"b\" WITH GRANT OPTION"
        );
        assert_eq!(
            one(
                pg,
                &revoke(id("o'k"), column("s", "t", "c\"d"), &["SELECT", "UPDATE"])
            ),
            "REVOKE SELECT (\"c\"\"d\"), UPDATE (\"c\"\"d\") ON TABLE \"s\".\"t\" FROM \"o'k\""
        );
        let function = GrantObject {
            detail: Some("a integer, b text".into()),
            ..object(GrantObjectKind::Function, Some("s"), Some("f"))
        };
        assert_eq!(
            one(pg, &grant(id("é"), function, &["EXECUTE"], false)),
            "GRANT EXECUTE ON FUNCTION \"s\".\"f\"(a integer, b text) TO \"é\""
        );
        let procedure = object(GrantObjectKind::Procedure, Some("s"), Some("p"));
        assert_eq!(
            one(pg, &revoke(id("u@h"), procedure, &["EXECUTE"])),
            "REVOKE EXECUTE ON PROCEDURE \"s\".\"p\" FROM \"u@h\""
        );
        let database = object(GrantObjectKind::Database, None, Some("x]y"));
        assert_eq!(
            one(
                pg,
                &grant(id("r"), database, &["CONNECT", "TEMPORARY"], false)
            ),
            "GRANT CONNECT, TEMPORARY ON DATABASE \"x]y\" TO \"r\""
        );
        let schema = object(GrantObjectKind::Schema, Some("b`t"), None);
        assert_eq!(
            one(pg, &grant(id("r"), schema, &["USAGE"], false)),
            "GRANT USAGE ON SCHEMA \"b`t\" TO \"r\""
        );
        let sequence = object(GrantObjectKind::Sequence, Some("s"), Some("q"));
        assert_eq!(
            one(pg, &grant(id("r"), sequence, &["USAGE"], false)),
            "GRANT USAGE ON SEQUENCE \"s\".\"q\" TO \"r\""
        );
        assert_eq!(
            one(pg, &create("a\"b", false, true, Some(SECRET))),
            "CREATE ROLE \"a\"\"b\" WITH LOGIN PASSWORD '********'"
        );
        assert_eq!(
            one(pg, &create("r", true, false, None)),
            "CREATE ROLE \"r\" WITH NOLOGIN"
        );
        assert_eq!(one(pg, &dropping(id("o'k"))), "DROP ROLE \"o'k\"");
        let disable = login_change(id("u"), false);
        assert_eq!(one(pg, &disable), "ALTER ROLE \"u\" WITH NOLOGIN");
        let member = PrincipalChange::Membership {
            id: id("u"),
            role: id("a\"b"),
            add: true,
        };
        assert_eq!(one(pg, &member), "GRANT \"a\"\"b\" TO \"u\"");
        let leave = PrincipalChange::Membership {
            id: id("u"),
            role: id("r"),
            add: false,
        };
        assert_eq!(one(pg, &leave), "REVOKE \"r\" FROM \"u\"");
    }

    #[test]
    fn mysql_statements_name_accounts_by_user_and_host() {
        let my = Engine::Mysql;
        let procedure = object(GrantObjectKind::Procedure, Some("db"), Some("p"));
        assert_eq!(
            one(
                my,
                &grant(account("u", "%"), procedure, &["EXECUTE"], false)
            ),
            "GRANT EXECUTE ON PROCEDURE `db`.`p` TO 'u'@'%'"
        );
        let function = object(GrantObjectKind::Function, Some("b`t"), Some("f"));
        assert_eq!(
            one(
                my,
                &revoke(account("o'k", "10.0.0.%"), function, &["ALTER ROUTINE"])
            ),
            "REVOKE ALTER ROUTINE ON FUNCTION `b``t`.`f` FROM 'o''k'@'10.0.0.%'"
        );
        let database = object(GrantObjectKind::Database, None, Some("db"));
        assert_eq!(
            one(my, &grant(account("u@h", "%"), database, &["SELECT"], true)),
            "GRANT SELECT ON `db`.* TO 'u@h'@'%' WITH GRANT OPTION"
        );
        assert_eq!(
            one(
                my,
                &grant(
                    account("é", "%"),
                    column("db", "t", "c"),
                    &["UPDATE"],
                    false
                )
            ),
            "GRANT UPDATE (`c`) ON `db`.`t` TO 'é'@'%'"
        );
        let server = object(GrantObjectKind::Server, None, None);
        assert_eq!(
            one(
                my,
                &revoke(account("u", "%"), server, &["PROCESS", "BACKUP_ADMIN"])
            ),
            "REVOKE PROCESS, BACKUP_ADMIN ON *.* FROM 'u'@'%'"
        );
        let user = placed(create("o'k", false, true, Some(SECRET)), "localhost");
        assert_eq!(
            one(my, &user),
            "CREATE USER 'o''k'@'localhost' IDENTIFIED BY '********'"
        );
        assert_eq!(
            one(my, &create("x]y", false, false, None)),
            "CREATE USER 'x]y'@'%' ACCOUNT LOCK"
        );
        assert_eq!(
            one(my, &create("r", true, false, None)),
            "CREATE ROLE 'r'@'%'"
        );
        let drop = dropping(account("u@h", "%"));
        assert_eq!(one(my, &drop), "DROP USER 'u@h'@'%'");
        let lock = login_change(account("u", "%"), false);
        assert_eq!(one(my, &lock), "ALTER USER 'u'@'%' ACCOUNT LOCK");
        let member = PrincipalChange::Membership {
            id: account("u", "%"),
            role: account("r", "%"),
            add: true,
        };
        assert_eq!(one(my, &member), "GRANT 'r'@'%' TO 'u'@'%'");
    }

    #[test]
    fn mariadb_roles_have_no_host() {
        let maria = Engine::Mariadb;
        let role = placed(create("b`t", true, false, None), "%");
        assert_eq!(one(maria, &role), "CREATE ROLE `b``t`");
        assert_eq!(one(maria, &dropping(id("b`t"))), "DROP ROLE `b``t`");
        let member = PrincipalChange::Membership {
            id: account("u", "%"),
            role: id("b`t"),
            add: false,
        };
        assert_eq!(one(maria, &member), "REVOKE `b``t` FROM 'u'@'%'");
        let table = object(GrantObjectKind::Table, Some("db"), Some("t"));
        assert_eq!(
            one(maria, &grant(id("b`t"), table, &["SELECT"], false)),
            "GRANT SELECT ON `db`.`t` TO `b``t`"
        );
    }

    #[test]
    fn mssql_statements_use_securable_classes() {
        let ms = Engine::Mssql;
        let schema = object(GrantObjectKind::Schema, Some("s"), None);
        assert_eq!(
            one(ms, &revoke(id("x]y"), schema, &["SELECT"])),
            "REVOKE SELECT ON SCHEMA::[s] FROM [x]]y] CASCADE"
        );
        let table = object(GrantObjectKind::Table, Some("dbo"), Some("o'k"));
        assert_eq!(
            one(ms, &grant(id("u"), table, &["SELECT", "INSERT"], true)),
            "GRANT SELECT, INSERT ON OBJECT::[dbo].[o'k] TO [u] WITH GRANT OPTION"
        );
        assert_eq!(
            one(
                ms,
                &grant(id("u"), column("s", "t", "c]d"), &["UPDATE"], false)
            ),
            "GRANT UPDATE ON OBJECT::[s].[t] ([c]]d]) TO [u]"
        );
        let database = object(GrantObjectKind::Database, None, Some("shop"));
        assert_eq!(
            one(ms, &grant(id("u"), database, &["CREATE TABLE"], false)),
            "GRANT CREATE TABLE TO [u]"
        );
        let server = object(GrantObjectKind::Server, None, None);
        assert_eq!(
            one(ms, &revoke(id("o'k"), server, &["VIEW SERVER STATE"])),
            "EXEC master.sys.sp_executesql N'REVOKE VIEW SERVER STATE FROM [o''k] CASCADE'"
        );
        assert_eq!(
            sql(ms, &create("x]y", false, true, Some(SECRET))),
            [
                "CREATE LOGIN [x]]y] WITH PASSWORD = N'********'",
                "CREATE USER [x]]y] FOR LOGIN [x]]y]",
            ]
        );
        let for_login = mapped_to(create("u", false, true, None), "l]x");
        assert_eq!(one(ms, &for_login), "CREATE USER [u] FOR LOGIN [l]]x]");
        assert_eq!(
            one(ms, &create("u", false, false, None)),
            "CREATE USER [u] WITHOUT LOGIN"
        );
        assert_eq!(one(ms, &create("r", true, false, None)), "CREATE ROLE [r]");
        for (principal, statement) in [
            (PrincipalKind::User, "DROP USER [o'k]"),
            (PrincipalKind::Role, "DROP ROLE [o'k]"),
            (PrincipalKind::Login, "DROP LOGIN [o'k]"),
        ] {
            let drop = PrincipalChange::Drop {
                id: id("o'k"),
                principal,
            };
            assert_eq!(one(ms, &drop), statement);
        }
        let enable = login_change(id("x]y"), true);
        assert_eq!(one(ms, &enable), "ALTER LOGIN [x]]y] ENABLE");
        let member = PrincipalChange::Membership {
            id: id("u"),
            role: id("db_datareader"),
            add: true,
        };
        assert_eq!(
            one(ms, &member),
            "ALTER ROLE [db_datareader] ADD MEMBER [u]"
        );
    }

    #[test]
    fn privileges_outside_the_allow_list_are_refused() {
        let table = object(GrantObjectKind::Table, Some("s"), Some("t"));
        for engine in ENGINES {
            for privilege in [
                "EXECUTE",
                "SELECT; DROP TABLE x",
                "select",
                "ALL PRIVILEGES",
            ] {
                let change = grant(id("u"), table.clone(), &[privilege], false);
                principal_statements(engine, &change, true).unwrap_err();
            }
            for privilege in [
                "SELECT; DROP TABLE x",
                "select",
                " SELECT",
                "SELECT)",
                "SELECT  INSERT",
                "SELECT FROM A GRANT CONTROL TO B REVOKE SELECT",
                "CONTROL AS DBO",
            ] {
                let change = revoke(id("u"), table.clone(), &[privilege]);
                principal_statements(engine, &change, true).unwrap_err();
            }
        }
        let database = object(GrantObjectKind::Database, None, Some("db"));
        let pg_table_only = grant(id("u"), database, &["SELECT"], false);
        principal_statements(Engine::Postgres, &pg_table_only, true).unwrap_err();
        let schema = object(GrantObjectKind::Schema, Some("s"), None);
        let mysql_schema = revoke(account("u", "%"), schema, &["SELECT"]);
        principal_statements(Engine::Mysql, &mysql_schema, true).unwrap_err();
        let listed = revoke(id("u"), table.clone(), &["MAINTAIN"]);
        principal_statements(Engine::Postgres, &listed, true).unwrap();
        let phrase = revoke(id("u"), table, &["VIEW DEFINITION", "TAKE OWNERSHIP"]);
        principal_statements(Engine::Mssql, &phrase, true).unwrap();
    }

    #[test]
    fn objects_must_name_what_they_grant_on() {
        let nameless = object(GrantObjectKind::Table, Some("s"), None);
        for engine in ENGINES {
            let change = grant(id("u"), nameless.clone(), &["SELECT"], false);
            principal_statements(engine, &change, true).unwrap_err();
        }
        let no_column = object(GrantObjectKind::Column, Some("s"), Some("t"));
        let change = grant(id("u"), no_column, &["SELECT"], false);
        principal_statements(Engine::Postgres, &change, true).unwrap_err();
    }

    #[test]
    fn routine_arguments_stay_inside_their_parentheses() {
        for fine in [
            "",
            "integer",
            "a integer, b text[]",
            "\"x;y\" numeric(10, 2)",
        ] {
            assert_eq!(routine_arguments(fine).unwrap(), fine);
        }
        for hostile in [
            "int) TO PUBLIC; --",
            "int); DROP TABLE t; --",
            "int) TO \"x\", (int",
            "text DEFAULT 'x'",
            "int -- comment",
            "int /* c */",
            "$$",
            "\"open",
            "((int)",
        ] {
            routine_arguments(hostile).unwrap_err();
        }
    }

    #[test]
    fn previews_mask_every_password() {
        let changes = [
            create("u", false, true, Some(SECRET)),
            password_change(account("u", "%")),
        ];
        for engine in ENGINES {
            for change in &changes {
                for statement in sql(engine, change) {
                    assert!(!statement.contains("s3cr"), "{statement}");
                }
            }
        }
        let plain = principal_statements(Engine::Postgres, &changes[1], false).unwrap();
        assert!(
            plain[0].contains("WITH PASSWORD 'SCRAM-SHA-256$4096:"),
            "{plain:?}"
        );
        assert!(!plain[0].contains("s3cr"), "{plain:?}");
        let mysql = principal_statements(Engine::Mysql, &changes[1], false).unwrap();
        assert_eq!(mysql, ["ALTER USER 'u'@'%' IDENTIFIED BY 's3cr''et\\\\pw'"]);
        let mssql = principal_statements(Engine::Mssql, &changes[1], false).unwrap();
        assert_eq!(mssql, ["ALTER LOGIN [u] WITH PASSWORD = N's3cr''et\\pw'"]);
    }

    #[test]
    fn errors_lose_the_password_in_any_spelling() {
        let change = password_change(account("u", "%"));
        for engine in ENGINES {
            let literal = string_literal(engine, SECRET);
            let echoed = format!("at {literal} on line 1; raw {SECRET}");
            let error = redacted(engine, &change, DbError::new(DbErrorKind::Syntax, echoed));
            assert!(!error.message.contains("s3cr"), "{}", error.message);
            assert!(error.message.contains(MASK), "{}", error.message);
            assert_eq!(error.kind, DbErrorKind::Syntax);
        }
        let truncated = "You have an error in your SQL syntax; near 's3c' at line 1";
        let error = DbError::new(DbErrorKind::Syntax, truncated);
        let error = redacted(Engine::Mysql, &change, error);
        assert!(!error.message.contains("s3c"), "{}", error.message);
        assert_eq!(error.kind, DbErrorKind::Syntax);
        let unrelated = DbError::new(DbErrorKind::Syntax, "near 'DROP' at line 1");
        let kept = redacted(Engine::Mysql, &dropping(id("u")), unrelated);
        assert_eq!(kept.message, "near 'DROP' at line 1");
        let other = redacted(
            Engine::Mysql,
            &dropping(id("u")),
            DbError::new(DbErrorKind::Other, "kept"),
        );
        assert_eq!(other.message, "kept");
    }

    #[test]
    fn the_connected_account_cannot_drop_or_disable_itself() {
        let me = id("alice");
        let drop = dropping(id("alice"));
        refusal(Engine::Postgres, &drop, Some(&me));
        let disable = login_change(id("alice"), false);
        refusal(Engine::Postgres, &disable, Some(&me));
        let enable = login_change(id("alice"), true);
        check_change(Engine::Postgres, &enable, Some(&me)).unwrap();
        check_change(Engine::Postgres, &drop, Some(&id("bob"))).unwrap();
        check_change(Engine::Postgres, &drop, None).unwrap();
        let root = account("root", "%");
        let same_user = dropping(account("root", "localhost"));
        check_change(Engine::Mysql, &same_user, Some(&root)).unwrap();
        refusal(Engine::Mysql, &dropping(root.clone()), Some(&root));
        let upper = dropping(id("ALICE"));
        refusal(Engine::Mssql, &upper, Some(&me));
        check_change(Engine::Postgres, &upper, Some(&me)).unwrap();
    }

    #[test]
    fn built_in_principals_are_not_dropped() {
        for name in [
            "db_owner",
            "DBO",
            "public",
            "##MS_PolicyEventProcessingLogin##",
            "sa",
        ] {
            refusal(Engine::Mssql, &dropping(id(name)), None);
        }
        let system = dropping(account("mysql.sys", "localhost"));
        refusal(Engine::Mysql, &system, None);
        refusal(Engine::Postgres, &dropping(id("pg_monitor")), None);
        let member = PrincipalChange::Membership {
            id: id("u"),
            role: id("db_datareader"),
            add: true,
        };
        check_change(Engine::Mssql, &member, None).unwrap();
        let public = dropping(id("PUBLIC"));
        refusal(Engine::Mariadb, &public, None);
        check_change(Engine::Mysql, &public, None).unwrap();
    }

    #[test]
    fn changes_that_cannot_apply_are_refused() {
        for engine in [Engine::Mysql, Engine::Mariadb] {
            let role_password = password_change(id("r"));
            refusal(engine, &role_password, None);
        }
        let server = object(GrantObjectKind::Server, None, None);
        for engine in ENGINES {
            let widen = grant(account("u", "%"), server.clone(), &["PROCESS"], false);
            refusal(engine, &widen, None);
            let nothing = grant(
                id("u"),
                object(GrantObjectKind::Table, Some("s"), Some("t")),
                &[],
                false,
            );
            refusal(engine, &nothing, None);
            let itself = PrincipalChange::Membership {
                id: account("r", "%"),
                role: account("r", "%"),
                add: true,
            };
            refusal(engine, &itself, None);
            refusal(engine, &create("r", true, true, None), None);
            refusal(engine, &create("r", true, false, Some(SECRET)), None);
            refusal(engine, &create("u", false, true, Some("")), None);
        }
        let into_account = PrincipalChange::Membership {
            id: account("u", "%"),
            role: account("v", "%"),
            add: true,
        };
        refusal(Engine::Mariadb, &into_account, None);
        check_change(Engine::Mysql, &into_account, None).unwrap();
        for engine in [Engine::Mssql, Engine::Mysql, Engine::Mariadb] {
            refusal(engine, &create("u", false, true, None), None);
        }
        check_change(Engine::Postgres, &create("u", false, true, None), None).unwrap();
        let for_login = mapped_to(create("u", false, true, None), "l");
        refusal(Engine::Postgres, &for_login, None);
        let with_password = mapped_to(create("u", false, true, Some(SECRET)), "l");
        refusal(Engine::Mssql, &with_password, None);
    }

    #[test]
    fn names_are_present_short_and_nul_free() {
        let named = |name: &str| dropping(id(name));
        for engine in ENGINES {
            refusal(engine, &named(""), None);
            refusal(engine, &named("  "), None);
            refusal(engine, &named("a\0b"), None);
            refusal(engine, &named(&"é".repeat(129)), None);
            check_change(engine, &named(&"é".repeat(128)), None).unwrap();
            let table = object(GrantObjectKind::Table, Some(""), Some("t"));
            refusal(engine, &grant(id("u"), table, &["SELECT"], false), None);
            let nul = create("u", false, true, Some("a\0b"));
            refusal(engine, &nul, None);
        }
        let empty_host = dropping(account("u", ""));
        refusal(Engine::Mysql, &empty_host, None);
        let unsupported = check_change(Engine::Sqlite, &named("u"), None).unwrap_err();
        assert_eq!(unsupported.kind, DbErrorKind::Unsupported);
        let preview = principal_statements(Engine::Sqlite, &named("u"), true).unwrap_err();
        assert_eq!(preview.kind, DbErrorKind::Unsupported);
    }

    fn text(cells: &[Option<&str>]) -> Vec<Value> {
        let cell = |c: &Option<&str>| c.map_or(Value::Null, |t| Value::Text(t.into()));
        cells.iter().map(cell).collect()
    }

    #[test]
    fn rows_become_principals_with_flags_and_memberships() {
        let mut row = text(&[
            Some("app"),
            None,
            Some("user"),
            None,
            Some("superuser,createDb,,bogus"),
        ]);
        row[3] = Value::Bool(true);
        let app = principal_row(row).unwrap();
        assert_eq!(app.id, id("app"));
        assert_eq!(app.kind, PrincipalKind::User);
        assert!(app.can_login);
        assert_eq!(
            app.flags,
            [PrincipalFlag::Superuser, PrincipalFlag::CreateDb]
        );

        let mut mysql = text(&[Some("u@h"), Some("%"), Some("role"), None, Some("locked")]);
        mysql[3] = Value::Int(0);
        let role = principal_row(mysql).unwrap();
        assert_eq!(role.id, account("u@h", "%"));
        assert_eq!((role.kind, role.can_login), (PrincipalKind::Role, false));
        assert_eq!(role.flags, [PrincipalFlag::Locked]);

        let mut login = text(&[
            Some("x]y"),
            None,
            Some("login"),
            None,
            Some("superuser,disabled,superuser,"),
        ]);
        login[3] = Value::Int(0);
        let login = principal_row(login).unwrap();
        assert_eq!(login.kind, PrincipalKind::Login);
        assert_eq!(
            login.flags,
            [PrincipalFlag::Superuser, PrincipalFlag::Disabled]
        );
        let expired = text(&[
            Some("e"),
            None,
            Some("user"),
            Some("1"),
            Some("passwordExpired,bypassRls"),
        ]);
        let expired = principal_row(expired).unwrap();
        assert_eq!(
            expired.flags,
            [PrincipalFlag::PasswordExpired, PrincipalFlag::BypassRls]
        );

        assert!(principal_row(text(&[None, None, Some("user"), None, None])).is_none());
        assert!(principal_row(text(&[Some("a"), None, Some("group"), None, None])).is_none());
        assert!(principal_row(text(&[Some("a")])).is_none());

        let mut principals = vec![app, role];
        let edges = vec![
            text(&[Some("app"), None, Some("readers"), None]),
            text(&[Some("app"), None, Some("readers"), None]),
            text(&[Some("u@h"), Some("%"), Some("r"), Some("%")]),
            text(&[Some("u@h"), Some("localhost"), Some("other"), Some("%")]),
            text(&[None, None, Some("r"), None]),
        ];
        attach_memberships(&mut principals, edges);
        assert_eq!(principals[0].member_of, [id("readers")]);
        assert_eq!(principals[1].member_of, [account("r", "%")]);
    }

    #[test]
    fn mysql_grantees_fall_back_to_accounts() {
        assert_eq!(grantee("'u@h'@'%'"), Some(account("u@h", "%")));
        assert_eq!(grantee("'o'k'@'10.%'"), Some(account("o'k", "10.%")));
        assert_eq!(grantee("'role'"), Some(id("role")));
        assert_eq!(grantee("bare"), None);
        let user = grantee_row(text(&[Some("'app'@'%'")])).unwrap();
        assert_eq!((user.kind, user.can_login), (PrincipalKind::User, true));
        assert!(user.member_of.is_empty() && user.flags.is_empty());
        let role = grantee_row(text(&[Some("'r'")])).unwrap();
        assert_eq!((role.kind, role.can_login), (PrincipalKind::Role, false));
    }

    #[test]
    fn rows_become_grants_including_denials() {
        let row = text(&[
            Some("column"),
            Some("s"),
            Some("t"),
            Some("c"),
            Some("UPDATE"),
            Some("withGrantOption"),
        ]);
        let granted = grant_row(row).unwrap();
        assert_eq!(granted.object, column("s", "t", "c"));
        assert_eq!(granted.privilege, "UPDATE");
        assert_eq!(granted.state, GrantState::WithGrantOption);
        let denied = text(&[
            Some("schema"),
            Some("s"),
            None,
            None,
            Some("DELETE"),
            Some("denied"),
        ]);
        let denied = grant_row(denied).unwrap();
        assert_eq!(denied.state, GrantState::Denied);
        assert_eq!(
            denied.object,
            object(GrantObjectKind::Schema, Some("s"), None)
        );
        let server = text(&[
            Some("server"),
            None,
            None,
            None,
            Some("CONNECT SQL"),
            Some("granted"),
        ]);
        assert_eq!(
            grant_row(server).unwrap().object.kind,
            GrantObjectKind::Server
        );
        assert!(grant_row(text(&[
            Some("view"),
            None,
            None,
            None,
            Some("SELECT"),
            Some("granted")
        ]))
        .is_none());
        assert!(grant_row(text(&[
            Some("table"),
            None,
            None,
            None,
            Some("SELECT"),
            Some("maybe")
        ]))
        .is_none());
    }

    #[test]
    fn identities_split_mysql_accounts_at_the_last_at() {
        assert_eq!(identity(Server::Mysql, "u@h@%".into()), account("u@h", "%"));
        assert_eq!(
            identity(Server::Mariadb, "root@localhost".into()),
            account("root", "localhost")
        );
        assert_eq!(identity(Server::Postgres, "u@h".into()), id("u@h"));
        assert_eq!(identity(Server::Mssql, "dbo".into()), id("dbo"));
    }

    #[test]
    fn grant_reads_bind_the_principal() {
        let pg = grant_queries(Server::Postgres, &id("a\"b"), PrincipalKind::User);
        assert_eq!(pg.len(), 1);
        assert_eq!(pg[0].params, [Some("a\"b".to_owned())]);
        assert!(pg[0].sql.contains("aclexplode(o.acl)") && pg[0].sql.contains("t.attacl"));
        let mssql = grant_queries(Server::Mssql, &id("x"), PrincipalKind::User);
        assert!(
            mssql[0].sql.contains("sys.database_permissions")
                && mssql[0].sql.contains("sys.server_permissions")
        );
        assert!(!mssql[0].sql.contains("SUSER_SID"));
        let login = grant_queries(Server::Mssql, &id("x"), PrincipalKind::Login);
        assert!(!login[0].sql.contains("sys.database_permissions"));
        assert!(login[0].sql.contains("sp.sid = SUSER_SID(@P1)"));
        let mysql = grant_queries(Server::Mariadb, &id("r"), PrincipalKind::Role);
        assert_eq!(mysql[0].params.len(), 8);
        assert_eq!(
            mysql[0].params[..2],
            [Some("'r'@''".to_owned()), Some("'r'".to_owned())]
        );
        assert!(!mysql[0].optional && mysql[1].optional);
        let (user, host) = (Some("r".to_owned()), Some(String::new()));
        assert_eq!(mysql[1].params, [user.clone(), host.clone(), user, host]);
        assert!(mysql[1].sql.contains("mysql.procs_priv"));
    }

    #[test]
    fn grantable_lists_only_offered_targets() {
        let kinds = |server| {
            grantable(server)
                .into_iter()
                .map(|s| s.object)
                .collect::<Vec<_>>()
        };
        use GrantObjectKind as K;
        let all = [
            K::Database,
            K::Schema,
            K::Table,
            K::Sequence,
            K::Function,
            K::Procedure,
        ];
        assert_eq!(kinds(Server::Postgres), all);
        assert_eq!(kinds(Server::Mssql), all);
        assert_eq!(
            kinds(Server::Mysql),
            [K::Database, K::Table, K::Function, K::Procedure]
        );
        let pg = grantable(Server::Postgres);
        assert_eq!(pg[0].names, ["CONNECT", "CREATE", "TEMPORARY"]);
    }

    #[test]
    fn changes_and_overviews_travel_as_camel_case_json() {
        let change: PrincipalChange = serde_json::from_str(
            r#"{"kind":"grant","id":{"name":"u","host":"%"},
                "object":{"kind":"table","schema":"db","name":"t"},
                "privileges":["SELECT"],"grantOption":true}"#,
        )
        .unwrap();
        assert_eq!(
            one(Engine::Mysql, &change),
            "GRANT SELECT ON `db`.`t` TO 'u'@'%' WITH GRANT OPTION"
        );
        let login: PrincipalChange = serde_json::from_str(
            r#"{"kind":"create","name":"u","role":false,"login":true,"forLogin":"l"}"#,
        )
        .unwrap();
        assert_eq!(one(Engine::Mssql, &login), "CREATE USER [u] FOR LOGIN [l]");
        let set: PrincipalChange = serde_json::from_str(
            r#"{"kind":"setLogin","id":{"name":"u"},"principal":"user","enabled":false}"#,
        )
        .unwrap();
        assert_eq!(one(Engine::Postgres, &set), "ALTER ROLE \"u\" WITH NOLOGIN");

        let note = serde_json::to_value(UsersNote::GrantsUnavailable {
            message: "no".into(),
        })
        .unwrap();
        assert_eq!(
            note,
            serde_json::json!({"kind": "grantsUnavailable", "message": "no"})
        );
        let limited = serde_json::to_value(UsersNote::AccountsFromGrants).unwrap();
        assert_eq!(limited, serde_json::json!({"kind": "accountsFromGrants"}));
        let mut principal = principal(
            id("u"),
            PrincipalKind::User,
            true,
            vec![PrincipalFlag::CreateDb],
        );
        principal.member_of.push(id("r"));
        let json = serde_json::to_value(&principal).unwrap();
        assert_eq!(json["canLogin"], true);
        assert_eq!(json["memberOf"][0]["name"], "r");
        assert_eq!(json["flags"][0], "createDb");
        assert_eq!(json["id"]["host"], serde_json::Value::Null);
    }

    fn scripted(answers: Vec<(&'static str, &'static str)>) -> Script {
        Script {
            answers,
            ..Script::default()
        }
    }

    fn leaked(sql: String) -> &'static str {
        Box::leak(sql.into_boxed_str())
    }

    fn ran(driver: &Script, prefix: &str) -> bool {
        driver.log.iter().any(|sql| sql.starts_with(prefix))
    }

    #[tokio::test]
    async fn the_catalog_refuses_a_role_password_and_on_some_engines_members_of_a_non_role() {
        let my = Engine::Mysql;
        let identity = ("SELECT CURRENT_USER()", "root@%");
        let listing = leaked(principals_sql(Server::Mysql));
        let joining = |role: PrincipalId| PrincipalChange::Membership {
            id: account("u", "%"),
            role,
            add: true,
        };
        let unlock = |id: PrincipalId| login_change(id, true);

        let mut role = scripted(vec![identity, (listing, "r|%|role|0|")]);
        let refused = apply(&mut role, my, &password_change(account("r", "%"))).await;
        assert_eq!(refused.unwrap_err().message, ROLE_PASSWORD);
        let refused = apply(&mut role, my, &unlock(account("r", "%"))).await;
        assert_eq!(refused.unwrap_err().message, ROLE_LOGIN);
        assert!(!ran(&role, "ALTER"), "{:?}", role.log);
        apply(&mut role, my, &joining(account("r", "%")))
            .await
            .unwrap();
        assert_eq!(role.log.last().unwrap(), "GRANT 'r'@'%' TO 'u'@'%'");

        let mut user = scripted(vec![identity, (listing, "v|%|user|1|")]);
        apply(&mut user, my, &joining(account("v", "%")))
            .await
            .unwrap();
        assert_eq!(user.log.last().unwrap(), "GRANT 'v'@'%' TO 'u'@'%'");
        apply(&mut user, my, &password_change(account("v", "%")))
            .await
            .unwrap();
        assert!(
            ran(&user, "ALTER USER 'v'@'%' IDENTIFIED BY"),
            "{:?}",
            user.log
        );
        apply(&mut user, my, &unlock(account("v", "%")))
            .await
            .unwrap();
        assert_eq!(
            user.log.last().unwrap(),
            "ALTER USER 'v'@'%' ACCOUNT UNLOCK"
        );
    }

    #[tokio::test]
    async fn mysql_keeps_backslashes_when_the_server_does_not_escape_with_them() {
        let identity = ("SELECT CURRENT_USER()", "root@%");
        let mode = (MYSQL_MODE, "STRICT_TRANS_TABLES,NO_BACKSLASH_ESCAPES");
        let mut driver = scripted(vec![identity, mode]);
        let change = password_change(account("u", "%"));
        apply(&mut driver, Engine::Mysql, &change).await.unwrap();
        let statement = "ALTER USER 'u'@'%' IDENTIFIED BY 's3cr''et\\pw'";
        assert!(
            driver.log.iter().any(|s| s == statement),
            "{:?}",
            driver.log
        );
        let echoed = DbError::new(DbErrorKind::Other, "rejected 's3cr''et\\pw'");
        let error = redacted(Engine::Mysql, &change, echoed);
        assert!(!error.message.contains("s3cr"), "{}", error.message);
    }

    #[tokio::test]
    async fn postgres_before_10_sets_no_password() {
        let identity = ("SELECT current_user::text", "alice");
        let change = password_change(id("bob"));
        let mut old = scripted(vec![identity, (PG_VERSION, "90624")]);
        let refused = apply(&mut old, Engine::Postgres, &change).await;
        assert_eq!(refused.unwrap_err().message, SCRAM_VERSION);
        assert!(!ran(&old, "ALTER"), "{:?}", old.log);
        let mut current = scripted(vec![identity, (PG_VERSION, "160004")]);
        apply(&mut current, Engine::Postgres, &change)
            .await
            .unwrap();
        assert!(
            ran(&current, "ALTER ROLE \"bob\" WITH PASSWORD 'SCRAM-SHA-256$"),
            "{:?}",
            current.log
        );
    }

    #[tokio::test]
    async fn sql_server_drops_only_the_kind_the_row_shows() {
        let ms = Engine::Mssql;
        let identity = ("SELECT USER_NAME(), SUSER_NAME()", "dbo|sa");
        let listing = leaked(principals_sql(Server::Mssql));
        let drop = |principal| PrincipalChange::Drop {
            id: id("reporting"),
            principal,
        };
        let mut role = scripted(vec![identity, (listing, "reporting|NULL|role|0|")]);
        let refused = apply(&mut role, ms, &drop(PrincipalKind::Login)).await;
        assert_eq!(refused.unwrap_err().message, KIND_CHANGED);
        assert!(!ran(&role, "DROP"), "{:?}", role.log);
        apply(&mut role, ms, &drop(PrincipalKind::Role))
            .await
            .unwrap();
        assert!(ran(&role, "DROP ROLE [reporting]"), "{:?}", role.log);
        assert!(!ran(&role, "DROP LOGIN"), "{:?}", role.log);
    }

    #[tokio::test]
    async fn sql_server_members_join_only_database_roles() {
        let ms = Engine::Mssql;
        let identity = ("SELECT USER_NAME(), SUSER_NAME()", "dbo|sa");
        let listing = leaked(principals_sql(Server::Mssql));
        let joining = |role: &str| PrincipalChange::Membership {
            id: id("u"),
            role: id(role),
            add: true,
        };
        let mut user = scripted(vec![identity, (listing, "v|NULL|user|1|")]);
        let refused = apply(&mut user, ms, &joining("v")).await;
        assert_eq!(refused.unwrap_err().message, ROLES_HAVE_MEMBERS);
        assert!(!ran(&user, "ALTER ROLE"), "{:?}", user.log);
        let mut role = scripted(vec![identity, (listing, "r|NULL|role|0|")]);
        apply(&mut role, ms, &joining("r")).await.unwrap();
        assert!(
            ran(&role, "ALTER ROLE [r] ADD MEMBER [u]"),
            "{:?}",
            role.log
        );
    }

    #[tokio::test]
    async fn sql_server_changes_the_login_a_user_maps_to() {
        let ms = Engine::Mssql;
        let identity = ("SELECT USER_NAME(), SUSER_NAME()", "dbo|sa");
        let login = leaked(mssql_login_sql(PrincipalKind::User));
        let set_login = |name: &str, enabled| login_change(id(name), enabled);

        let mut mapped = scripted(vec![identity, (login, "l]x")]);
        let preview = prepare(&mut mapped, ms, &set_login("u", false), true).await;
        assert_eq!(preview.unwrap(), ["ALTER LOGIN [l]]x] DISABLE"]);
        let password = password_change(id("u"));
        let masked = prepare(&mut mapped, ms, &password, true).await.unwrap();
        assert_eq!(masked, ["ALTER LOGIN [l]]x] WITH PASSWORD = N'********'"]);
        apply(&mut mapped, ms, &set_login("u", false))
            .await
            .unwrap();
        let server = object(GrantObjectKind::Server, None, None);
        let revoking = revoke(id("u"), server, &["VIEW SERVER STATE"]);
        apply(&mut mapped, ms, &revoking).await.unwrap();
        for sql in [
            "ALTER LOGIN [l]]x] DISABLE",
            "EXEC master.sys.sp_executesql N'REVOKE VIEW SERVER STATE FROM [l]]x] CASCADE'",
        ] {
            assert!(mapped.log.iter().any(|s| s == sql), "{:?}", mapped.log);
        }

        let mut own = scripted(vec![identity, (login, "SA")]);
        let refused = apply(&mut own, ms, &set_login("admin", false)).await;
        assert_eq!(refused.unwrap_err().message, DISABLE_SELF);
        apply(&mut own, ms, &set_login("admin", true))
            .await
            .unwrap();

        let mut without = scripted(vec![identity]);
        let password = password_change(id("r"));
        let refused = apply(&mut without, ms, &password).await;
        assert_eq!(refused.unwrap_err().message, "This user has no login");
        assert!(!ran(&without, "ALTER"), "{:?}", without.log);
    }

    #[tokio::test]
    async fn sql_server_resolves_a_login_row_apart_from_a_same_named_user() {
        let ms = Engine::Mssql;
        let identity = ("SELECT USER_NAME(), SUSER_NAME()", "dbo|sa");
        let of_user = leaked(mssql_login_sql(PrincipalKind::User));
        let of_login = leaked(mssql_login_sql(PrincipalKind::Login));
        let answers = vec![identity, (of_user, "other"), (of_login, "reporting")];
        let on_login = PrincipalChange::Password {
            id: id("reporting"),
            principal: PrincipalKind::Login,
            password: SECRET.into(),
        };
        let mut login = scripted(answers.clone());
        apply(&mut login, ms, &on_login).await.unwrap();
        assert!(
            ran(&login, "ALTER LOGIN [reporting] WITH PASSWORD"),
            "{:?}",
            login.log
        );
        assert!(!ran(&login, "ALTER LOGIN [other]"), "{:?}", login.log);
        let mut user = scripted(answers);
        apply(&mut user, ms, &password_change(id("reporting")))
            .await
            .unwrap();
        assert!(
            ran(&user, "ALTER LOGIN [other] WITH PASSWORD"),
            "{:?}",
            user.log
        );

        let listing = leaked(principals_sql(Server::Mssql));
        let mut role = scripted(vec![identity, (listing, "reporting|NULL|role|0|")]);
        let refused = apply(&mut role, ms, &on_login).await;
        assert_eq!(refused.unwrap_err().message, KIND_CHANGED);
        assert!(!ran(&role, "ALTER"), "{:?}", role.log);
    }
}
