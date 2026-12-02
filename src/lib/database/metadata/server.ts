// Server monitor: sessions, locks and the statements that cancel or end a
// session. SQLite has no server, so it reports nothing.
import type {
  DatabaseEngine,
  LockInfo,
  MetadataContext,
  ProcessInfo,
  Statement,
} from "../types.ts";
import { bool, num, processId, select, text, type Row } from "./shared.ts";

// Canonical process row: id, user, database, client, state, seconds, query, waiting, current.
const PROCESS_SQL: Record<Exclude<DatabaseEngine, "sqlite" | "mariadb">, string> = {
  postgresql: `SELECT a.pid, a.usename, a.datname,
  COALESCE(host(a.client_addr) || ':' || a.client_port, CASE WHEN a.client_port = -1 THEN 'local socket' ELSE '' END) || CASE WHEN a.application_name <> '' THEN ' (' || a.application_name || ')' ELSE '' END,
  a.state,
  CASE WHEN a.state = 'active' THEN EXTRACT(EPOCH FROM clock_timestamp() - a.query_start)::bigint END,
  a.query,
  CONCAT_WS(': ', a.wait_event_type, a.wait_event) || CASE WHEN cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0 THEN ' (blocked by ' || array_to_string(pg_catalog.pg_blocking_pids(a.pid), ', ') || ')' ELSE '' END,
  CASE WHEN a.pid = pg_catalog.pg_backend_pid() THEN 1 ELSE 0 END
FROM pg_catalog.pg_stat_activity a
WHERE a.backend_type = 'client backend'
ORDER BY a.pid`,
  sqlserver: `SELECT s.session_id, s.login_name, DB_NAME(COALESCE(r.database_id, s.database_id)),
  COALESCE(s.host_name, '') + COALESCE(' (' + s.program_name + ')', ''),
  COALESCE(r.status, s.status),
  DATEDIFF(SECOND, r.start_time, SYSDATETIME()),
  t.text,
  COALESCE(r.wait_type, '') + COALESCE(' (blocked by ' + CAST(NULLIF(r.blocking_session_id, 0) AS varchar(10)) + ')', ''),
  CASE WHEN s.session_id = @@SPID THEN 1 ELSE 0 END
FROM sys.dm_exec_sessions s
LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id
OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t
WHERE s.is_user_process = 1
ORDER BY s.session_id`,
  mysql: `SELECT id, user, db, host, CASE WHEN state IS NULL OR state = '' THEN command ELSE CONCAT(command, ': ', state) END,
  CASE WHEN command = 'Sleep' THEN NULL ELSE time END,
  info,
  CASE WHEN state LIKE '%Waiting%' OR state LIKE '%lock%' THEN state ELSE '' END,
  CASE WHEN id = CONNECTION_ID() THEN 1 ELSE 0 END
FROM information_schema.processlist
ORDER BY id`,
};

function toProcess(row: Row): ProcessInfo {
  return {
    id: text(row[0]),
    user: text(row[1]),
    database: text(row[2]),
    client: text(row[3]),
    state: text(row[4]),
    durationSeconds: num(row[5]) ?? null,
    query: text(row[6]),
    waiting: text(row[7]),
    isCurrentSession: bool(row[8]),
  };
}

export async function listProcesses(ctx: MetadataContext): Promise<ProcessInfo[]> {
  if (ctx.engine === "sqlite") return [];
  const sql = PROCESS_SQL[ctx.engine === "mariadb" ? "mysql" : ctx.engine];
  return (await select(ctx, sql)).map(toProcess);
}

