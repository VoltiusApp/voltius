use crate::session::{bound_rows, count_value, Driver};
use crate::{DbError, DbErrorKind, Engine, Value};
use serde::{Deserialize, Serialize};

pub(crate) const APPLICATION_NAME: &str = "Voltius";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerActivity {
    pub sessions: Vec<ServerSession>,
    pub locks: Vec<ServerLock>,
    pub notes: Vec<ActivityNote>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerSession {
    pub id: i64,
    pub started: Option<String>,
    pub user: Option<String>,
    pub database: Option<String>,
    pub client: Option<String>,
    pub application: Option<String>,
    pub state: SessionState,
    pub state_detail: Option<String>,
    pub running_ms: Option<u64>,
    pub transaction_ms: Option<u64>,
    pub query: Option<String>,
    pub wait: Option<String>,
    pub blocked_by: Vec<i64>,
    pub current: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionState {
    Active,
    Idle,
    IdleInTransaction,
    Waiting,
    Background,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerLock {
    pub session: i64,
    pub object: String,
    pub mode: String,
    pub granted: bool,
    pub blocked_by: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ActivityNote {
    OnlyOwnSessions { privilege: String },
    QueryTextHidden,
    LocksUnavailable { message: String },
    LocksSummaryOnly,
    LockNamesCurrentDatabase,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EndMode {
    Cancel,
    Terminate,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndTarget {
    pub id: i64,
    pub started: Option<String>,
    pub user: Option<String>,
    pub host: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EndOutcome {
    Done,
    AlreadyEnded,
    NotSupported,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Server {
    Postgres,
    Mysql,
    Mariadb,
    Mssql,
}

fn server(engine: Engine) -> Result<Server, DbError> {
    match engine {
        Engine::Postgres => Ok(Server::Postgres),
        Engine::Mysql => Ok(Server::Mysql),
        Engine::Mariadb => Ok(Server::Mariadb),
        Engine::Mssql => Ok(Server::Mssql),
        Engine::Sqlite => Err(DbError::new(
            DbErrorKind::Unsupported,
            "SQLite has no server sessions",
        )),
    }
}

pub(crate) fn check_supported(engine: Engine) -> Result<(), DbError> {
    server(engine).map(drop)
}

pub(crate) async fn backend_id<D: Driver>(
    driver: &mut D,
    engine: Engine,
) -> Result<Option<i64>, DbError> {
    let sql = match server(engine) {
        Ok(Server::Postgres) => "SELECT pg_catalog.pg_backend_pid()",
        Ok(Server::Mysql | Server::Mariadb) => "SELECT CONNECTION_ID()",
        Ok(Server::Mssql) => "SELECT @@SPID",
        Err(_) => return Ok(None),
    };
    let read = settled(driver.scalar(sql).await)?;
    Ok(read.ok().and_then(|value| id(&value)))
}

// Without pg_read_all_stats another role's row has a NULL backend_type, state and start.
const PG_CLIENT_ROWS: &str =
    "(a.backend_type = 'client backend' OR (a.backend_type IS NULL AND a.usesysid IS NOT NULL))";
const PG_STARTED: &str =
    "to_char(a.backend_start AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')";
const MSSQL_STARTED: &str = "CONVERT(varchar(23), s.login_time, 126)";
const MYSQL_LOCK_STATE: &str = "p.STATE LIKE 'Waiting for%lock'";

fn privilege(server: Server) -> (&'static str, ActivityNote) {
    let own = |privilege: &str| ActivityNote::OnlyOwnSessions {
        privilege: privilege.to_owned(),
    };
    match server {
        Server::Postgres => (
            "SELECT pg_catalog.pg_has_role('pg_read_all_stats', 'USAGE')",
            ActivityNote::QueryTextHidden,
        ),
        // Reading INNODB_TRX needs PROCESS, whether granted directly or through a role.
        Server::Mysql | Server::Mariadb => (
            "SELECT COUNT(*) >= 0 FROM information_schema.INNODB_TRX",
            own("PROCESS"),
        ),
        Server::Mssql => (
            "SELECT HAS_PERMS_BY_NAME(NULL, NULL, 'VIEW SERVER STATE')",
            own("VIEW SERVER STATE"),
        ),
    }
}

/// Columns: id, started, user, database, client, application, status, status detail,
/// in transaction, lock wait, running ms, transaction ms, query, wait, blocked by, current.
fn sessions_sql(server: Server, full: bool) -> String {
    match server {
        Server::Postgres => format!(
            "SELECT a.pid::int8, {PG_STARTED}, a.usename::text, a.datname::text, \
             CASE WHEN a.client_addr IS NOT NULL THEN host(a.client_addr) || ':' || a.client_port END, \
             NULLIF(a.application_name, ''), a.state, NULL::text, a.xact_start IS NOT NULL, \
             a.wait_event_type = 'Lock', \
             CASE WHEN a.state = 'active' \
             THEN (EXTRACT(EPOCH FROM clock_timestamp() - a.query_start) * 1000)::int8 END, \
             (EXTRACT(EPOCH FROM clock_timestamp() - a.xact_start) * 1000)::int8, \
             NULLIF(a.query, '<insufficient privilege>'), \
             NULLIF(concat_ws(': ', a.wait_event_type, a.wait_event), ''), \
             CASE WHEN a.wait_event_type = 'Lock' \
             THEN array_to_string(pg_catalog.pg_blocking_pids(a.pid), ',') END, \
             a.pid = pg_catalog.pg_backend_pid() \
             FROM pg_catalog.pg_stat_activity a \
             WHERE {PG_CLIENT_ROWS} ORDER BY a.pid"
        ),
        Server::Mysql | Server::Mariadb => {
            let time = if server == Server::Mariadb {
                "CAST(p.TIME_MS AS SIGNED)"
            } else {
                "p.TIME * 1000"
            };
            let (in_transaction, trx_wait, trx_case, transaction, join) = if full {
                (
                    "t.trx_id IS NOT NULL",
                    "t.trx_state = 'LOCK WAIT' OR ",
                    "WHEN t.trx_state = 'LOCK WAIT' THEN t.trx_state ",
                    "TIMESTAMPDIFF(SECOND, t.trx_started, NOW()) * 1000",
                    " LEFT JOIN information_schema.INNODB_TRX t ON t.trx_mysql_thread_id = p.ID",
                )
            } else {
                ("0", "", "", "NULL", "")
            };
            format!(
                "SELECT p.ID, NULL, p.USER, p.DB, p.HOST, NULL, p.COMMAND, p.STATE, \
                 {in_transaction}, {trx_wait}{MYSQL_LOCK_STATE}, {time}, {transaction}, p.INFO, \
                 CASE {trx_case}WHEN {MYSQL_LOCK_STATE} THEN p.STATE END, NULL, \
                 p.ID = CONNECTION_ID() \
                 FROM information_schema.PROCESSLIST p{join} ORDER BY p.ID"
            )
        }
        Server::Mssql => {
            let (query, transaction, joins) = if full {
                (
                    "t.text",
                    "DATEDIFF_BIG(MILLISECOND, x.begun, SYSDATETIME())",
                    " OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t \
                     OUTER APPLY (SELECT MIN(a.transaction_begin_time) AS begun \
                     FROM sys.dm_tran_session_transactions st \
                     JOIN sys.dm_tran_active_transactions a ON a.transaction_id = st.transaction_id \
                     WHERE st.session_id = s.session_id) x",
                )
            } else {
                ("CAST(NULL AS nvarchar(max))", "CAST(NULL AS bigint)", "")
            };
            format!(
                "SELECT CAST(s.session_id AS bigint), {MSSQL_STARTED}, s.login_name, \
                 DB_NAME(COALESCE(r.database_id, s.database_id)), s.host_name, \
                 NULLIF(s.program_name, ''), COALESCE(r.status, s.status), CAST(NULL AS nvarchar(1)), \
                 CASE WHEN s.open_transaction_count > 0 THEN 1 ELSE 0 END, \
                 CASE WHEN r.wait_type LIKE 'LCK%' THEN 1 ELSE 0 END, \
                 DATEDIFF_BIG(MILLISECOND, r.start_time, SYSDATETIME()), {transaction}, {query}, \
                 r.wait_type, NULLIF(r.blocking_session_id, 0), \
                 CASE WHEN s.session_id = @@SPID THEN 1 ELSE 0 END \
                 FROM sys.dm_exec_sessions s \
                 LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id{joins} \
                 WHERE s.is_user_process = 1 ORDER BY s.session_id"
            )
        }
    }
}

fn applications_sql(server: Server) -> Option<&'static str> {
    matches!(server, Server::Mysql | Server::Mariadb).then_some(
        "SELECT PROCESSLIST_ID, ATTR_VALUE FROM performance_schema.session_connect_attrs \
         WHERE ATTR_NAME = 'program_name'",
    )
}

const PG_LOCKS: &str = "SELECT l.pid::int8, \
    CASE WHEN c.relname IS NOT NULL THEN n.nspname || '.' || c.relname \
    WHEN l.relation IS NOT NULL THEN COALESCE(d.datname || ': ', '') || 'relation ' || l.relation::text \
    WHEN l.locktype = 'transactionid' THEN 'transaction ' || l.transactionid::text \
    WHEN l.locktype = 'virtualxid' THEN 'virtual transaction ' || l.virtualxid \
    WHEN l.locktype = 'advisory' THEN 'advisory ' || l.classid::text || ':' || l.objid::text \
    ELSE l.locktype END, \
    l.mode, l.granted, \
    CASE WHEN NOT l.granted THEN array_to_string(pg_catalog.pg_blocking_pids(l.pid), ',') END \
    FROM pg_catalog.pg_locks l \
    LEFT JOIN pg_catalog.pg_database d ON d.oid = l.database \
    LEFT JOIN pg_catalog.pg_class c ON c.oid = l.relation \
    AND d.datname = pg_catalog.current_database() \
    LEFT JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
    WHERE l.pid IS NOT NULL AND l.pid <> pg_catalog.pg_backend_pid() \
    AND NOT (l.locktype = 'virtualxid' AND l.granted) \
    ORDER BY l.granted, l.pid";

const MYSQL_DATA_LOCKS: &str = "SELECT t.PROCESSLIST_ID, \
    CONCAT(l.OBJECT_SCHEMA, '.', l.OBJECT_NAME, COALESCE(CONCAT(' (', l.INDEX_NAME, ')'), '')), \
    CONCAT(l.LOCK_TYPE, ' ', l.LOCK_MODE), l.LOCK_STATUS = 'GRANTED', \
    (SELECT CAST(GROUP_CONCAT(DISTINCT b.PROCESSLIST_ID) AS CHAR) \
    FROM performance_schema.data_lock_waits w \
    JOIN performance_schema.threads b ON b.THREAD_ID = w.BLOCKING_THREAD_ID \
    WHERE w.REQUESTING_ENGINE_LOCK_ID = l.ENGINE_LOCK_ID) \
    FROM performance_schema.data_locks l \
    JOIN performance_schema.threads t ON t.THREAD_ID = l.THREAD_ID \
    WHERE t.PROCESSLIST_ID <> CONNECTION_ID() \
    ORDER BY l.LOCK_STATUS = 'GRANTED', t.PROCESSLIST_ID";

const MYSQL_TRX_WAITS: &str = "(SELECT CAST(GROUP_CONCAT(DISTINCT b.trx_mysql_thread_id) AS CHAR) \
    FROM information_schema.INNODB_LOCK_WAITS w \
    JOIN information_schema.INNODB_TRX b ON b.trx_id = w.blocking_trx_id \
    WHERE w.requesting_trx_id = t.trx_id)";

fn mysql_transactions(blockers: &str) -> String {
    format!(
        "SELECT t.trx_mysql_thread_id, \
         CONCAT(t.trx_tables_locked, ' table(s), ', t.trx_rows_locked, ' row(s)'), \
         t.trx_state, t.trx_state <> 'LOCK WAIT', {blockers} \
         FROM information_schema.INNODB_TRX t \
         WHERE t.trx_mysql_thread_id <> CONNECTION_ID() \
         ORDER BY t.trx_state <> 'LOCK WAIT', t.trx_mysql_thread_id"
    )
}

const MSSQL_LOCKS: &str = "SELECT CAST(l.request_session_id AS bigint), \
    COALESCE(\
    CASE WHEN l.resource_type = 'OBJECT' \
    THEN OBJECT_SCHEMA_NAME(l.resource_associated_entity_id, l.resource_database_id) + '.' \
    + OBJECT_NAME(l.resource_associated_entity_id, l.resource_database_id) END, \
    CASE WHEN l.resource_type IN ('KEY', 'PAGE', 'RID', 'HOBT') AND l.resource_database_id = DB_ID() \
    THEN (SELECT TOP (1) OBJECT_SCHEMA_NAME(p.object_id) + '.' + OBJECT_NAME(p.object_id) \
    FROM sys.partitions p WHERE p.hobt_id = l.resource_associated_entity_id) END, \
    COALESCE(DB_NAME(l.resource_database_id) + ': ', '') + l.resource_type \
    + COALESCE(' ' + NULLIF(RTRIM(l.resource_description), ''), '')), \
    l.request_mode, CASE WHEN l.request_status = 'GRANT' THEN 1 ELSE 0 END, \
    (SELECT STRING_AGG(CAST(w.blocking_session_id AS varchar(12)), ',') \
    FROM sys.dm_os_waiting_tasks w \
    WHERE w.resource_address = l.lock_owner_address AND w.blocking_session_id IS NOT NULL) \
    FROM sys.dm_tran_locks l \
    WHERE l.request_session_id <> @@SPID \
    AND (l.resource_type <> 'DATABASE' OR l.request_status <> 'GRANT') \
    ORDER BY CASE WHEN l.request_status = 'GRANT' THEN 1 ELSE 0 END, l.request_session_id";

/// Tried in order until one runs; columns: session, object, mode, granted, blocked by.
fn lock_queries(server: Server) -> Vec<(String, Option<ActivityNote>)> {
    let summary = Some(ActivityNote::LocksSummaryOnly);
    match server {
        Server::Postgres => vec![(PG_LOCKS.to_owned(), None)],
        Server::Mysql => vec![
            (MYSQL_DATA_LOCKS.to_owned(), None),
            (mysql_transactions("NULL"), summary),
        ],
        Server::Mariadb => vec![
            (mysql_transactions(MYSQL_TRX_WAITS), summary.clone()),
            (mysql_transactions("NULL"), summary),
        ],
        Server::Mssql => vec![(
            MSSQL_LOCKS.to_owned(),
            Some(ActivityNote::LockNamesCurrentDatabase),
        )],
    }
}

const MYSQL_SYSTEM_USERS: [&str; 2] = ["system user", "event_scheduler"];

fn session_state(
    server: Server,
    status: &str,
    user: &str,
    in_transaction: bool,
    lock_wait: bool,
) -> SessionState {
    use SessionState::*;
    let idle = if in_transaction {
        IdleInTransaction
    } else {
        Idle
    };
    let state = match server {
        Server::Postgres => match status {
            "active" | "fastpath function call" => Active,
            "idle" => Idle,
            "idle in transaction" | "idle in transaction (aborted)" => IdleInTransaction,
            _ => Other,
        },
        Server::Mysql | Server::Mariadb => match status {
            _ if MYSQL_SYSTEM_USERS.contains(&user) => Background,
            "Daemon" | "Binlog Dump" | "Binlog Dump GTID" => Background,
            "Sleep" => idle,
            "Killed" | "Connect" | "" => Other,
            _ => Active,
        },
        Server::Mssql => match status {
            "running" | "runnable" | "suspended" | "pending" | "spinloop" | "rollback" => Active,
            "sleeping" | "dormant" => idle,
            "background" => Background,
            _ => Other,
        },
    };
    if state == Active && lock_wait {
        Waiting
    } else {
        state
    }
}

fn text(value: Value) -> Option<String> {
    let text = (value != Value::Null).then(|| value.text())?;
    (!text.is_empty()).then_some(text)
}

fn id(value: &Value) -> Option<i64> {
    match value {
        Value::Int(n) => Some(*n),
        Value::Text(t) => t.trim().parse().ok(),
        _ => None,
    }
}

fn ids(value: &Value) -> Vec<i64> {
    match value {
        Value::Text(t) => t.split(',').filter_map(|p| p.trim().parse().ok()).collect(),
        other => id(other).into_iter().collect(),
    }
}

fn session_row(server: Server, row: Vec<Value>) -> Option<ServerSession> {
    let [session, started, user, database, client, application, status, detail, in_transaction, lock_wait, running, transaction, query, wait, blocked_by, current] =
        <[Value; 16]>::try_from(row).ok()?;
    let (user, status) = (text(user), text(status));
    let state = session_state(
        server,
        status.as_deref().unwrap_or_default(),
        user.as_deref().unwrap_or_default(),
        in_transaction.truthy(),
        lock_wait.truthy(),
    );
    let working = matches!(state, SessionState::Active | SessionState::Waiting);
    let state_detail = match (status, text(detail)) {
        (Some(status), Some(detail)) => Some(format!("{status}: {detail}")),
        (status, detail) => status.or(detail),
    };
    Some(ServerSession {
        id: id(&session)?,
        started: text(started),
        user,
        database: text(database),
        client: text(client),
        application: text(application),
        state,
        state_detail,
        running_ms: count_value(Some(running)).filter(|_| working),
        transaction_ms: count_value(Some(transaction)),
        query: text(query),
        wait: text(wait),
        blocked_by: ids(&blocked_by),
        current: current.truthy(),
    })
}

fn lock_row(row: Vec<Value>) -> Option<ServerLock> {
    let [session, object, mode, granted, blocked_by] = <[Value; 5]>::try_from(row).ok()?;
    Some(ServerLock {
        session: id(&session)?,
        object: object.text(),
        mode: mode.text(),
        granted: granted.truthy(),
        blocked_by: ids(&blocked_by),
    })
}

fn name_applications(sessions: &mut [ServerSession], rows: Vec<Vec<Value>>) {
    for row in rows {
        let Ok([session, name]) = <[Value; 2]>::try_from(row) else {
            continue;
        };
        let found = sessions.iter_mut().find(|s| Some(s.id) == id(&session));
        if let Some(s) = found.filter(|s| s.application.is_none()) {
            s.application = text(name);
        }
    }
}

fn merge(sessions: &mut [ServerSession], locks: &[ServerLock]) {
    use SessionState::{Idle, IdleInTransaction};
    for session in sessions {
        // Sessions and locks are two reads: an idle row predates the wait the locks show.
        let idle = matches!(session.state, Idle | IdleInTransaction);
        if session.blocked_by.is_empty() && !idle {
            let waits = locks
                .iter()
                .filter(|l| l.session == session.id && !l.granted);
            let mut blockers: Vec<i64> = waits.flat_map(|l| l.blocked_by.clone()).collect();
            blockers.sort_unstable();
            blockers.dedup();
            session.blocked_by = blockers;
        }
        if session.state == SessionState::Active && !session.blocked_by.is_empty() {
            session.state = SessionState::Waiting;
        }
    }
}

// A refused catalog read becomes a note; a broken connection still fails the refresh.
fn settled<T>(result: Result<T, DbError>) -> Result<Result<T, DbError>, DbError> {
    use DbErrorKind::*;
    match result {
        Err(e) if matches!(e.kind, Network | Closed | Timeout | Cancelled) => Err(e),
        other => Ok(other),
    }
}

async fn locks<D: Driver>(
    driver: &mut D,
    server: Server,
) -> Result<(Vec<ServerLock>, Option<ActivityNote>), DbError> {
    let mut message = String::new();
    for (sql, note) in lock_queries(server) {
        match settled(bound_rows(driver, &sql, &[]).await)? {
            Ok((rows, _)) => return Ok((rows.into_iter().filter_map(lock_row).collect(), note)),
            Err(e) => message = e.message,
        }
    }
    Ok((Vec::new(), Some(ActivityNote::LocksUnavailable { message })))
}

pub(crate) async fn activity<D: Driver>(
    driver: &mut D,
    engine: Engine,
) -> Result<ServerActivity, DbError> {
    let server = server(engine)?;
    let (probe, limited) = privilege(server);
    let full = settled(driver.scalar(probe).await)?.is_ok_and(|v| v.truthy());
    let (rows, _) = bound_rows(driver, &sessions_sql(server, full), &[]).await?;
    let mut sessions: Vec<ServerSession> = rows
        .into_iter()
        .filter_map(|row| session_row(server, row))
        .collect();
    sessions.dedup_by_key(|s| s.id);
    if let Some(sql) = applications_sql(server) {
        if let Ok((rows, _)) = settled(bound_rows(driver, sql, &[]).await)? {
            name_applications(&mut sessions, rows);
        }
    }
    let (locks, lock_note) = locks(driver, server).await?;
    merge(&mut sessions, &locks);
    let notes = (!full).then_some(limited).into_iter().chain(lock_note);
    Ok(ServerActivity {
        sessions,
        locks,
        notes: notes.collect(),
    })
}

pub(crate) fn refuse_end(
    engine: Engine,
    own: Option<i64>,
    target: &EndTarget,
) -> Result<(), DbError> {
    check_supported(engine)?;
    if own == Some(target.id) {
        let message = "A connection cannot end its own session";
        return Err(DbError::new(DbErrorKind::Other, message));
    }
    Ok(())
}

#[derive(Debug)]
struct EndPlan {
    /// Returns a truthy first value only while the target is still the listed session.
    check: String,
    params: Vec<Option<String>>,
    kill: Option<String>,
}

fn end_plan(server: Server, target: &EndTarget, mode: EndMode) -> Option<EndPlan> {
    let id = target.id;
    let started = || vec![Some(id.to_string()), target.started.clone()];
    Some(match (server, mode) {
        (Server::Mssql, EndMode::Cancel) => return None,
        (Server::Postgres, mode) => {
            let call = match mode {
                EndMode::Cancel => "pg_cancel_backend",
                EndMode::Terminate => "pg_terminate_backend",
            };
            // A hidden row has no start, so its user is what still guards against a reused pid.
            EndPlan {
                check: format!(
                    "SELECT pg_catalog.{call}(a.pid) FROM pg_catalog.pg_stat_activity a \
                     WHERE a.pid = $1::int4 AND ($2::text IS NULL OR {PG_STARTED} = $2) \
                     AND ($3::text IS NULL OR a.usename = $3)"
                ),
                params: [started(), vec![target.user.clone()]].concat(),
                kill: None,
            }
        }
        (Server::Mysql | Server::Mariadb, mode) => {
            let what = match mode {
                EndMode::Cancel => "QUERY",
                EndMode::Terminate => "CONNECTION",
            };
            EndPlan {
                check: "SELECT 1 FROM information_schema.PROCESSLIST WHERE ID = ? \
                    AND USER = COALESCE(?, USER) AND HOST = COALESCE(?, HOST)"
                    .to_owned(),
                params: vec![
                    Some(id.to_string()),
                    target.user.clone(),
                    target.host.clone(),
                ],
                kill: Some(format!("KILL {what} {id}")),
            }
        }
        (Server::Mssql, EndMode::Terminate) => EndPlan {
            check: format!(
                "SELECT 1 FROM sys.dm_exec_sessions s WHERE s.session_id = @P1 \
                 AND (@P2 IS NULL OR {MSSQL_STARTED} = @P2)"
            ),
            params: started(),
            kill: Some(format!("KILL {id}")),
        },
    })
}

pub(crate) async fn end<D: Driver>(
    driver: &mut D,
    engine: Engine,
    target: &EndTarget,
    mode: EndMode,
) -> Result<EndOutcome, DbError> {
    let Some(plan) = end_plan(server(engine)?, target, mode) else {
        return Ok(EndOutcome::NotSupported);
    };
    let (rows, _) = bound_rows(driver, &plan.check, &plan.params).await?;
    let found = rows.first().and_then(|row| row.first());
    if !found.is_some_and(Value::truthy) {
        return Ok(EndOutcome::AlreadyEnded);
    }
    let Some(kill) = plan.kill else {
        return Ok(EndOutcome::Done);
    };
    match driver.batch(&kill).await {
        Ok(()) => Ok(EndOutcome::Done),
        Err(e) if e.kind == DbErrorKind::NotFound => Ok(EndOutcome::AlreadyEnded),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::tests::Script;

    fn target() -> EndTarget {
        EndTarget {
            id: 42,
            started: Some("2026-12-05T10:00:00.000001Z".into()),
            user: Some("app".into()),
            host: Some("10.0.0.2:5123".into()),
        }
    }

    fn values(cells: [Option<&str>; 16]) -> Vec<Value> {
        let cell = |c: Option<&str>| c.map_or(Value::Null, |t| Value::Text(t.into()));
        cells.into_iter().map(cell).collect()
    }

    #[test]
    fn sqlite_has_no_server() {
        let err = check_supported(Engine::Sqlite).unwrap_err();
        assert_eq!(err.kind, DbErrorKind::Unsupported);
        for engine in [
            Engine::Postgres,
            Engine::Mysql,
            Engine::Mariadb,
            Engine::Mssql,
        ] {
            check_supported(engine).unwrap();
        }
    }

    #[test]
    fn postgres_lists_client_backends_and_hides_nothing_it_may_show() {
        let sql = sessions_sql(Server::Postgres, true);
        assert_eq!(sql, sessions_sql(Server::Postgres, false));
        assert!(sql.contains(&format!("WHERE {PG_CLIENT_ROWS}")));
        assert!(PG_CLIENT_ROWS.contains("a.backend_type IS NULL AND a.usesysid IS NOT NULL"));
        assert!(sql.contains("NULLIF(a.query, '<insufficient privilege>')"));
        assert!(sql.contains("pg_catalog.pg_blocking_pids(a.pid)"));
        assert!(sql.contains("a.xact_start") && sql.contains("a.query_start"));
        assert!(sql.contains(PG_STARTED));
    }

    #[test]
    fn mysql_joins_transactions_only_with_process() {
        let full = sessions_sql(Server::Mysql, true);
        assert!(full.contains("LEFT JOIN information_schema.INNODB_TRX t"));
        assert!(full.contains("t.trx_started"));
        assert!(full.contains("p.TIME * 1000") && !full.contains("TIME_MS"));
        let limited = sessions_sql(Server::Mysql, false);
        assert!(!limited.contains("INNODB_TRX") && !limited.contains("trx_"));
        assert!(limited.contains(MYSQL_LOCK_STATE));
        let maria = sessions_sql(Server::Mariadb, true);
        assert!(maria.contains("CAST(p.TIME_MS AS SIGNED)"));
        for sql in [full, limited, maria] {
            assert!(sql.contains("information_schema.PROCESSLIST p"));
            assert!(sql.contains("p.ID = CONNECTION_ID()"));
        }
    }

    #[test]
    fn mssql_reads_query_text_and_transactions_only_with_view_server_state() {
        let full = sessions_sql(Server::Mssql, true);
        assert!(full.contains("sys.dm_exec_sql_text(r.sql_handle)"));
        assert!(full.contains("sys.dm_tran_session_transactions"));
        let limited = sessions_sql(Server::Mssql, false);
        assert!(!limited.contains("dm_exec_sql_text") && !limited.contains("dm_tran_"));
        for sql in [full, limited] {
            assert!(sql.contains("WHERE s.is_user_process = 1"));
            assert!(sql.contains(MSSQL_STARTED));
            assert!(sql.contains("s.session_id = @@SPID"));
        }
    }

    #[test]
    fn limited_views_are_named() {
        let note = |server| privilege(server).1;
        assert_eq!(note(Server::Postgres), ActivityNote::QueryTextHidden);
        let process = ActivityNote::OnlyOwnSessions {
            privilege: "PROCESS".into(),
        };
        assert_eq!(note(Server::Mysql), process);
        assert_eq!(note(Server::Mariadb), process);
        let state = ActivityNote::OnlyOwnSessions {
            privilege: "VIEW SERVER STATE".into(),
        };
        assert_eq!(note(Server::Mssql), state);
        let json = serde_json::to_value(&state).unwrap();
        assert_eq!(json["kind"], "onlyOwnSessions");
        assert_eq!(json["privilege"], "VIEW SERVER STATE");
    }

    #[test]
    fn lock_queries_fall_back_to_a_transaction_summary() {
        let pg = lock_queries(Server::Postgres);
        assert_eq!(pg.len(), 1);
        assert!(pg[0].0.contains("l.pid <> pg_catalog.pg_backend_pid()"));
        assert!(pg[0]
            .0
            .contains("d.datname = pg_catalog.current_database()"));
        assert_eq!(pg[0].1, None);

        let mysql = lock_queries(Server::Mysql);
        assert!(mysql[0].0.contains("performance_schema.data_lock_waits"));
        assert_eq!(mysql[0].1, None);
        assert!(mysql[1].0.contains("information_schema.INNODB_TRX t"));
        assert_eq!(mysql[1].1, Some(ActivityNote::LocksSummaryOnly));

        let maria = lock_queries(Server::Mariadb);
        assert!(maria[0].0.contains("INNODB_LOCK_WAITS"));
        assert!(!maria[1].0.contains("INNODB_LOCK_WAITS"));
        assert!(maria
            .iter()
            .all(|q| q.1 == Some(ActivityNote::LocksSummaryOnly)));

        let mssql = lock_queries(Server::Mssql);
        assert!(mssql[0].0.contains("sys.dm_tran_locks l"));
        assert!(mssql[0].0.contains("l.request_session_id <> @@SPID"));
        assert_eq!(mssql[0].1, Some(ActivityNote::LockNamesCurrentDatabase));
    }

    #[test]
    fn postgres_states_map() {
        use SessionState::*;
        let state = |status, lock| session_state(Server::Postgres, status, "app", false, lock);
        assert_eq!(state("active", false), Active);
        assert_eq!(state("active", true), Waiting);
        assert_eq!(state("idle", false), Idle);
        assert_eq!(state("idle in transaction", false), IdleInTransaction);
        assert_eq!(
            state("idle in transaction (aborted)", false),
            IdleInTransaction
        );
        assert_eq!(state("disabled", false), Other);
        assert_eq!(state("", false), Other);
    }

    #[test]
    fn mysql_commands_map_and_system_threads_are_background() {
        use SessionState::*;
        for server in [Server::Mysql, Server::Mariadb] {
            let state = |command, user, tx| session_state(server, command, user, tx, false);
            assert_eq!(state("Sleep", "app", false), Idle);
            assert_eq!(state("Sleep", "app", true), IdleInTransaction);
            assert_eq!(state("Query", "app", false), Active);
            assert_eq!(state("Execute", "app", true), Active);
            assert_eq!(state("Daemon", "event_scheduler", false), Background);
            assert_eq!(state("Daemon", "app", false), Background);
            assert_eq!(state("Query", "system user", false), Background);
            assert_eq!(state("Sleep", "system user", false), Background);
            assert_eq!(state("Binlog Dump GTID", "repl", false), Background);
            assert_eq!(state("Killed", "app", false), Other);
            assert_eq!(state("Connect", "unauthenticated user", false), Other);
            assert_eq!(session_state(server, "Query", "app", true, true), Waiting);
            assert_eq!(
                session_state(server, "Daemon", "system user", false, true),
                Background
            );
        }
    }

    #[test]
    fn mssql_statuses_map() {
        use SessionState::*;
        let state = |status, tx, lock| session_state(Server::Mssql, status, "sa", tx, lock);
        assert_eq!(state("running", false, false), Active);
        assert_eq!(state("suspended", false, false), Active);
        assert_eq!(state("suspended", true, true), Waiting);
        assert_eq!(state("runnable", false, false), Active);
        assert_eq!(state("sleeping", false, false), Idle);
        assert_eq!(state("sleeping", true, false), IdleInTransaction);
        assert_eq!(state("dormant", false, false), Idle);
        assert_eq!(state("background", false, false), Background);
        assert_eq!(state("preconnect", false, false), Other);
    }

    #[test]
    fn ids_are_typed_integers() {
        assert_eq!(id(&Value::Int(7)), Some(7));
        assert_eq!(id(&Value::Text(" 12 ".into())), Some(12));
        assert_eq!(id(&Value::Text("12; DROP".into())), None);
        assert_eq!(id(&Value::Null), None);
        assert_eq!(ids(&Value::Text("12, 34".into())), [12, 34]);
        assert_eq!(ids(&Value::Int(5)), [5]);
        assert!(ids(&Value::Text(String::new())).is_empty());
        assert!(ids(&Value::Null).is_empty());
    }

    #[test]
    fn rows_become_sessions() {
        let row = values([
            Some("101"),
            Some("2026-12-05T09:00:00.000000Z"),
            Some("app"),
            Some("shop"),
            Some("10.0.0.2:5123"),
            Some("Voltius"),
            Some("active"),
            None,
            Some("true"),
            Some("false"),
            Some("2500"),
            Some("4000"),
            Some("SELECT pg_sleep(60)"),
            Some("Timeout: PgSleep"),
            Some(""),
            Some("false"),
        ]);
        let session = session_row(Server::Postgres, row).unwrap();
        assert_eq!(session.id, 101);
        assert_eq!(session.state, SessionState::Active);
        assert_eq!(session.state_detail.as_deref(), Some("active"));
        assert_eq!(session.running_ms, Some(2500));
        assert_eq!(session.transaction_ms, Some(4000));
        assert_eq!(session.application.as_deref(), Some("Voltius"));
        assert!(session.blocked_by.is_empty() && !session.current);

        let mut sleeping = values([None; 16]);
        sleeping[0] = Value::Int(8);
        sleeping[2] = Value::Text("app".into());
        sleeping[6] = Value::Text("Sleep".into());
        sleeping[10] = Value::Int(90_000);
        let idle = session_row(Server::Mysql, sleeping.clone()).unwrap();
        assert_eq!(idle.state, SessionState::Idle);
        assert_eq!(idle.running_ms, None);

        sleeping[6] = Value::Text("Query".into());
        sleeping[7] = Value::Text("executing".into());
        let busy = session_row(Server::Mysql, sleeping.clone()).unwrap();
        assert_eq!(busy.running_ms, Some(90_000));
        assert_eq!(busy.state_detail.as_deref(), Some("Query: executing"));

        sleeping[0] = Value::Text("not an id".into());
        assert!(session_row(Server::Mysql, sleeping).is_none());
        assert!(session_row(Server::Mysql, vec![Value::Int(1)]).is_none());
    }

    #[test]
    fn another_roles_hidden_postgres_row_is_listed_as_other() {
        let mut hidden = values([None; 16]);
        hidden[0] = Value::Int(77);
        hidden[2] = Value::Text("postgres".into());
        hidden[3] = Value::Text("voltius".into());
        hidden[5] = Value::Text("Voltius".into());
        hidden[12] = Value::Text(String::new());
        let session = session_row(Server::Postgres, hidden).unwrap();
        assert_eq!(session.state, SessionState::Other);
        assert_eq!((session.started, session.query), (None, None));
        assert_eq!((session.running_ms, session.transaction_ms), (None, None));
        assert_eq!(session.user.as_deref(), Some("postgres"));
    }

    #[test]
    fn only_a_broken_connection_fails_a_catalog_read() {
        for kind in [DbErrorKind::Other, DbErrorKind::Auth, DbErrorKind::Syntax] {
            let refused = settled::<()>(Err(DbError::new(kind, "no")));
            assert!(refused.unwrap().is_err(), "{kind:?}");
        }
        for kind in [
            DbErrorKind::Network,
            DbErrorKind::Closed,
            DbErrorKind::Timeout,
        ] {
            assert!(
                settled::<()>(Err(DbError::new(kind, "lost"))).is_err(),
                "{kind:?}"
            );
        }
    }

    #[tokio::test]
    async fn the_backend_id_is_best_effort() {
        let mut driver = Script {
            answers: vec![("SELECT @@SPID", "53")],
            ..Script::default()
        };
        let found = backend_id(&mut driver, Engine::Mssql).await.unwrap();
        assert_eq!(found, Some(53));
        let mut odd = Script {
            answers: vec![("SELECT CONNECTION_ID()", "not a number")],
            ..Script::default()
        };
        assert_eq!(backend_id(&mut odd, Engine::Mysql).await.unwrap(), None);
        let mut lost = Script {
            failing: vec!["SELECT pg_catalog.pg_backend_pid()"],
            ..Script::default()
        };
        assert!(backend_id(&mut lost, Engine::Postgres).await.is_err());
        let mut sqlite = Script::default();
        assert_eq!(backend_id(&mut sqlite, Engine::Sqlite).await.unwrap(), None);
        assert!(sqlite.log.is_empty());
    }

    #[test]
    fn locks_fill_blockers_and_mark_waiters() {
        let mut row = values([None; 16]);
        row[0] = Value::Int(5);
        row[6] = Value::Text("Query".into());
        let waiter = session_row(Server::Mysql, row).unwrap();
        let mut idle = values([None; 16]);
        idle[0] = Value::Int(6);
        idle[6] = Value::Text("Sleep".into());
        let idle = session_row(Server::Mysql, idle).unwrap();
        let mut sessions = vec![waiter, idle];
        let lock = |session, granted, blocked: &[i64]| ServerLock {
            session,
            object: "shop.t (PRIMARY)".into(),
            mode: "RECORD X".into(),
            granted,
            blocked_by: blocked.to_vec(),
        };
        let locks = [
            lock(5, false, &[9, 3]),
            lock(5, false, &[9]),
            lock(6, false, &[9]),
            lock(9, true, &[]),
        ];
        merge(&mut sessions, &locks);
        assert_eq!(sessions[0].blocked_by, [3, 9]);
        assert_eq!(sessions[0].state, SessionState::Waiting);
        assert!(sessions[1].blocked_by.is_empty());
        assert_eq!(sessions[1].state, SessionState::Idle);

        let parsed = lock_row(vec![
            Value::Int(5),
            Value::Text("shop.t".into()),
            Value::Text("RowExclusiveLock".into()),
            Value::Bool(false),
            Value::Text("9".into()),
        ])
        .unwrap();
        assert_eq!((parsed.session, parsed.granted), (5, false));
        assert_eq!(
            (parsed.object.as_str(), parsed.blocked_by),
            ("shop.t", vec![9])
        );
        assert!(lock_row(vec![Value::Null; 5]).is_none());
    }

    #[test]
    fn connect_attributes_name_mysql_applications() {
        let mut row = values([None; 16]);
        row[0] = Value::Int(5);
        let mut sessions = vec![session_row(Server::Mysql, row).unwrap()];
        let attrs = vec![
            vec![Value::Int(5), Value::Text(APPLICATION_NAME.into())],
            vec![Value::Int(6), Value::Text("other".into())],
        ];
        name_applications(&mut sessions, attrs);
        assert_eq!(sessions[0].application.as_deref(), Some(APPLICATION_NAME));
        assert_eq!(applications_sql(Server::Postgres), None);
        assert!(applications_sql(Server::Mariadb).is_some());
    }

    #[test]
    fn postgres_ends_in_one_guarded_call() {
        let cancel = end_plan(Server::Postgres, &target(), EndMode::Cancel).unwrap();
        assert!(cancel.check.contains("pg_catalog.pg_cancel_backend(a.pid)"));
        assert!(cancel.check.contains(PG_STARTED));
        assert!(cancel
            .check
            .contains("($3::text IS NULL OR a.usename = $3)"));
        let t = target();
        assert_eq!(cancel.params, [Some("42".to_owned()), t.started, t.user]);
        assert_eq!(cancel.kill, None);
        let terminate = end_plan(Server::Postgres, &target(), EndMode::Terminate).unwrap();
        assert!(terminate
            .check
            .contains("pg_catalog.pg_terminate_backend(a.pid)"));
    }

    #[test]
    fn a_hidden_postgres_row_is_still_guarded_by_its_user() {
        let hidden = EndTarget {
            started: None,
            ..target()
        };
        let plan = end_plan(Server::Postgres, &hidden, EndMode::Terminate).unwrap();
        assert_eq!(
            plan.params,
            [Some("42".to_owned()), None, Some("app".to_owned())]
        );
        assert!(plan.check.contains("a.usename = $3"));
    }

    #[test]
    fn mysql_kills_after_checking_user_and_host() {
        for server in [Server::Mysql, Server::Mariadb] {
            let cancel = end_plan(server, &target(), EndMode::Cancel).unwrap();
            assert_eq!(cancel.kill.as_deref(), Some("KILL QUERY 42"));
            let t = target();
            assert_eq!(cancel.params, [Some("42".to_owned()), t.user, t.host]);
            assert!(cancel.check.contains("USER = COALESCE(?, USER)"));
            let terminate = end_plan(server, &target(), EndMode::Terminate).unwrap();
            assert_eq!(terminate.kill.as_deref(), Some("KILL CONNECTION 42"));
        }
    }

    #[test]
    fn mssql_only_ends_whole_sessions() {
        assert!(end_plan(Server::Mssql, &target(), EndMode::Cancel).is_none());
        let terminate = end_plan(Server::Mssql, &target(), EndMode::Terminate).unwrap();
        assert_eq!(terminate.kill.as_deref(), Some("KILL 42"));
        assert!(terminate.check.contains(MSSQL_STARTED));
        assert_eq!(terminate.params, [Some("42".to_owned()), target().started]);
    }

    fn leaked(plan: EndPlan) -> &'static str {
        Box::leak(plan.check.into_boxed_str())
    }

    #[tokio::test]
    async fn ending_checks_the_session_is_still_there_first() {
        let plan = end_plan(Server::Mysql, &target(), EndMode::Cancel).unwrap();
        let mut driver = Script {
            answers: vec![(leaked(plan), "1")],
            ..Script::default()
        };
        let ended = end(&mut driver, Engine::Mysql, &target(), EndMode::Cancel).await;
        assert_eq!(ended.unwrap(), EndOutcome::Done);
        assert_eq!(driver.log, ["KILL QUERY 42"]);

        let mut gone = Script::default();
        let ended = end(&mut gone, Engine::Mysql, &target(), EndMode::Cancel).await;
        assert_eq!(ended.unwrap(), EndOutcome::AlreadyEnded);
        assert!(
            gone.log.iter().all(|sql| !sql.starts_with("KILL")),
            "{:?}",
            gone.log
        );
    }

    #[tokio::test]
    async fn postgres_reports_what_the_guarded_call_returned() {
        let plan = end_plan(Server::Postgres, &target(), EndMode::Terminate).unwrap();
        let check = leaked(plan);
        for (answer, outcome) in [
            ("true", EndOutcome::Done),
            ("false", EndOutcome::AlreadyEnded),
        ] {
            let mut driver = Script {
                answers: vec![(check, answer)],
                ..Script::default()
            };
            let ended = end(&mut driver, Engine::Postgres, &target(), EndMode::Terminate).await;
            assert_eq!(ended.unwrap(), outcome);
            assert!(driver.log.is_empty(), "{:?}", driver.log);
        }
    }

    #[tokio::test]
    async fn mssql_cancel_runs_nothing() {
        let mut driver = Script::default();
        let ended = end(&mut driver, Engine::Mssql, &target(), EndMode::Cancel).await;
        assert_eq!(ended.unwrap(), EndOutcome::NotSupported);
        assert!(driver.log.is_empty());
    }

    #[test]
    fn a_connection_cannot_end_itself() {
        let refused = refuse_end(Engine::Postgres, Some(42), &target()).unwrap_err();
        assert_eq!(refused.kind, DbErrorKind::Other);
        refuse_end(Engine::Postgres, Some(7), &target()).unwrap();
        refuse_end(Engine::Postgres, None, &target()).unwrap();
        let sqlite = refuse_end(Engine::Sqlite, None, &target()).unwrap_err();
        assert_eq!(sqlite.kind, DbErrorKind::Unsupported);
    }

    #[test]
    fn outcomes_and_states_serialize_camel_case() {
        let json = serde_json::to_value(EndOutcome::AlreadyEnded).unwrap();
        assert_eq!(json, "alreadyEnded");
        let json = serde_json::to_value(SessionState::IdleInTransaction).unwrap();
        assert_eq!(json, "idleInTransaction");
        let target: EndTarget = serde_json::from_str(r#"{"id": 42}"#).unwrap();
        assert_eq!((target.id, target.started), (42, None));
    }
}