// Canonical lock row: process, object, mode, granted.
const LOCK_SQL = {
  postgresql: `SELECT l.pid,
  CASE WHEN c.relname IS NOT NULL THEN n.nspname || '.' || c.relname
       WHEN l.locktype = 'transactionid' THEN 'transaction ' || l.transactionid::text
       WHEN l.locktype = 'virtualxid' THEN 'virtual transaction ' || l.virtualxid
       WHEN l.locktype = 'advisory' THEN 'advisory ' || l.classid::text || ':' || l.objid::text
       ELSE l.locktype END,
  l.mode, CASE WHEN l.granted THEN 1 ELSE 0 END
FROM pg_catalog.pg_locks l
LEFT JOIN pg_catalog.pg_class c ON c.oid = l.relation
LEFT JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE l.pid IS NOT NULL
  AND NOT (l.locktype = 'virtualxid' AND l.granted)
  AND NOT (l.pid = pg_catalog.pg_backend_pid() AND n.nspname = 'pg_catalog')
ORDER BY l.granted, l.pid`,
  sqlserver: `SELECT l.request_session_id,
  COALESCE(
    CASE WHEN l.resource_type = 'OBJECT' THEN OBJECT_SCHEMA_NAME(l.resource_associated_entity_id, l.resource_database_id) + '.' + OBJECT_NAME(l.resource_associated_entity_id, l.resource_database_id) END,
    (SELECT TOP (1) OBJECT_SCHEMA_NAME(p.object_id) + '.' + OBJECT_NAME(p.object_id) FROM sys.partitions p WHERE p.hobt_id = l.resource_associated_entity_id AND l.resource_database_id = DB_ID()),
    l.resource_type + ' ' + RTRIM(l.resource_description)),
  l.request_mode, CASE WHEN l.request_status = 'GRANT' THEN 1 ELSE 0 END
FROM sys.dm_tran_locks l
WHERE l.resource_type <> 'DATABASE' OR l.request_status <> 'GRANT'
ORDER BY l.request_status, l.request_session_id`,
  mysql: `SELECT t.processlist_id, CONCAT(l.object_schema, '.', l.object_name), CONCAT(l.lock_type, ' ', l.lock_mode), CASE WHEN l.lock_status = 'GRANTED' THEN 1 ELSE 0 END
FROM performance_schema.data_locks l
JOIN performance_schema.threads t ON t.thread_id = l.thread_id
ORDER BY l.lock_status, t.processlist_id`,
  // Without performance_schema, summarize InnoDB transactions (also MariaDB).
  innodb: `SELECT trx_mysql_thread_id, CONCAT(trx_tables_locked, ' table(s), ', trx_rows_locked, ' row(s)'), trx_state, CASE WHEN trx_state = 'LOCK WAIT' THEN 0 ELSE 1 END
FROM information_schema.innodb_trx
ORDER BY trx_state, trx_mysql_thread_id`,
};

function toLock(row: Row): LockInfo {
  return {
    processId: text(row[0]),
    objectName: text(row[1]),
    mode: text(row[2]),
    granted: bool(row[3]),
  };
}

export async function listLocks(ctx: MetadataContext): Promise<LockInfo[]> {
  switch (ctx.engine) {
    case "sqlite":
      return [];
    case "postgresql":
    case "sqlserver":
      return (await select(ctx, LOCK_SQL[ctx.engine])).map(toLock);
    case "mysql":
      try {
        return (await select(ctx, LOCK_SQL.mysql)).map(toLock);
      } catch {
        // performance_schema disabled or not readable; a failed SELECT leaves
        // a MySQL transaction intact, so fall back to the InnoDB view.
        return (await select(ctx, LOCK_SQL.innodb)).map(toLock);
      }
    default:
      return (await select(ctx, LOCK_SQL.innodb)).map(toLock);
  }
}

/** The id is validated as a positive integer before it reaches SQL. */
export function killProcessStatement(
  engine: DatabaseEngine,
  id: string,
  mode: "cancel" | "terminate",
): Statement {
  const pid = processId(id);
  switch (engine) {
    case "postgresql":
      return {
        sql:
          "SELECT " +
          (mode === "cancel" ? "pg_catalog.pg_cancel_backend" : "pg_catalog.pg_terminate_backend") +
          "(CAST(? AS integer))",
        parameters: [BigInt(pid)],
      };
    case "mysql":
    case "mariadb":
      // KILL takes no parameters; the id is digits only.
      return { sql: (mode === "cancel" ? "KILL QUERY " : "KILL ") + pid, parameters: [] };
    case "sqlserver":
      // SQL Server cannot cancel another session's statement: KILL ends the session.
      return { sql: "KILL " + pid, parameters: [] };
    default:
      throw new Error("SQLite has no server sessions");
  }
}
