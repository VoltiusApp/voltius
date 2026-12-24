use futures_util::FutureExt;
use std::panic::AssertUnwindSafe;
use std::time::{Duration, Instant};
use tokio::net::TcpStream;
use voltius_db::{
    compare, connect, copy_into, copy_source, copy_target, data_diff, data_diff_merge,
    data_diff_source, data_diff_target, design_apply, design_plan, dump, export_table,
    import_table, incoming_keys, normalise_type, plan_copy, quote_ident, snapshot, sql_literal,
    ActivityNote, Change, ChangeKind, Collected, Condition, ConnectOptions, ConstraintKind,
    ConstraintTarget, CopyMode, CopyNote, CopyPlan, CopyRequest, CopySummary, CsvFormat,
    DataDiffRequest, DataDiffSummary, DbError, DbErrorKind, DesignColumn, DesignConstraint,
    DesignIndex, DesignOutcome, DesignPlan, DiffEntry, DiffKind, DumpObject, DumpRequest,
    EditTarget, EndMode, EndOutcome, EndTarget, Engine, ExecOptions, ExportFormat, FilterOp, Grant,
    GrantObject, GrantObjectKind, GrantState, ImportColumn, ImportRequest, IncomingKey, Note,
    ObjectKind, ObjectRef, Origin, Principal, PrincipalChange, PrincipalId, PrincipalKind,
    RestoreOptions, RestoreProgress, RestoreScript, RestoreSummary, RoutineKind, RowChange,
    RowDiffKind, RowFilter, RowValues, RowsRequest, SchemaDiff, SchemaNode, SchemaSnapshot,
    SchemaTree, ServerActivity, ServerSession, Session, SessionState, SortKey, TableDesign,
    TableDetails, TableKind, TableRef, TlsMode, TlsOptions, Transport, TxState, UsersNote, Value,
    ValueKind,
};

struct Case {
    engine: Engine,
    env: &'static str,
    values: &'static str,
    kinds: &'static [&'static str],
    ten_rows: &'static str,
    sleep: &'static str,
    begin: &'static str,
    bypasses: &'static [&'static str],
    setup: &'static [&'static str],
    lasting: &'static [Lasting],
    teardown: &'static [&'static str],
    single: &'static str,
    generated: &'static str,
}

// A statement whose effect would outlive a rolled-back read-only run, and a read that shows it.
struct Lasting {
    effect: &'static str,
    probe: &'static str,
}

const NEXT_VALUE: Lasting = Lasting {
    effect: "SELECT NEXT VALUE FOR voltius_live_s",
    probe: "SELECT PREVIOUS VALUE FOR voltius_live_s",
};
const NAMED_LOCK: Lasting = Lasting {
    effect: "SELECT GET_LOCK('voltius_live_lock', 0)",
    probe: "SELECT IS_USED_LOCK('voltius_live_lock') IS NOT NULL",
};
const QUOTED_LOCK: Lasting = Lasting {
    effect: "SELECT `GET_LOCK`('voltius_live_lock', 0)",
    probe: "SELECT IS_USED_LOCK('voltius_live_lock') IS NOT NULL",
};
const USER_VARIABLE: Lasting = Lasting {
    effect: "SELECT @voltius_live_v := 1",
    probe: "SELECT @voltius_live_v",
};
const SEQUENCE: &[&str] = &[
    "DROP SEQUENCE IF EXISTS voltius_live_s",
    "CREATE SEQUENCE voltius_live_s",
];
const DROP_SEQUENCE: &[&str] = &["DROP SEQUENCE voltius_live_s"];

const TEN_ROWS: &str =
    "WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < 10) SELECT n FROM s";
const MYSQL_VALUES: &str = "SELECT NULL, 42, 1.5e0, 'txt', X'0102', 12.34, NOW(), \
    JSON_OBJECT('a', 1), 9007199254740993";
const MYSQL_KINDS: &[&str] = &[
    "null", "int", "float", "text", "bytes", "text", "text", "text", "text",
];

const POSTGRES: Case = Case {
    engine: Engine::Postgres,
    env: "VOLTIUS_DB_TEST_PG",
    values: "SELECT NULL::int, true, 42::int8, 1.5::float8, 'txt'::text, '\\x0102'::bytea, \
        12.34::numeric, now(), gen_random_uuid(), '{\"a\":1}'::jsonb, ARRAY[1, 2], \
        9007199254740993::int8",
    kinds: &[
        "null", "bool", "int", "float", "text", "bytes", "text", "text", "text", "text", "text",
        "text",
    ],
    ten_rows: TEN_ROWS,
    sleep: "SELECT pg_sleep(60)",
    begin: "BEGIN",
    single: "REAL",
    generated: "INT GENERATED ALWAYS AS (id * 2) STORED",
    bypasses: &[
        "SELECT set_config('default_transaction_read_only', 'off', false)",
        "SELECT set_config('standard_conforming_strings', 'off', false)",
        "WITH x AS (SELECT '\\''), d AS (DELETE FROM voltius_live_t RETURNING 1) \
            SELECT 1 FROM d -- '",
    ],
    setup: SEQUENCE,
    lasting: &[
        Lasting {
            effect: "SELECT nextval('voltius_live_s')",
            probe: "SELECT last_value, is_called FROM voltius_live_s",
        },
        Lasting {
            effect: "SELECT setval('voltius_live_s', 50)",
            probe: "SELECT last_value, is_called FROM voltius_live_s",
        },
        Lasting {
            effect: "SELECT pg_advisory_lock(4242)",
            probe: "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND objid = 4242",
        },
        Lasting {
            effect: "SELECT dblink_exec('dbname=postgres', 'DELETE FROM voltius_live_t')",
            probe: "SELECT count(*) FROM voltius_live_t",
        },
    ],
    teardown: DROP_SEQUENCE,
};

// No server is version 9.99.99, so the quote is a comment to it and a string to a lexer that runs the body.
const SKIPPED_COMMENT: &str = "SELECT 1 /*!99999 ' */ ; COMMIT; \
    SET SESSION TRANSACTION READ WRITE; DELETE FROM voltius_live_t; -- '";

const MYSQL: Case = Case {
    engine: Engine::Mysql,
    env: "VOLTIUS_DB_TEST_MYSQL",
    values: MYSQL_VALUES,
    kinds: MYSQL_KINDS,
    ten_rows: TEN_ROWS,
    sleep: "SELECT SLEEP(60)",
    begin: "START TRANSACTION",
    single: "FLOAT",
    generated: "INT AS (id * 2)",
    bypasses: &[
        "SELECT 1 /*! ; SET SESSION TRANSACTION READ WRITE; DELETE FROM voltius_live_t */",
        SKIPPED_COMMENT,
    ],
    setup: &[],
    lasting: &[NAMED_LOCK, QUOTED_LOCK, USER_VARIABLE],
    teardown: &[],
};

const MARIADB: Case = Case {
    engine: Engine::Mariadb,
    env: "VOLTIUS_DB_TEST_MARIADB",
    bypasses: &[
        "SELECT 1 /*M! ; SET SESSION TRANSACTION READ WRITE; DELETE FROM voltius_live_t */",
        SKIPPED_COMMENT,
    ],
    setup: SEQUENCE,
    lasting: &[NEXT_VALUE, NAMED_LOCK, QUOTED_LOCK, USER_VARIABLE],
    teardown: DROP_SEQUENCE,
    ..MYSQL
};

const MSSQL: Case = Case {
    engine: Engine::Mssql,
    env: "VOLTIUS_DB_TEST_MSSQL",
    values: "SELECT CAST(NULL AS INT), CAST(1 AS BIT), CAST(42 AS BIGINT), CAST(1.5 AS FLOAT), \
        N'txt', 0x0102, CAST(12.34 AS DECIMAL(10, 2)), SYSDATETIME(), NEWID(), \
        CAST(9007199254740993 AS BIGINT)",
    kinds: &[
        "null", "bool", "int", "float", "text", "bytes", "text", "text", "text", "text",
    ],
    ten_rows: "WITH s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < 10) SELECT n FROM s",
    sleep: "WAITFOR DELAY '00:01:00'",
    begin: "BEGIN TRANSACTION",
    single: "REAL",
    generated: "AS (id * 2)",
    bypasses: &[
        "SELECT 1 DROP TABLE voltius_live_t",
        "SELECT 1 TRUNCATE TABLE voltius_live_t",
        "SELECT 1 EXEC('DEL'+'ETE FROM voltius_live_t')",
    ],
    setup: SEQUENCE,
    lasting: &[Lasting {
        effect: "SELECT NEXT VALUE FOR voltius_live_s",
        probe:
            "SELECT CAST(current_value AS BIGINT) FROM sys.sequences WHERE name = 'voltius_live_s'",
    }],
    teardown: DROP_SEQUENCE,
};

const SQLITE: Case = Case {
    engine: Engine::Sqlite,
    env: "",
    values: "SELECT NULL, 42, 1.5, 'txt', X'0102', 9007199254740993",
    kinds: &["null", "int", "float", "text", "bytes", "text"],
    ten_rows: TEN_ROWS,
    sleep: "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 10000000000) \
        SELECT count(*) FROM c",
    begin: "BEGIN",
    single: "REAL",
    generated: "INT GENERATED ALWAYS AS (id * 2)",
    bypasses: &[],
    setup: &[],
    lasting: &[
        Lasting {
            effect: "PRAGMA foreign_keys(1)",
            probe: "SELECT * FROM pragma_foreign_keys",
        },
        Lasting {
            effect: "PRAGMA journal_mode(OFF)",
            probe: "SELECT * FROM pragma_journal_mode",
        },
        Lasting {
            effect: "PRAGMA synchronous(0)",
            probe: "SELECT * FROM pragma_synchronous",
        },
        Lasting {
            effect: "PRAGMA user_version = 7",
            probe: "PRAGMA user_version",
        },
    ],
    teardown: &[],
};

const EXEC: ExecOptions = ExecOptions::rows(1000, 100);
const LIMITED_PASSWORD: &str = "Voltius-limited-1";

fn base_options(engine: Engine) -> ConnectOptions {
    ConnectOptions {
        engine,
        host: String::new(),
        port: 0,
        database: None,
        username: String::new(),
        password: None,
        tls: TlsOptions::default(),
        read_only: false,
        sqlite_path: None,
        connect_timeout: Duration::from_secs(20),
    }
}

fn from_url(engine: Engine, raw: &str) -> ConnectOptions {
    let url = url::Url::parse(raw).expect("test database URL");
    let tls = url.query_pairs().find(|(k, _)| k == "tls");
    let mode = tls.map(|(_, v)| v.into_owned());
    let mut opts = base_options(engine);
    opts.host = url.host_str().unwrap_or("127.0.0.1").to_owned();
    opts.port = url.port().unwrap_or(0);
    let database = url.path().trim_start_matches('/');
    opts.database = (!database.is_empty()).then(|| database.to_owned());
    opts.username = url.username().to_owned();
    opts.password = url.password().map(str::to_owned);
    opts.tls.mode = match mode.as_deref() {
        Some("disable") => TlsMode::Disable,
        Some("no_verify") => TlsMode::NoVerify,
        _ => TlsMode::Verify,
    };
    opts
}

async fn open(opts: &ConnectOptions, stream: bool) -> Box<dyn Session> {
    let transport = if stream {
        let addr = (opts.host.as_str(), opts.port);
        let tcp = TcpStream::connect(addr).await.unwrap();
        Transport::Stream(Box::new(tcp))
    } else {
        Transport::Tcp
    };
    connect(opts.clone(), transport).await.expect("connect")
}

async fn collect(session: &mut dyn Session, sql: &str, exec: ExecOptions) -> Collected {
    let mut sink = Collected::default();
    session.execute(sql, &exec, &mut sink).await.expect(sql);
    sink
}

fn kind(value: &Value) -> String {
    let json = serde_json::to_value(value).unwrap();
    json["t"].as_str().unwrap().to_owned()
}

async fn check_values(case: &Case, session: &mut dyn Session) {
    let got = collect(session, case.values, EXEC).await;
    let row = &got.results[0].1[0];
    let kinds: Vec<String> = row.iter().map(kind).collect();
    assert_eq!(kinds, case.kinds, "{row:?}");
}

async fn check_truncation(case: &Case, session: &mut dyn Session) {
    let exec = ExecOptions::rows(3, 2);
    let mut sink = Collected::default();
    let run = session.execute(case.ten_rows, &exec, &mut sink);
    let summary = run.await.unwrap();
    assert!(summary.truncated);
    assert_eq!(sink.results[0].1.len(), 3);
}

async fn check_schema(case: &Case, session: &mut dyn Session) {
    collect(session, "DROP TABLE IF EXISTS voltius_live_child", EXEC).await;
    collect(session, "DROP TABLE IF EXISTS voltius_live_t", EXEC).await;
    let create = format!(
        "CREATE TABLE voltius_live_t (id INT PRIMARY KEY, name VARCHAR(20), score {}, twice {})",
        case.single, case.generated
    );
    collect(session, &create, EXEC).await;
    let tree = session.schema().await.unwrap();
    let mut tables = tree.schemas.iter().flat_map(|s| &s.tables);
    let table = tables.find(|t| t.name == "voltius_live_t").expect("table");
    assert_eq!(table.kind, TableKind::Table);
    let column = |name: &str| table.columns.iter().find(|c| c.name == name).unwrap();
    assert!(column("id").primary_key && !column("id").generated);
    assert!(column("twice").generated, "{table:?}");
    assert!(column("id").comparable && !column("score").comparable);
    if matches!(case.engine, Engine::Mysql | Engine::Mariadb) {
        check_schema_stays_in_database(session).await;
    }
}

async fn check_schema_stays_in_database(session: &mut dyn Session) {
    let other = "voltius_live_other";
    collect(
        session,
        &format!("CREATE DATABASE IF NOT EXISTS {other}"),
        EXEC,
    )
    .await;
    let table = format!("CREATE TABLE IF NOT EXISTS {other}.elsewhere (id INT)");
    collect(session, &table, EXEC).await;
    let tree = session.schema().await.unwrap();
    assert!(tree.schemas.iter().all(|s| s.name != other));
}

async fn attempt(session: &mut dyn Session, sql: &str) {
    let mut sink = Collected::default();
    let _ = session.execute(sql, &EXEC, &mut sink).await;
}

fn case_options(case: &Case) -> ConnectOptions {
    from_url(case.engine, &std::env::var(case.env).unwrap())
}

async fn open_with(case: &Case, user: Option<&str>, database: Option<&str>) -> Box<dyn Session> {
    let mut opts = case_options(case);
    if let Some(user) = user {
        opts.username = user.to_owned();
        opts.password = Some(LIMITED_PASSWORD.to_owned());
    }
    if let Some(database) = database {
        opts.database = Some(database.to_owned());
    }
    open(&opts, false).await
}

async fn check_databases(case: &Case, session: &mut dyn Session) {
    let engine = case.engine;
    let others = ["voltius live other", "Mixed Case", "données"];
    let hidden = quote_ident(engine, "voltius_hidden");
    let limited = quote_ident(engine, "voltius_limited");
    for other in others {
        let quoted = quote_ident(engine, other);
        attempt(session, &format!("CREATE DATABASE {quoted}")).await;
    }
    let sealed = engine != Engine::Mssql;
    if sealed {
        attempt(session, &format!("CREATE DATABASE {hidden}")).await;
    }
    match engine {
        Engine::Postgres => {
            let role = format!("CREATE ROLE {limited} LOGIN PASSWORD '{LIMITED_PASSWORD}'");
            attempt(session, &role).await;
            let revoke = format!("REVOKE CONNECT ON DATABASE {hidden} FROM PUBLIC");
            attempt(session, &revoke).await;
        }
        Engine::Mysql | Engine::Mariadb => {
            let user = "'voltius_limited'@'%'";
            let create =
                format!("CREATE USER IF NOT EXISTS {user} IDENTIFIED BY '{LIMITED_PASSWORD}'");
            collect(session, &create, EXEC).await;
            collect(session, &format!("GRANT ALL ON voltius.* TO {user}"), EXEC).await;
        }
        _ => {}
    }

    let list = session.databases().await.unwrap();
    let current = if engine == Engine::Mssql {
        "master"
    } else {
        "voltius"
    };
    assert_eq!(list.current.as_deref(), Some(current));
    for other in others {
        assert!(list.names.contains(&other.to_owned()), "{list:?}");
    }
    let system = [
        "information_schema",
        "mysql",
        "performance_schema",
        "sys",
        "template0",
        "template1",
        "tempdb",
        "model",
        "msdb",
    ];
    assert!(
        !list.names.iter().any(|n| system.contains(&n.as_str())),
        "{list:?}"
    );
    assert!(!sealed || list.names.contains(&"voltius_hidden".to_owned()));

    if sealed {
        let mut limited = open_with(case, Some("voltius_limited"), None).await;
        let seen = limited.databases().await.unwrap();
        assert!(
            !seen.names.contains(&"voltius_hidden".to_owned()),
            "{seen:?}"
        );
        limited.close().await;
    }
    for other in others {
        let mut elsewhere = open_with(case, None, Some(other)).await;
        let list = elsewhere.databases().await.unwrap();
        assert_eq!(list.current.as_deref(), Some(other));
        elsewhere.close().await;
    }
}

async fn check_cancel(case: &Case, session: &mut dyn Session, stream: bool) {
    let canceller = session.canceller();
    let started = Instant::now();
    let mut sink = Collected::default();
    let cancel_soon = async {
        tokio::time::sleep(Duration::from_secs(1)).await;
        canceller.cancel().await;
    };
    let query = session.execute(case.sleep, &EXEC, &mut sink);
    let guarded = tokio::time::timeout(Duration::from_secs(30), query);
    let (result, ()) = tokio::join!(guarded, cancel_soon);
    let result = result.expect("cancel did not stop the query");
    let closes = stream || case.engine == Engine::Mssql;
    assert_eq!(canceller.closes(), closes);
    let expected = if closes {
        DbErrorKind::Closed
    } else {
        DbErrorKind::Cancelled
    };
    assert_eq!(result.unwrap_err().kind, expected);
    assert!(started.elapsed() < Duration::from_secs(20));
    let after = session
        .execute("SELECT 1", &EXEC, &mut Collected::default())
        .await;
    assert_eq!(after.is_ok(), !closes);
}

async fn check_refusals(case: &Case, target: &mut dyn Session, exec: ExecOptions) {
    let insert = "INSERT INTO voltius_live_t (id, name) VALUES (2, 'y')";
    let mut sink = Collected::default();
    let refused = target.execute(insert, &exec, &mut sink).await.unwrap_err();
    assert_eq!(refused.kind, DbErrorKind::ReadOnly);
    for sql in case.bypasses {
        let outcome = target.execute(sql, &exec, &mut sink).await;
        assert!(outcome.is_err(), "read-only run went through: {sql}");
    }
    let left = collect(target, "SELECT id FROM voltius_live_t", exec).await;
    assert_eq!(left.results[0].1.len(), 1, "a bypass changed the table");
}

async fn check_explain(case: &Case, session: &mut dyn Session, guarded: &mut dyn Session) {
    let explain = ExecOptions {
        explain: true,
        ..EXEC
    };
    let forced = ExecOptions {
        read_only: true,
        ..explain
    };
    let by_id = "SELECT id FROM voltius_live_t WHERE id = 1";
    for read in [
        collect(guarded, by_id, explain).await,
        collect(session, by_id, forced).await,
    ] {
        assert!(read.results.iter().any(|(_, rows)| !rows.is_empty()));
    }
    let delete = "DELETE FROM voltius_live_t";
    let before = rows(session, "SELECT id FROM voltius_live_t").await;
    collect(session, delete, explain).await;
    let mut sink = Collected::default();
    let mysql = matches!(case.engine, Engine::Mysql | Engine::Mariadb);
    let expected = if mysql {
        Err(DbErrorKind::ReadOnly)
    } else {
        Ok(())
    };
    let planned = [
        guarded.execute(delete, &explain, &mut sink).await.map(drop),
        session.execute(delete, &forced, &mut sink).await.map(drop),
    ];
    for kind in planned.map(|p| p.map_err(|e| e.kind)) {
        assert_eq!(kind, expected, "{:?}", case.engine);
    }
    let after = rows(session, "SELECT id FROM voltius_live_t").await;
    assert_eq!(before, after, "EXPLAIN ran the DELETE");
    let two = session.execute("SELECT 1; SELECT 2", &explain, &mut sink);
    assert_eq!(two.await.unwrap_err().kind, DbErrorKind::NotExplainable);
    assert_eq!(first_cell(session, "SELECT 7").await, Value::Int(7));
}

async fn check_lasting(case: &Case, target: &mut dyn Session, exec: ExecOptions) {
    for Lasting { effect, probe } in case.lasting {
        let before = collect(target, probe, exec).await.into_first_rows();
        let mut sink = Collected::default();
        let refused = target.execute(effect, &exec, &mut sink).await.unwrap_err();
        let reason = (refused.kind, refused.message.as_str());
        assert_eq!(
            reason,
            (DbErrorKind::ReadOnly, "read-only session"),
            "{effect}"
        );
        let after = collect(target, probe, exec).await.into_first_rows();
        assert_eq!(before, after, "{effect} outlived the read-only run");
    }
}

async fn rows(session: &mut dyn Session, sql: &str) -> Vec<Vec<Value>> {
    collect(session, sql, EXEC).await.into_first_rows()
}

async fn check_open_transaction(case: &Case, session: &mut dyn Session, forced: ExecOptions) {
    collect(session, case.begin, EXEC).await;
    let pending = "INSERT INTO voltius_live_t (id, name) VALUES (9, 'open')";
    collect(session, pending, EXEC).await;
    let mut sink = Collected::default();
    let run = session.execute("SELECT id FROM voltius_live_t", &forced, &mut sink);
    let refused = run.await.unwrap_err();
    assert!(refused.message.contains("open transaction"), "{refused:?}");
    let ninth = "SELECT id FROM voltius_live_t WHERE id = 9";
    assert_eq!(
        rows(session, ninth).await.len(),
        1,
        "the open transaction ended"
    );
    collect(session, "ROLLBACK", EXEC).await;
    assert!(
        rows(session, ninth).await.is_empty(),
        "the pending row was committed"
    );
}

async fn check_xact_abort_restored(session: &mut dyn Session, forced: ExecOptions) {
    let xact_abort = "SELECT @@OPTIONS & 16384";
    for setting in ["ON", "OFF"] {
        collect(session, &format!("SET XACT_ABORT {setting}"), EXEC).await;
        let before = rows(session, xact_abort).await;
        collect(session, "SELECT 1", forced).await;
        assert_eq!(
            rows(session, xact_abort).await,
            before,
            "XACT_ABORT {setting}"
        );
    }
}

async fn check_export(reader: &mut dyn Session) {
    let table = TableRef {
        schema: String::new(),
        table: "voltius_live_t".into(),
        qualify: false,
    };
    for (format, header) in [
        (ExportFormat::Csv, 1),
        (ExportFormat::Ndjson, 0),
        (ExportFormat::Sql, 0),
        (ExportFormat::Html, 2),
        (ExportFormat::Xlsx, 1),
    ] {
        let mut out = Vec::new();
        let mut reported = 0;
        let done = export_table(reader, &table, format, &mut out, |n| reported = n)
            .await
            .unwrap();
        assert_eq!((done.rows, reported), (5, 5), "{format:?}");
        let lines = match format {
            ExportFormat::Xlsx => first_sheet(out).matches("<row ").count(),
            _ => String::from_utf8(out).unwrap().lines().count(),
        };
        assert_eq!(lines, 5 + header, "{format:?}");
    }
}

fn first_sheet(xlsx: Vec<u8>) -> String {
    use std::io::Read;
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(xlsx)).unwrap();
    let mut sheet = String::new();
    let mut part = archive.by_name("xl/worksheets/sheet1.xml").unwrap();
    part.read_to_string(&mut sheet).unwrap();
    sheet
}

async fn check_typed_xlsx(case: &Case, session: &mut dyn Session) {
    let (stamp, zoned) = match case.engine {
        Engine::Postgres => (
            "TIMESTAMP",
            Some(("TIMESTAMPTZ", "'2024-02-29 12:00:00+00'")),
        ),
        Engine::Mysql | Engine::Mariadb => {
            ("DATETIME", Some(("TIMESTAMP", "'2024-02-29 12:00:00'")))
        }
        Engine::Mssql => (
            "DATETIME2",
            Some(("DATETIMEOFFSET", "'2024-02-29 12:00:00 +02:00'")),
        ),
        Engine::Sqlite => ("DATETIME", None),
    };
    let day = r#" s="2"><v>45351</v></c>"#;
    let noon = r#" s="3"><v>45351.5</v></c>"#;
    let big = "123456789012345678901234567890";
    let inline = format!(r#" t="inlineStr"><is><t>{big}</t></is></c>"#);
    let mut columns = vec![
        ("DATE", "'2024-02-29'", day.to_owned()),
        (stamp, "'2024-02-29 12:00:00'", noon.to_owned()),
    ];
    if let Some((zoned, at)) = zoned {
        columns.push((zoned, at, noon.to_owned()));
    }
    columns.push(("TIME", "'18:00:00'", r#" s="4"><v>0.75</v></c>"#.to_owned()));
    columns.push(("DECIMAL(10,2)", "12.34", "><v>12.34</v></c>".to_owned()));
    if case.engine != Engine::Sqlite {
        columns.push(("DECIMAL(30,0)", big, inline));
    }
    let defs: Vec<String> = columns
        .iter()
        .enumerate()
        .map(|(i, (ty, _, _))| format!("c{i} {ty}"))
        .collect();
    let values: Vec<&str> = columns.iter().map(|(_, value, _)| *value).collect();
    collect(session, "DROP TABLE IF EXISTS voltius_live_x", EXEC).await;
    let create = format!("CREATE TABLE voltius_live_x ({})", defs.join(", "));
    collect(session, &create, EXEC).await;
    let insert = format!("INSERT INTO voltius_live_x VALUES ({})", values.join(", "));
    collect(session, &insert, EXEC).await;
    let table = TableRef {
        schema: String::new(),
        table: "voltius_live_x".into(),
        qualify: false,
    };
    let mut out = Vec::new();
    export_table(session, &table, ExportFormat::Xlsx, &mut out, |_| {})
        .await
        .unwrap();
    let sheet = first_sheet(out);
    for (i, (ty, _, cell)) in columns.iter().enumerate() {
        let letter = char::from(b'A' + i as u8);
        let expected = format!("<c r=\"{letter}2\"{cell}");
        assert!(sheet.contains(&expected), "{:?} {ty}: {sheet}", case.engine);
    }
    collect(session, "DROP TABLE voltius_live_x", EXEC).await;
}

const DUMPED: [&str; 3] = [
    "voltius_dump_child",
    "voltius_dump_node",
    "voltius_dump_parent",
];

const VIEWS: [&str; 2] = ["voltius_dump_a_top", "voltius_dump_z_base"];

async fn drop_dumped(case: &Case, session: &mut dyn Session) {
    for view in VIEWS {
        collect(session, &format!("DROP VIEW IF EXISTS {view}"), EXEC).await;
    }
    for table in DUMPED {
        collect(session, &format!("DROP TABLE IF EXISTS {table}"), EXEC).await;
    }
    if case.engine == Engine::Postgres {
        let sequence = "DROP SEQUENCE IF EXISTS voltius_dump_parent_id_seq";
        collect(session, sequence, EXEC).await;
    }
}

// A locale writing money with a decimal comma, if the server has one: there '12.34' reads as 1234.
async fn comma_money(session: &mut dyn Session) -> bool {
    let found = rows(
        session,
        "SELECT collcollate FROM pg_catalog.pg_collation WHERE collprovider = 'c' \
         AND collcollate ~ '^(de_DE|fr_FR|es_ES|it_IT|nl_NL)' ORDER BY 1 LIMIT 1",
    )
    .await;
    let Some(Value::Text(locale)) = found.into_iter().flatten().next() else {
        return false;
    };
    let set = format!(
        "SET lc_monetary = {}",
        sql_literal(Engine::Postgres, &Value::Text(locale))
    );
    collect(session, &set, EXEC).await;
    true
}

async fn dumped_rows(session: &mut dyn Session) -> Vec<Vec<Vec<Value>>> {
    let mut all = Vec::new();
    for table in DUMPED {
        all.push(rows(session, &format!("SELECT * FROM {table} ORDER BY id")).await);
    }
    all
}

async fn check_dump(case: &Case, session: &mut dyn Session, reader: &mut dyn Session) {
    let engine = case.engine;
    let [child, node, parent] = DUMPED;
    let [top, base] = VIEWS;
    let (key, parent_rows) = match engine {
        Engine::Postgres => (
            "id serial primary key, note varchar(50), seq int GENERATED ALWAYS AS IDENTITY, \
             cost money",
            "(id, note, cost) VALUES (1, 'it''s\nhere', 1234.5), (2, NULL, NULL)",
        ),
        Engine::Mssql => (
            "id int IDENTITY primary key, note varchar(50)",
            "(note) VALUES ('it''s\nhere'), (NULL)",
        ),
        _ => (
            "id int primary key, note varchar(50)",
            "(id, note) VALUES (1, 'it''s\nhere'), (2, NULL)",
        ),
    };
    drop_dumped(case, session).await;
    let setup = [
        format!("CREATE TABLE {parent} ({key})"),
        format!(
            "CREATE TABLE {child} (id int primary key, parent_id int, \
             FOREIGN KEY (parent_id) REFERENCES {parent} (id))"
        ),
        format!(
            "CREATE TABLE {node} (id int primary key, up int, \
             FOREIGN KEY (up) REFERENCES {node} (id))"
        ),
        format!("INSERT INTO {parent} {parent_rows}"),
        format!("INSERT INTO {child} (id, parent_id) VALUES (10, 1)"),
        format!("INSERT INTO {node} (id, up) VALUES (1, NULL), (2, NULL)"),
        format!("UPDATE {node} SET up = 2 WHERE id = 1"),
        format!("UPDATE {node} SET up = NULL WHERE id = 2"),
        format!("CREATE VIEW {base} AS SELECT id, note FROM {parent}"),
        format!("CREATE VIEW {top} AS SELECT id FROM {base}"),
    ];
    for sql in &setup {
        collect(session, sql, EXEC).await;
    }
    if engine == Engine::Sqlite {
        let trigger = format!(
            "CREATE TRIGGER voltius_dump_touch AFTER INSERT ON {child} \
             BEGIN UPDATE {parent} SET note = note || '!' WHERE id = NEW.parent_id; END"
        );
        collect(session, &trigger, EXEC).await;
    }
    let before = dumped_rows(session).await;
    let schema = table_schema(session, parent).await;
    let object = |table: &str, view: bool| DumpObject {
        table: TableRef {
            schema: schema.clone(),
            table: table.into(),
            qualify: true,
        },
        view,
    };
    let tables = DUMPED.map(|t| object(t, false));
    let req = DumpRequest {
        objects: tables
            .into_iter()
            .chain(VIEWS.map(|v| object(v, true)))
            .collect(),
        structure: true,
        data: true,
        drop_existing: true,
    };
    let mut out = Vec::new();
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let summary = dump(reader, &req, &mut out, &cancel, |_| {}).await.unwrap();
    let script = String::from_utf8(out).unwrap();
    assert_eq!((summary.objects, summary.rows), (5, 5), "{script}");
    let creates: Vec<&str> = script
        .lines()
        .filter(|l| l.starts_with("CREATE TABLE"))
        .collect();
    let created = |table: &str| creates.iter().position(|l| l.contains(table)).expect(table);
    assert!(created(parent) < created(child), "{engine:?}: {script}");
    let at = |needle: &str| script.find(needle).expect(needle);
    assert!(at("DROP TABLE IF EXISTS") < at("CREATE TABLE"), "{script}");
    assert!(at("CREATE TABLE") < at("INSERT INTO"), "{script}");
    let view_at = |view: &str| {
        let created = script
            .lines()
            .position(|l| l.starts_with("CREATE") && l.contains("VIEW") && l.contains(view));
        created.expect(view)
    };
    assert!(view_at(base) < view_at(top), "{engine:?}: {script}");
    assert!(!script.contains("DEFINER="), "{engine:?}: {script}");
    if engine == Engine::Mssql {
        assert!(script.contains(" ON;\nGO\n"), "{script}");
        assert!(script.contains("VALUES\n(10, 1);\nGO\n"), "{script}");
    }
    if engine == Engine::Sqlite {
        let last_insert = script.rfind("INSERT INTO").unwrap();
        assert!(at("CREATE TRIGGER") > last_insert, "{script}");
    }
    let note = sql_literal(engine, &Value::Text("it's\nhere".into()));
    assert!(script.contains(&note), "{script}");
    match engine {
        Engine::Postgres | Engine::Mssql => {
            let last_insert = script.rfind("INSERT INTO").unwrap();
            assert!(at("ADD CONSTRAINT") > last_insert, "{script}");
        }
        Engine::Mysql | Engine::Mariadb | Engine::Sqlite => {
            let source = format!("{}.", quote_ident(engine, &schema));
            assert!(!script.contains(&source), "{engine:?}: {script}");
        }
    }

    if engine == Engine::Postgres {
        let cost = "CAST(CAST('1234.50' AS numeric) AS money)";
        assert!(script.contains(cost), "{script}");
    }

    drop_dumped(case, session).await;
    let comma = engine == Engine::Postgres && comma_money(session).await;
    let restored = restore(session, &script, true).await;
    assert!(restored.errors.is_empty(), "{engine:?}: {restored:?}");
    if comma {
        collect(session, "RESET lc_monetary", EXEC).await;
    }
    assert_eq!(dumped_rows(session).await, before, "{engine:?}: {script}");
    let through_views = first_cell(session, &format!("SELECT COUNT(*) FROM {top}")).await;
    assert_eq!(through_views, Value::Int(2), "{engine:?}: {script}");
    if matches!(engine, Engine::Postgres | Engine::Mssql) {
        collect(
            session,
            &format!("INSERT INTO {parent} (note) VALUES ('next')"),
            EXEC,
        )
        .await;
        let next = format!("SELECT MAX(id) FROM {parent}");
        assert_eq!(first_cell(session, &next).await, Value::Int(3), "{script}");
    }
    drop_dumped(case, session).await;
}

const DIFF_SIDES: [&str; 2] = ["voltius_diff_src", "voltius_diff_tgt"];

// The target differs by new, dropped and changed tables and views. `qty` and the user-typed
// column are spelled differently on each side for the same type.
fn diff_objects(engine: Engine, prefix: &str, source: bool) -> Vec<String> {
    let (alias, plain) = match engine {
        Engine::Postgres => ("int4", "integer"),
        Engine::Mysql | Engine::Mariadb => ("int(11)", "int"),
        Engine::Mssql => ("integer", "int"),
        Engine::Sqlite => ("INTEGER", "integer"),
    };
    let p = prefix;
    let (mut all, typed) = match engine {
        Engine::Postgres => (
            vec![format!("CREATE TYPE {p}mood AS ENUM ('a', 'b')")],
            format!(", mood {p}mood"),
        ),
        Engine::Mssql => (
            vec![format!("CREATE TYPE {p}code FROM varchar(8)")],
            format!(", code {p}code"),
        ),
        Engine::Mysql | Engine::Mariadb => {
            let (width, collation) = if source {
                (30, "bin")
            } else {
                (10, "general_ci")
            };
            let typed = format!(
                ", label VARCHAR({width}) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin \
                 COMMENT 'shown', tagged VARCHAR(20) CHARACTER SET utf8mb4 \
                 COLLATE utf8mb4_{collation}"
            );
            (Vec::new(), typed)
        }
        Engine::Sqlite => (Vec::new(), String::new()),
    };
    let (qty, wide, name, last) = if source {
        (
            alias,
            "BIGINT",
            "VARCHAR(50) NOT NULL",
            "score INT DEFAULT 0 UNIQUE",
        )
    } else {
        (plain, "INT", "VARCHAR(20)", "extra INT")
    };
    all.extend([
        format!("CREATE TABLE {p}acct (id {wide} PRIMARY KEY)"),
        format!(
            "CREATE TABLE {p}entry (id INT PRIMARY KEY, acct_id {wide}, \
             FOREIGN KEY (acct_id) REFERENCES {p}acct (id))"
        ),
        format!(
            "CREATE TABLE {p}parent (id INT PRIMARY KEY, name {name}, qty {qty}, \
             amount {wide} DEFAULT 5{typed}, {last})"
        ),
        format!("CREATE VIEW {p}v_amount AS SELECT id, amount FROM {p}parent"),
    ]);
    let tagged = if source {
        String::new()
    } else {
        format!(", FOREIGN KEY (acct_ref) REFERENCES {p}acct (id)")
    };
    all.push(format!(
        "CREATE TABLE {p}tag (id INT PRIMARY KEY, acct_ref INT{tagged})"
    ));
    if source {
        all.extend([
            format!(
                "CREATE TABLE {p}link (id INT PRIMARY KEY, parent_score INT, \
                 FOREIGN KEY (parent_score) REFERENCES {p}parent (score))"
            ),
            format!(
                "CREATE TABLE {p}child (id INT PRIMARY KEY, parent_id INT, \
                 FOREIGN KEY (parent_id) REFERENCES {p}parent (id))"
            ),
            format!("CREATE INDEX ix_parent_name ON {p}parent (name)"),
            format!("CREATE VIEW {p}v_names AS SELECT id, name FROM {p}parent"),
        ]);
    } else {
        all.extend([
            format!("CREATE TABLE {p}legacy (id INT PRIMARY KEY)"),
            format!("CREATE VIEW {p}v_names AS SELECT id FROM {p}parent"),
        ]);
    }
    all
}

async fn drop_diff_side(engine: Engine, admin: &mut dyn Session, side: &str) {
    let dropped = match engine {
        Engine::Postgres => vec![format!("DROP SCHEMA IF EXISTS {side} CASCADE")],
        Engine::Mssql => {
            let objects = [
                "VIEW v_names",
                "VIEW v_amount",
                "TABLE child",
                "TABLE link",
                "TABLE entry",
                "TABLE tag",
                "TABLE acct",
                "TABLE legacy",
                "TABLE parent",
                "TABLE item",
                "TYPE code",
                "SCHEMA",
            ];
            let drop = |o: &&str| match o.split_once(' ') {
                Some((kind, name)) => format!("DROP {kind} IF EXISTS {side}.{name}"),
                None => format!("DROP {o} IF EXISTS {side}"),
            };
            objects.iter().map(drop).collect()
        }
        Engine::Mysql | Engine::Mariadb => vec![format!("DROP DATABASE IF EXISTS {side}")],
        Engine::Sqlite => Vec::new(),
    };
    for sql in dropped {
        collect(admin, &sql, EXEC).await;
    }
}

// Each side is a schema (PostgreSQL, SQL Server), a database (MySQL, MariaDB) or a file (SQLite).
async fn diff_side(
    case: &Case,
    opts: &ConnectOptions,
    admin: &mut dyn Session,
    dir: &std::path::Path,
    side: &'static str,
    objects: impl Fn(&str) -> Vec<String>,
) -> (Box<dyn Session>, Option<&'static str>) {
    let engine = case.engine;
    drop_diff_side(engine, admin, side).await;
    let (mut session, schema, prefix) = match engine {
        Engine::Postgres | Engine::Mssql => {
            collect(admin, &format!("CREATE SCHEMA {side}"), EXEC).await;
            (open(opts, false).await, Some(side), format!("{side}."))
        }
        Engine::Mysql | Engine::Mariadb => {
            collect(admin, &format!("CREATE DATABASE {side}"), EXEC).await;
            (open_with(case, None, Some(side)).await, None, String::new())
        }
        Engine::Sqlite => {
            let mut file = opts.clone();
            file.sqlite_path = Some(dir.join(format!("{side}.db")));
            (open(&file, false).await, None, String::new())
        }
    };
    for sql in objects(&prefix) {
        collect(session.as_mut(), &sql, EXEC).await;
    }
    (session, schema)
}

async fn snapshot_of(session: &mut dyn Session, schema: Option<&str>) -> SchemaSnapshot {
    let cancel = std::sync::atomic::AtomicBool::new(false);
    snapshot(session, schema, &cancel, |_| {}).await.unwrap()
}

fn is_mysql(engine: Engine) -> bool {
    matches!(engine, Engine::Mysql | Engine::Mariadb)
}

// Both sides are schemas of one database there, so one connection reads them in turn.
fn one_database(engine: Engine) -> bool {
    matches!(engine, Engine::Postgres | Engine::Mssql)
}

fn entry_kinds(diff: &SchemaDiff) -> Vec<(DiffKind, &str)> {
    let entries = diff.entries.iter();
    entries.map(|e| (e.kind, e.object.table.as_str())).collect()
}

fn type_changed(changes: &[Change], name: &str) -> bool {
    let typed = |c: &Change| matches!(c, Change::ColumnType { column, .. } if column == name);
    changes.iter().any(typed)
}

async fn check_diff(
    case: &Case,
    opts: &ConnectOptions,
    admin: &mut dyn Session,
    dir: &std::path::Path,
) {
    let engine = case.engine;
    let [from, to] = DIFF_SIDES;
    let objects = |source: bool| move |prefix: &str| diff_objects(engine, prefix, source);
    let (mut source, source_schema) = diff_side(case, opts, admin, dir, from, objects(true)).await;
    let (mut target, target_schema) = diff_side(case, opts, admin, dir, to, objects(false)).await;
    let one = one_database(engine);
    let reader = if one {
        target.as_mut()
    } else {
        source.as_mut()
    };
    let wanted = snapshot_of(reader, source_schema).await;
    let diff = compare(&wanted, &snapshot_of(target.as_mut(), target_schema).await);
    assert!(diff.sql_available, "{engine:?}: {diff:#?}");
    let mut expected = vec![
        (DiffKind::Create, "child"),
        (DiffKind::Create, "link"),
        (DiffKind::Alter, "acct"),
        (DiffKind::Alter, "entry"),
        (DiffKind::Alter, "parent"),
        (DiffKind::Alter, "tag"),
        (DiffKind::Drop, "legacy"),
        (DiffKind::Alter, "v_amount"),
        (DiffKind::Alter, "v_names"),
    ];
    if engine == Engine::Sqlite {
        expected.retain(|(_, name)| *name != "v_amount");
    }
    assert_eq!(entry_kinds(&diff), expected, "{engine:?}: {diff:#?}");
    let parent = &diff.entries[4].changes;
    for same in ["qty", "mood", "code"] {
        assert!(!type_changed(parent, same), "{engine:?}: {parent:?}");
    }
    assert!(type_changed(parent, "amount"), "{engine:?}: {parent:?}");
    let added = |c: &Change| matches!(c, Change::ColumnAdded { column, .. } if column == "score");
    assert!(parent.iter().any(added), "{engine:?}: {parent:?}");

    let all: Vec<usize> = (0..diff.entries.len()).collect();
    let script = diff.script(&all);
    let restored = restore(target.as_mut(), &script, true).await;
    assert!(
        restored.errors.is_empty(),
        "{engine:?}: {restored:?}\n{script}"
    );
    let left = compare(&wanted, &snapshot_of(target.as_mut(), target_schema).await);
    if engine == Engine::Sqlite {
        let rebuilds = |e: &DiffEntry| e.statements.is_empty() && !e.notes.is_empty();
        assert!(left.entries.iter().all(rebuilds), "{left:#?}\n{script}");
    } else {
        assert!(left.entries.is_empty(), "{engine:?}: {left:#?}\n{script}");
    }
    if is_mysql(engine) {
        let label = "SELECT COLUMN_COMMENT, COLLATION_NAME FROM information_schema.COLUMNS \
            WHERE TABLE_SCHEMA = 'voltius_diff_tgt' AND TABLE_NAME = 'parent' \
            AND COLUMN_NAME = 'label'";
        let kept = [
            Value::Text("shown".into()),
            Value::Text("utf8mb4_bin".into()),
        ];
        assert_eq!(rows(target.as_mut(), label).await, [kept], "{script}");
    }
    source.close().await;
    target.close().await;
    for side in DIFF_SIDES {
        drop_diff_side(engine, admin, side).await;
    }
    if engine == Engine::Postgres {
        check_diff_from_search_path(admin).await;
    }
}

const ON_PATH: [&str; 3] = [
    "voltius_diffp_v",
    "voltius_diffp_child",
    "voltius_diffp_parent",
];

async fn drop_on_path(session: &mut dyn Session) {
    let [view, child, parent] = ON_PATH;
    for sql in [
        format!("DROP VIEW IF EXISTS {view}"),
        format!("DROP TABLE IF EXISTS {child}"),
        format!("DROP TABLE IF EXISTS {parent}"),
        "DROP SCHEMA IF EXISTS voltius_diff_pub CASCADE".to_owned(),
    ] {
        collect(session, &sql, EXEC).await;
    }
}

// `public` is on the search path, where PostgreSQL writes names unqualified.
async fn check_diff_from_search_path(session: &mut dyn Session) {
    let [view, child, parent] = ON_PATH;
    drop_on_path(session).await;
    for sql in [
        format!("CREATE TABLE {parent} (id INT PRIMARY KEY)"),
        format!(
            "CREATE TABLE {child} (id INT PRIMARY KEY, parent_id INT REFERENCES {parent} (id))"
        ),
        format!(
            "CREATE VIEW {view} AS SELECT c.id FROM {child} c JOIN {parent} p ON p.id = c.parent_id"
        ),
        "CREATE SCHEMA voltius_diff_pub".to_owned(),
    ] {
        collect(session, &sql, EXEC).await;
    }
    let path = first_cell(session, "SHOW search_path").await;
    let wanted = snapshot_of(session, Some("public")).await;
    assert_eq!(first_cell(session, "SHOW search_path").await, path);
    let ours = |diff: &SchemaDiff| -> Vec<usize> {
        let entries = diff.entries.iter().enumerate();
        let picked = entries.filter(|(_, e)| ON_PATH.contains(&e.object.table.as_str()));
        picked.map(|(i, _)| i).collect()
    };
    let diff = compare(
        &wanted,
        &snapshot_of(session, Some("voltius_diff_pub")).await,
    );
    let picked = ours(&diff);
    let kinds: Vec<(DiffKind, &str)> = picked
        .iter()
        .map(|&i| (diff.entries[i].kind, diff.entries[i].object.table.as_str()))
        .collect();
    assert_eq!(
        kinds,
        [
            (DiffKind::Create, parent),
            (DiffKind::Create, child),
            (DiffKind::Create, view)
        ],
        "{diff:#?}"
    );
    let script = diff.script(&picked);
    let restored = restore(session, &script, true).await;
    assert!(restored.errors.is_empty(), "{restored:?}\n{script}");
    let referenced = "SELECT n.nspname FROM pg_constraint c \
        JOIN pg_class r ON r.oid = c.confrelid JOIN pg_namespace n ON n.oid = r.relnamespace \
        WHERE c.conrelid = 'voltius_diff_pub.voltius_diffp_child'::regclass AND c.contype = 'f'";
    let schema = first_cell(session, referenced).await;
    assert_eq!(schema, Value::Text("voltius_diff_pub".into()), "{script}");
    let reads = "SELECT pg_get_viewdef('voltius_diff_pub.voltius_diffp_v'::regclass)";
    let Value::Text(text) = first_cell(session, reads).await else {
        panic!("no view definition");
    };
    assert!(
        text.contains("voltius_diff_pub.voltius_diffp_child"),
        "{text}\n{script}"
    );
    let left = compare(
        &wanted,
        &snapshot_of(session, Some("voltius_diff_pub")).await,
    );
    assert!(ours(&left).is_empty(), "{left:#?}\n{script}");
    drop_on_path(session).await;
}

const DATA_SIDES: [&str; 2] = ["voltius_ddiff_src", "voltius_ddiff_tgt"];
const STAMP: &str = "2026-01-02 03:04:05.123456";

struct Item {
    id: i64,
    code: &'static str,
    note: Option<String>,
    price: String,
    stamp: Option<&'static str>,
    raw: Option<u8>,
}

fn item(id: i64, code: &'static str, note: Option<&str>, price: &str) -> Item {
    Item {
        id,
        code,
        note: note.map(Into::into),
        price: price.into(),
        stamp: None,
        raw: None,
    }
}

fn pick<T>(source: bool, wanted: T, found: T) -> T {
    if source {
        wanted
    } else {
        found
    }
}

// Mixed-case and accented keys sort apart from the engines' own collations; the bulk rows put
// one-sided keys on both sides of the 2,000-row page boundary.
fn items(source: bool) -> Vec<Item> {
    let mut all = vec![
        Item {
            stamp: Some(STAMP),
            raw: Some(1),
            ..item(1, "a", Some("x"), "1.500")
        },
        item(2, "a", pick(source, None, Some("")), "1.000"),
        item(3, "a", Some(pick(source, "y", "y ")), "1.000"),
        item(4, "a", None, pick(source, "2.500", "2.050")),
        Item {
            stamp: Some(pick(source, STAMP, "2026-01-02 03:04:05.123457")),
            ..item(5, "a", None, "1.000")
        },
        Item {
            raw: Some(pick(source, 1, 2)),
            ..item(7, "a", None, "1.000")
        },
        pick(
            source,
            Item {
                stamp: Some(STAMP),
                raw: Some(3),
                ..item(1, "B", Some("new"), "9.000")
            },
            item(6, "é", None, "1.000"),
        ),
    ];
    let missing = pick(source, 2092, 2093);
    for id in (100..=2600).filter(|&id| id != missing) {
        let changed = !source && id == 1500;
        let note = format!("n{id}{}", if changed { "!" } else { "" });
        all.push(item(id, "k", Some(&note), &format!("{id}.500")));
    }
    all
}

fn data_objects(engine: Engine, prefix: &str, source: bool) -> Vec<String> {
    let [code, note, price, stamp, raw] = match engine {
        Engine::Postgres => ["VARCHAR(20)", "VARCHAR(50)", "MONEY", "TIMESTAMP", "BYTEA"],
        Engine::Mysql | Engine::Mariadb => [
            "VARCHAR(20)",
            "VARCHAR(50)",
            "DECIMAL(10,3)",
            "DATETIME(6)",
            "VARBINARY(16)",
        ],
        Engine::Mssql => [
            "NVARCHAR(20)",
            "NVARCHAR(50)",
            "DECIMAL(10,3)",
            "DATETIME2",
            "VARBINARY(16)",
        ],
        Engine::Sqlite => ["TEXT", "TEXT", "NUMERIC", "TEXT", "BLOB"],
    };
    let table = format!("{prefix}item");
    let text = |value: Option<&str>| {
        value.map_or("NULL".to_owned(), |v| {
            sql_literal(engine, &Value::Text(v.into()))
        })
    };
    let row = |i: &Item| {
        let raw = i.raw.map_or("NULL".to_owned(), |b| {
            sql_literal(engine, &Value::bytes(&[b]))
        });
        format!(
            "({}, {}, {}, {}, {}, {raw})",
            i.id,
            text(Some(i.code)),
            text(i.note.as_deref()),
            i.price,
            text(i.stamp)
        )
    };
    let rows: Vec<String> = items(source).iter().map(row).collect();
    let mut all = vec![format!(
        "CREATE TABLE {table} (id INT NOT NULL, code {code} NOT NULL, note {note}, \
         price {price}, stamp {stamp}, raw {raw}, PRIMARY KEY (id, code))"
    )];
    all.extend(rows.chunks(500).map(|chunk| {
        format!(
            "INSERT INTO {table} (id, code, note, price, stamp, raw) VALUES {}",
            chunk.join(", ")
        )
    }));
    all
}

fn data_table(engine: Engine, side: &str) -> TableRef {
    let sqlite = engine == Engine::Sqlite;
    TableRef {
        schema: (if sqlite { "main" } else { side }).to_owned(),
        table: "item".into(),
        qualify: !sqlite,
    }
}

async fn data_diffed(
    one: bool,
    source: &mut dyn Session,
    target: &mut dyn Session,
    req: &DataDiffRequest,
) -> (DataDiffSummary, String) {
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let mut out = Vec::<u8>::new();
    let engine = target.engine();
    let summary = if one {
        let found = data_diff_target(target, req, &cancel).await;
        let found = found.unwrap_or_else(|e| panic!("{engine:?}: {e:?}"));
        let spooled = data_diff_source(target, req, found, &cancel).await;
        let spooled = spooled.unwrap_or_else(|e| panic!("{engine:?}: {e:?}"));
        data_diff_merge(target, spooled, Some(&mut out), &cancel, |_| {}).await
    } else {
        data_diff(source, target, req, Some(&mut out), &cancel, |_| {}).await
    };
    let summary = summary.unwrap_or_else(|e| panic!("{engine:?}: {e:?}"));
    (summary, String::from_utf8(out).unwrap())
}

async fn check_data_diff(
    case: &Case,
    opts: &ConnectOptions,
    admin: &mut dyn Session,
    dir: &std::path::Path,
) {
    let engine = case.engine;
    let [from, to] = DATA_SIDES;
    let objects = |source: bool| move |prefix: &str| data_objects(engine, prefix, source);
    let (mut source, _) = diff_side(case, opts, admin, dir, from, objects(true)).await;
    let (mut target, _) = diff_side(case, opts, admin, dir, to, objects(false)).await;
    let req = DataDiffRequest {
        source: data_table(engine, from),
        target: data_table(engine, to),
        columns: None,
        skip_deletes: false,
    };
    let one = one_database(engine);
    let (summary, script) = data_diffed(one, source.as_mut(), target.as_mut(), &req).await;
    let counts = |s: &DataDiffSummary| (s.compared, s.inserts, s.updates, s.deletes);
    assert_eq!(
        counts(&summary),
        (2509, 2, 5, 2),
        "{engine:?}: {summary:#?}"
    );
    assert_eq!(summary.key, ["id", "code"], "{engine:?}");
    assert_eq!(summary.columns, ["note", "price", "stamp"], "{engine:?}");
    assert_eq!(summary.skipped_columns, ["raw"], "{engine:?}");
    let some = |values: &[&str]| -> Vec<Option<String>> {
        values.iter().map(|v| Some((*v).to_owned())).collect()
    };
    let found: Vec<(RowDiffKind, Vec<Option<String>>)> = summary
        .sample
        .iter()
        .map(|d| (d.kind, d.key.clone()))
        .collect();
    let expected = [
        (RowDiffKind::Insert, some(&["1", "B"])),
        (RowDiffKind::Update, some(&["2", "a"])),
        (RowDiffKind::Update, some(&["3", "a"])),
        (RowDiffKind::Update, some(&["4", "a"])),
        (RowDiffKind::Update, some(&["5", "a"])),
        (RowDiffKind::Delete, some(&["6", "é"])),
        (RowDiffKind::Update, some(&["1500", "k"])),
        (RowDiffKind::Delete, some(&["2092", "k"])),
        (RowDiffKind::Insert, some(&["2093", "k"])),
    ];
    assert_eq!(found, expected, "{engine:?}: {summary:#?}");
    let (nulls, spaces) = (&summary.sample[1], &summary.sample[2]);
    assert_eq!(nulls.source, [None], "{engine:?}");
    assert_eq!(nulls.target, some(&[""]), "{engine:?}");
    assert_eq!(spaces.source, some(&["y"]), "{engine:?}");
    assert_eq!(spaces.target, some(&["y "]), "{engine:?}");
    assert_eq!(summary.sample[4].columns, ["stamp"], "{engine:?}");

    let postgres = engine == Engine::Postgres;
    if postgres {
        assert!(
            script.contains("CAST(CAST('2.50' AS numeric) AS money)"),
            "{script}"
        );
    }
    let comma = postgres && comma_money(target.as_mut()).await;
    let restored = restore(target.as_mut(), &script, true).await;
    assert!(
        restored.errors.is_empty(),
        "{engine:?}: {restored:?}\n{script}"
    );
    let (left, rest) = data_diffed(one, source.as_mut(), target.as_mut(), &req).await;
    assert_eq!(
        counts(&left),
        (2507, 0, 0, 0),
        "{engine:?}: {left:#?}\n{script}"
    );
    assert!(rest.is_empty(), "{engine:?}: {rest}");
    if comma {
        collect(target.as_mut(), "RESET lc_monetary", EXEC).await;
    }
    source.close().await;
    target.close().await;
    for side in DATA_SIDES {
        drop_diff_side(engine, admin, side).await;
    }
}

async fn try_restore(
    session: &mut dyn Session,
    script: &str,
    stop_on_error: bool,
) -> Result<RestoreSummary, voltius_db::DbError> {
    let opts = RestoreOptions {
        transaction: true,
        stop_on_error,
    };
    let script = RestoreScript::new(session.engine(), script.to_owned())?;
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let mut ignore = |_: RestoreProgress| {};
    session
        .restore_script(&script, &opts, &cancel, &mut ignore)
        .await
}

async fn check_restore_puts_the_session_back(engine: Engine, session: &mut dyn Session) {
    let (read, script) = match engine {
        Engine::Postgres => (
            "SHOW search_path",
            "SELECT pg_catalog.set_config('search_path', '', false)",
        ),
        Engine::Mysql | Engine::Mariadb => ("SELECT DATABASE()", "USE information_schema"),
        Engine::Mssql => ("SELECT DB_NAME()", "USE tempdb\nGO\nSELECT 1"),
        Engine::Sqlite => return,
    };
    let before = first_cell(session, read).await;
    let restored = restore(session, script, true).await;
    assert!(restored.errors.is_empty(), "{engine:?}: {restored:?}");
    assert_eq!(first_cell(session, read).await, before, "{engine:?}");
}

async fn restore(session: &mut dyn Session, script: &str, stop_on_error: bool) -> RestoreSummary {
    let restored = try_restore(session, script, stop_on_error).await;
    restored.unwrap_or_else(|e| panic!("{:?}: {e:?}\n{script}", session.engine()))
}

async fn check_restore_continues(case: &Case, session: &mut dyn Session) {
    let engine = case.engine;
    collect(session, "DROP TABLE IF EXISTS voltius_restore", EXEC).await;
    let separator = if engine == Engine::Mssql {
        "\nGO\n"
    } else {
        ";\n"
    };
    let script = [
        "CREATE TABLE voltius_restore (id int primary key)",
        "INSERT INTO voltius_restore (id) VALUES (1)",
        "INSERT INTO voltius_restore (id) VALUES (1)",
        "INSERT INTO voltius_restore (id) VALUES (2)",
    ]
    .join(separator);
    let xact_abort = "SELECT @@OPTIONS & 16384";
    if engine == Engine::Mssql {
        collect(session, "SET XACT_ABORT ON", EXEC).await;
    }
    let summary = restore(session, &script, false).await;
    assert_eq!(
        (summary.done, summary.failed),
        (3, 1),
        "{engine:?}: {summary:?}"
    );
    assert_eq!(summary.errors[0].statement, 3, "{engine:?}: {summary:?}");
    let count = "SELECT COUNT(*) FROM voltius_restore";
    assert_eq!(
        first_cell(session, count).await,
        Value::Int(2),
        "{engine:?}"
    );
    if engine == Engine::Mssql {
        assert_eq!(first_cell(session, xact_abort).await, Value::Int(16384));
        let batch = "INSERT INTO voltius_restore (id) VALUES (10);\n\
                     INSERT INTO voltius_restore (id) VALUES (1);\n\
                     INSERT INTO voltius_restore (id) VALUES (11)";
        let summary = restore(session, batch, false).await;
        assert_eq!((summary.done, summary.failed), (0, 1), "{summary:?}");
        let kept = first_cell(session, count).await;
        assert_eq!(kept, Value::Int(2), "a failed batch left some of its rows");
        collect(session, "SET XACT_ABORT OFF", EXEC).await;
    }
    if matches!(engine, Engine::Mysql | Engine::Mariadb) {
        let unchecked = "SET FOREIGN_KEY_CHECKS=0;\nINSERT INTO voltius_restore (id) VALUES (1)";
        assert!(try_restore(session, unchecked, true).await.is_err());
        let checks = first_cell(session, "SELECT @@FOREIGN_KEY_CHECKS").await;
        assert_eq!(checks, Value::Int(1), "{engine:?}");
    }
    collect(session, "DROP TABLE voltius_restore", EXEC).await;
    check_restore_puts_the_session_back(engine, session).await;
}

fn import_csv(ids: std::ops::RangeInclusive<i64>, bad: i64) -> String {
    let mut data = String::from("id,n,note\n");
    for id in ids {
        let n = if id == bad {
            String::new()
        } else {
            id.to_string()
        };
        let note = match id % 3 {
            0 => String::new(),
            _ if id == 7 => "\"a, é\"".to_owned(),
            _ => format!("note {id}"),
        };
        data.push_str(&format!("{id},{n},{note}\n"));
    }
    data
}

async fn check_import(case: &Case, session: &mut dyn Session) {
    let dir = tempfile::tempdir().unwrap();
    collect(session, "DROP TABLE IF EXISTS voltius_import", EXEC).await;
    let create =
        "CREATE TABLE voltius_import (id int primary key, n int not null, note varchar(50))";
    collect(session, create, EXEC).await;
    let schema = table_schema(session, "voltius_import").await;
    let column = |source: usize, target: &str| ImportColumn {
        source,
        target: target.into(),
    };
    let req = ImportRequest {
        table: TableRef {
            schema,
            table: "voltius_import".into(),
            qualify: true,
        },
        columns: vec![column(0, "id"), column(1, "n"), column(2, "note")],
        replace: false,
    };
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let count = "SELECT COUNT(*) FROM voltius_import";
    for (ids, bad) in [(1..=1_200, 0), (2_001..=3_200, 2_900)] {
        let path = dir.path().join(format!("import-{bad}.csv"));
        std::fs::write(&path, import_csv(ids, bad)).unwrap();
        let format = CsvFormat::default();
        let imported = import_table(session, &req, &path, &format, &cancel, |_| {}).await;
        if bad == 0 {
            assert_eq!(imported.unwrap().rows, 1_200, "{:?}", case.engine);
        } else {
            let err = imported.unwrap_err();
            let named = "Import failed on rows 501–1,000: ";
            assert!(err.message.starts_with(named), "{:?}: {err:?}", case.engine);
        }
        assert_eq!(first_cell(session, count).await, Value::Int(1_200));
    }
    let empty = "SELECT COUNT(*) FROM voltius_import WHERE note IS NULL";
    assert_eq!(first_cell(session, empty).await, Value::Int(400));
    let quoted = "SELECT note FROM voltius_import WHERE id = 7";
    assert_eq!(
        first_cell(session, quoted).await,
        Value::Text("a, é".into())
    );
    collect(session, "DROP TABLE voltius_import", EXEC).await;
}

fn values(pairs: &[(&str, Option<&str>)]) -> RowValues {
    let owned = pairs
        .iter()
        .map(|(k, v)| ((*k).to_owned(), v.map(str::to_owned)));
    owned.collect()
}

fn change(kind: ChangeKind, id: &str, new: Option<&str>, old: Option<&str>) -> RowChange {
    let named = |v: Option<&str>| values(&[("name", v)]);
    let (key, values, original) = match kind {
        ChangeKind::Insert => (
            RowValues::new(),
            values(&[("id", Some(id)), ("name", new)]),
            RowValues::new(),
        ),
        ChangeKind::Update => (values(&[("id", Some(id))]), named(new), named(old)),
        ChangeKind::Delete => (
            values(&[("id", Some(id))]),
            RowValues::new(),
            values(&[("id", Some(id)), ("name", old)]),
        ),
    };
    RowChange {
        kind,
        key,
        values,
        original,
        kinds: Default::default(),
    }
}

async fn check_describe(session: &mut dyn Session) {
    collect(
        session,
        "CREATE INDEX voltius_live_i ON voltius_live_t (name)",
        EXEC,
    )
    .await;
    let schema = edit_target(session).await.schema;
    let table = TableRef {
        schema,
        table: "voltius_live_t".into(),
        qualify: true,
    };
    let details = session.describe_table(&table).await.unwrap();
    let names: Vec<&str> = details.columns.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["id", "name", "score", "twice"], "{details:?}");
    assert!(details.columns[0].primary_key);
    assert!(details.columns[1].nullable && details.columns[1].type_name.contains('2'));
    assert!(details.columns[3].extra.is_some(), "{details:?}");
    let index = details.indexes.iter().find(|i| i.name == "voltius_live_i");
    assert_eq!(
        index.map(|i| i.columns.clone()),
        Some(vec!["name".to_owned()])
    );
    let key = details
        .constraints
        .iter()
        .find(|c| c.kind == ConstraintKind::PrimaryKey);
    assert_eq!(
        key.map(|c| c.columns.clone()),
        Some(vec!["id".to_owned()]),
        "{details:?}"
    );
    assert!(
        details.ddl.contains("voltius_live_t") && details.ddl.contains("voltius_live_i"),
        "{}",
        details.ddl
    );
    check_foreign_key_target(session, &table.schema).await;
    check_incoming_keys(session, &table.schema).await;
    check_design(session, &table.schema).await;
    let missing = TableRef {
        table: "voltius_live_missing".into(),
        ..table
    };
    assert!(session.describe_table(&missing).await.is_err());
}

async fn check_foreign_key_target(session: &mut dyn Session, schema: &str) {
    let create = "CREATE TABLE voltius_live_child (id INT PRIMARY KEY, parent INT, \
        FOREIGN KEY (parent) REFERENCES voltius_live_t (id))";
    collect(session, create, EXEC).await;
    let child = TableRef {
        schema: schema.into(),
        table: "voltius_live_child".into(),
        qualify: true,
    };
    let details = session.describe_table(&child).await.unwrap();
    let foreign = details
        .constraints
        .iter()
        .find(|c| c.kind == ConstraintKind::ForeignKey);
    let target = ConstraintTarget {
        schema: schema.into(),
        table: "voltius_live_t".into(),
        columns: vec!["id".into()],
        ..ConstraintTarget::default()
    };
    assert_eq!(
        foreign.and_then(|c| c.references.clone()),
        Some(target),
        "{details:?}"
    );
    collect(session, "DROP TABLE voltius_live_child", EXEC).await;
}

#[derive(Debug, PartialEq)]
struct Edge {
    schema: String,
    from: String,
    columns: Vec<String>,
    to: String,
    referenced: Vec<String>,
    on_delete: Option<String>,
}

impl Edge {
    fn new(
        schema: &str,
        from: &str,
        columns: &[&str],
        to: &str,
        referenced: &[&str],
        on_delete: Option<&str>,
    ) -> Self {
        let owned = |names: &[&str]| names.iter().map(|n| (*n).to_owned()).collect::<Vec<_>>();
        Self {
            schema: schema.into(),
            from: from.into(),
            columns: owned(columns),
            to: to.into(),
            referenced: owned(referenced),
            on_delete: on_delete.map(Into::into),
        }
    }

    fn of(key: &IncomingKey) -> Self {
        let target = key.key.references.clone().unwrap_or_default();
        Self {
            schema: key.schema.clone(),
            from: key.table.clone(),
            columns: key.key.columns.clone(),
            to: target.table,
            referenced: target.columns,
            on_delete: target.on_delete,
        }
    }
}

async fn incoming_edges(session: &mut dyn Session, schema: &str, table: &str) -> Vec<Edge> {
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let table = TableRef {
        schema: schema.into(),
        table: table.into(),
        qualify: true,
    };
    let keys = incoming_keys(session, &table, &cancel).await.unwrap();
    keys.iter().map(Edge::of).collect()
}

async fn check_incoming_keys(session: &mut dyn Session, schema: &str) {
    let engine = session.engine();
    let create = [
        "CREATE TABLE voltius_live_ref_parent (id INT NOT NULL, code INT NOT NULL, \
            PRIMARY KEY (id), UNIQUE (id, code))",
        "CREATE TABLE voltius_live_ref_child (id INT PRIMARY KEY, pid INT, pcode INT, \
            CONSTRAINT voltius_live_ref_one FOREIGN KEY (pid) \
                REFERENCES voltius_live_ref_parent (id) ON DELETE CASCADE, \
            CONSTRAINT voltius_live_ref_two FOREIGN KEY (pid, pcode) \
                REFERENCES voltius_live_ref_parent (id, code))",
        "CREATE TABLE voltius_live_ref_self (id INT PRIMARY KEY, parent_id INT, \
            FOREIGN KEY (parent_id) REFERENCES voltius_live_ref_self (id))",
    ];
    for sql in create {
        collect(session, sql, EXEC).await;
    }
    let parent = incoming_edges(session, schema, "voltius_live_ref_parent").await;
    let child = "voltius_live_ref_child";
    let to = "voltius_live_ref_parent";
    let single = Edge::new(schema, child, &["pid"], to, &["id"], Some("CASCADE"));
    let composite = Edge::new(schema, child, &["pid", "pcode"], to, &["id", "code"], None);
    assert_eq!(parent.len(), 2, "{engine:?}: {parent:?}");
    assert!(parent.contains(&single), "{engine:?}: {parent:?}");
    assert!(parent.contains(&composite), "{engine:?}: {parent:?}");
    let own = "voltius_live_ref_self";
    let itself = Edge::new(schema, own, &["parent_id"], own, &["id"], None);
    let found = incoming_edges(session, schema, own).await;
    assert_eq!(found, vec![itself], "{engine:?}");

    if matches!(engine, Engine::Postgres | Engine::Mssql) {
        let other = "voltius_live_ref_other";
        let far = format!("{other}.voltius_live_ref_far");
        collect(session, &format!("CREATE SCHEMA {other}"), EXEC).await;
        let create = format!(
            "CREATE TABLE {far} (id INT PRIMARY KEY, pid INT, \
             FOREIGN KEY (pid) REFERENCES {schema}.{to} (id))"
        );
        collect(session, &create, EXEC).await;
        let found = incoming_edges(session, schema, to).await;
        let edge = Edge::new(other, "voltius_live_ref_far", &["pid"], to, &["id"], None);
        assert_eq!(found.len(), 3, "{engine:?}: {found:?}");
        assert!(found.contains(&edge), "{engine:?}: {found:?}");
        collect(session, &format!("DROP TABLE {far}"), EXEC).await;
        collect(session, &format!("DROP SCHEMA {other}"), EXEC).await;
    }

    for table in [
        "voltius_live_ref_child",
        "voltius_live_ref_parent",
        "voltius_live_ref_self",
    ] {
        collect(session, &format!("DROP TABLE {table}"), EXEC).await;
    }
}

const DESIGNED: [&str; 2] = ["voltius_live_design_child", "voltius_live_design_parent"];

async fn drop_designed(session: &mut dyn Session) {
    for table in DESIGNED {
        collect(session, &format!("DROP TABLE IF EXISTS {table}"), EXEC).await;
    }
}

fn design_column(name: &str, type_name: &str, nullable: bool) -> DesignColumn {
    DesignColumn {
        original: None,
        name: name.into(),
        type_name: type_name.into(),
        nullable,
        default: None,
        identity: false,
        comment: None,
    }
}

fn identity_column() -> DesignColumn {
    DesignColumn {
        identity: true,
        ..design_column("id", "INT", false)
    }
}

fn design_constraint(kind: ConstraintKind, name: &str, columns: &[&str]) -> DesignConstraint {
    DesignConstraint {
        original: None,
        kind,
        name: Some(name.into()),
        columns: columns.iter().map(|c| (*c).to_owned()).collect(),
        references: None,
        expression: None,
    }
}

fn design_index(name: &str, column: &str) -> DesignIndex {
    DesignIndex {
        original: None,
        name: name.into(),
        columns: vec![column.into()],
        unique: false,
    }
}

fn new_design(
    table: TableRef,
    columns: Vec<DesignColumn>,
    constraints: Vec<DesignConstraint>,
) -> TableDesign {
    TableDesign {
        table,
        original: None,
        base_ddl: None,
        comment: None,
        columns,
        constraints,
        indexes: Vec::new(),
    }
}

// As each engine's catalog spells them back, so a plan made again finds them unchanged.
struct Spelled {
    check: &'static str,
    checked: &'static [&'static str],
    zero: &'static str,
}

fn spelled(engine: Engine) -> Spelled {
    let (check, checked): (_, &[&str]) = match engine {
        Engine::Postgres => ("amount >= 0", &["amount"]),
        Engine::Mysql => ("(`amount` >= 0)", &[]),
        Engine::Mariadb => ("`amount` >= 0", &[]),
        Engine::Mssql => ("[amount]>=(0)", &["amount"]),
        Engine::Sqlite => unreachable!("SQLite has no live design check"),
    };
    let zero = if engine == Engine::Mssql {
        "((0))"
    } else {
        "0"
    };
    Spelled {
        check,
        checked,
        zero,
    }
}

/// `design` as the designer opens it again on `details`: each item points at its namesake.
fn anchored(design: TableDesign, details: &TableDetails) -> TableDesign {
    let at = |found: Option<usize>| found.map(|i| i as u32);
    let mut design = TableDesign {
        original: Some(design.table.table.clone()),
        base_ddl: Some(details.ddl.clone()),
        ..design
    };
    for column in &mut design.columns {
        let found = details.columns.iter().position(|c| c.name == column.name);
        column.original = at(found);
    }
    for constraint in &mut design.constraints {
        let primary = constraint.kind == ConstraintKind::PrimaryKey;
        let found = details
            .constraints
            .iter()
            .position(|c| c.kind == constraint.kind && (primary || c.name == constraint.name));
        constraint.original = at(found);
    }
    for index in &mut design.indexes {
        let found = details.indexes.iter().position(|i| i.name == index.name);
        index.original = at(found);
    }
    design
}

async fn planned(session: &mut dyn Session, design: &TableDesign) -> DesignPlan {
    let cancel = std::sync::atomic::AtomicBool::new(false);
    design_plan(session, design, &cancel).await.unwrap()
}

async fn designed(session: &mut dyn Session, design: &TableDesign) -> (DesignPlan, TableDetails) {
    let engine = session.engine();
    let plan = planned(session, design).await;
    let cancel = std::sync::atomic::AtomicBool::new(false);
    assert_eq!(plan.blocked, None, "{engine:?}: {plan:#?}");
    let outcome = design_apply(session, design, &plan.statements, &cancel).await;
    let done = DesignOutcome {
        done: plan.statements.len() as u32,
        ..DesignOutcome::default()
    };
    assert_eq!(outcome.unwrap(), done, "{engine:?}: {:#?}", plan.statements);
    let details = session.describe_table(&design.table).await.unwrap();
    (plan, details)
}

fn assert_designed(engine: Engine, design: &TableDesign, details: &TableDetails) {
    let column = |name: &str, type_name: &str, nullable: bool, comment: &Option<String>| {
        let type_name = normalise_type(engine, type_name);
        (name.to_owned(), type_name, nullable, comment.clone())
    };
    let wanted = design.columns.iter();
    let wanted: Vec<_> = wanted
        .map(|c| column(&c.name, &c.type_name, c.nullable, &c.comment))
        .collect();
    let found = details.columns.iter();
    let found: Vec<_> = found
        .map(|c| column(&c.name, &c.type_name, c.nullable, &c.comment))
        .collect();
    assert_eq!(found, wanted, "{engine:?}: {details:#?}");
    let constraint =
        |kind: ConstraintKind, columns: &[String]| (format!("{kind:?}"), columns.to_vec());
    let mut wanted: Vec<_> = design
        .constraints
        .iter()
        .map(|c| constraint(c.kind, &c.columns))
        .collect();
    let mut found: Vec<_> = details
        .constraints
        .iter()
        .map(|c| constraint(c.kind, &c.columns))
        .collect();
    wanted.sort();
    found.sort();
    assert_eq!(found, wanted, "{engine:?}: {details:#?}");
    let keys: Vec<&str> = details
        .constraints
        .iter()
        .filter_map(|c| c.name.as_deref())
        .collect();
    let own = details
        .indexes
        .iter()
        .filter(|i| !i.primary && !keys.contains(&i.name.as_str()));
    let own: Vec<&str> = own.map(|i| i.name.as_str()).collect();
    let wanted: Vec<&str> = design.indexes.iter().map(|i| i.name.as_str()).collect();
    assert_eq!(own, wanted, "{engine:?}: {details:#?}");
    assert_eq!(details.comment, design.comment, "{engine:?}");
}

async fn check_design(session: &mut dyn Session, schema: &str) {
    use ConstraintKind::{Check, ForeignKey, PrimaryKey, Unique};
    let engine = session.engine();
    if engine == Engine::Sqlite {
        return;
    }
    drop_designed(session).await;
    let [child, parent] = DESIGNED;
    let table = |name: &str| TableRef {
        schema: schema.into(),
        table: name.into(),
        qualify: true,
    };
    let spelled = spelled(engine);
    let columns = vec![
        identity_column(),
        design_column("code", "VARCHAR(10)", false),
        DesignColumn {
            comment: Some("display name".into()),
            ..design_column("label", "VARCHAR(40)", true)
        },
        design_column("amount", "INT", true),
        design_column("weight", "INT", true),
    ];
    let constraints = vec![
        design_constraint(PrimaryKey, "voltius_live_design_parent_pk", &["id"]),
        design_constraint(Unique, "voltius_live_design_parent_code", &["code"]),
        DesignConstraint {
            expression: Some(spelled.check.into()),
            ..design_constraint(Check, "voltius_live_design_parent_amount", spelled.checked)
        },
    ];
    let designed_parent = TableDesign {
        comment: Some("designed parent".into()),
        indexes: vec![design_index("voltius_live_design_by_label", "label")],
        ..new_design(table(parent), columns, constraints)
    };
    let (_, created) = designed(session, &designed_parent).await;
    assert_designed(engine, &designed_parent, &created);
    let target = ConstraintTarget {
        schema: schema.into(),
        table: parent.into(),
        columns: vec!["code".into()],
        on_delete: Some("CASCADE".into()),
        on_update: None,
    };
    let key = DesignConstraint {
        references: Some(target),
        ..design_constraint(
            ForeignKey,
            "voltius_live_design_child_parent",
            &["parent_code"],
        )
    };
    let columns = vec![
        identity_column(),
        design_column("parent_code", "VARCHAR(10)", false),
    ];
    let primary = design_constraint(PrimaryKey, "voltius_live_design_child_pk", &["id"]);
    let designed_child = new_design(table(child), columns, vec![primary, key]);
    let (_, child_details) = designed(session, &designed_child).await;
    assert_designed(engine, &designed_child, &child_details);
    let filled = format!(
        "INSERT INTO {parent} (code, label, amount, weight) \
         VALUES ('a', 'x', 1, 1), ('b', 'y', 2, 2)"
    );
    collect(session, &filled, EXEC).await;
    let filled = format!("INSERT INTO {child} (parent_code) VALUES ('a'), ('b')");
    collect(session, &filled, EXEC).await;

    // SQL Server retypes a key column only by lifting the key around it.
    let retyped = if engine == Engine::Mssql {
        "weight"
    } else {
        "id"
    };
    let mut altered = anchored(designed_parent, &created);
    for column in &mut altered.columns {
        if column.name == "label" {
            column.name = "title".into();
        }
        if column.name == retyped {
            column.type_name = "BIGINT".into();
        }
    }
    altered.columns.push(DesignColumn {
        default: Some(spelled.zero.into()),
        ..design_column("qty", "INT", false)
    });
    altered.indexes = vec![design_index("voltius_live_design_by_amount", "amount")];
    let (plan, after) = designed(session, &altered).await;
    let lifted: Vec<&str> = plan.also_changes.iter().map(|t| t.table.as_str()).collect();
    let rekeyed: &[&str] = if engine == Engine::Mssql {
        &[]
    } else {
        &[child]
    };
    assert_eq!(lifted, rekeyed, "{engine:?}: {plan:#?}");
    assert_designed(engine, &altered, &after);
    let kept = rows(
        session,
        &format!("SELECT code, title, qty FROM {parent} ORDER BY code"),
    )
    .await;
    let row = |code: &str, title: &str| {
        vec![
            Value::Text(code.into()),
            Value::Text(title.into()),
            Value::Int(0),
        ]
    };
    assert_eq!(kept, [row("a", "x"), row("b", "y")], "{engine:?}");
    let children = rows(
        session,
        &format!("SELECT parent_code FROM {child} ORDER BY parent_code"),
    )
    .await;
    let code = |c: &str| vec![Value::Text(c.into())];
    assert_eq!(children, [code("a"), code("b")], "{engine:?}");

    let current = anchored(altered, &after);
    let again = planned(session, &current).await;
    assert!(again.statements.is_empty(), "{engine:?}: {again:#?}");
    if matches!(engine, Engine::Mysql | Engine::Mariadb) {
        let mut widened = current;
        let code = widened.columns.iter_mut().filter(|c| c.name == "code");
        code.for_each(|c| c.type_name = "INT".into());
        let mismatch = Note::ReferencingTypeMismatch {
            table: child.into(),
            column: "parent_code".into(),
        };
        let plan = planned(session, &widened).await;
        assert_eq!(plan.blocked, Some(mismatch), "{engine:?}: {plan:#?}");
    }
    drop_designed(session).await;
}

const PLAIN_SEQUENCE: (&str, &str) = (
    "CREATE SEQUENCE voltius_live_seq",
    "DROP SEQUENCE IF EXISTS voltius_live_seq",
);

fn schema_objects(engine: Engine) -> Vec<(&'static str, &'static str)> {
    let mut objects = match engine {
        Engine::Postgres => vec![
            (
                "CREATE FUNCTION voltius_live_f(a int) RETURNS int LANGUAGE sql AS 'SELECT a'",
                "DROP FUNCTION IF EXISTS voltius_live_f(int)",
            ),
            (
                "CREATE FUNCTION voltius_live_f(a text) RETURNS text LANGUAGE sql AS 'SELECT a'",
                "DROP FUNCTION IF EXISTS voltius_live_f(text)",
            ),
            (
                "CREATE PROCEDURE voltius_live_p() LANGUAGE sql AS ''",
                "DROP PROCEDURE IF EXISTS voltius_live_p()",
            ),
            (
                "CREATE FUNCTION voltius_live_tf() RETURNS trigger LANGUAGE plpgsql \
                 AS 'BEGIN RETURN NEW; END'",
                "DROP FUNCTION IF EXISTS voltius_live_tf()",
            ),
            (
                "CREATE TRIGGER voltius_live_trg BEFORE INSERT ON voltius_live_t \
                 FOR EACH ROW EXECUTE FUNCTION voltius_live_tf()",
                "DROP TRIGGER IF EXISTS voltius_live_trg ON voltius_live_t",
            ),
            PLAIN_SEQUENCE,
            (
                "CREATE EXTENSION IF NOT EXISTS pgcrypto",
                "DROP EXTENSION IF EXISTS pgcrypto",
            ),
        ],
        Engine::Mysql | Engine::Mariadb => vec![
            (
                "CREATE FUNCTION voltius_live_f(a INT) RETURNS INT DETERMINISTIC RETURN a",
                "DROP FUNCTION IF EXISTS voltius_live_f",
            ),
            (
                "CREATE PROCEDURE voltius_live_p() SELECT 1",
                "DROP PROCEDURE IF EXISTS voltius_live_p",
            ),
            (
                "CREATE TRIGGER voltius_live_trg BEFORE INSERT ON voltius_live_t \
                 FOR EACH ROW SET NEW.name = NEW.name",
                "DROP TRIGGER IF EXISTS voltius_live_trg",
            ),
        ],
        Engine::Mssql => vec![
            (
                "CREATE FUNCTION voltius_live_f(@a INT) RETURNS INT AS BEGIN RETURN @a END",
                "DROP FUNCTION IF EXISTS voltius_live_f",
            ),
            (
                "CREATE PROCEDURE voltius_live_p AS SELECT 1",
                "DROP PROCEDURE IF EXISTS voltius_live_p",
            ),
            (
                "CREATE TRIGGER voltius_live_trg ON voltius_live_t AFTER INSERT AS SET NOCOUNT ON",
                "DROP TRIGGER IF EXISTS voltius_live_trg",
            ),
            (
                "CREATE SEQUENCE voltius_live_seq AS bigint",
                "DROP SEQUENCE IF EXISTS voltius_live_seq",
            ),
        ],
        Engine::Sqlite => vec![(
            "CREATE TRIGGER voltius_live_trg AFTER INSERT ON voltius_live_t BEGIN SELECT 1; END",
            "DROP TRIGGER IF EXISTS voltius_live_trg",
        )],
    };
    if engine == Engine::Mariadb {
        objects.push(PLAIN_SEQUENCE);
    }
    objects
}

async fn drop_objects(session: &mut dyn Session, objects: &[(&str, &str)]) {
    for (_, sql) in objects.iter().rev() {
        collect(session, sql, EXEC).await;
    }
}

async fn check_schema_objects(case: &Case, session: &mut dyn Session) {
    let engine = case.engine;
    let objects = schema_objects(engine);
    drop_objects(session, &objects).await;
    for (create, _) in &objects {
        collect(session, create, EXEC).await;
    }
    let schema = table_schema(session, "voltius_live_t").await;
    let tree = session.schema().await.unwrap();
    let node = tree
        .schemas
        .iter()
        .find(|s| s.name == schema)
        .expect("schema");
    let trigger = node.triggers.iter().find(|t| t.name == "voltius_live_trg");
    let timing = match engine {
        Engine::Mssql => "AFTER INSERT",
        Engine::Sqlite => "",
        _ => "BEFORE INSERT",
    };
    assert_eq!(
        trigger.map(|t| (t.table.as_str(), t.timing.as_str())),
        Some(("voltius_live_t", timing)),
        "{node:?}"
    );
    if engine != Engine::Sqlite {
        let functions: Vec<_> = node
            .routines
            .iter()
            .filter(|r| r.name == "voltius_live_f")
            .collect();
        assert!(
            functions.iter().all(|r| r.kind == RoutineKind::Function),
            "{node:?}"
        );
        let procedure = node.routines.iter().find(|r| r.name == "voltius_live_p");
        assert_eq!(
            procedure.map(|r| r.kind),
            Some(RoutineKind::Procedure),
            "{node:?}"
        );
        if engine == Engine::Postgres {
            let mut arguments: Vec<_> = functions
                .iter()
                .filter_map(|r| r.arguments.as_deref())
                .collect();
            arguments.sort();
            assert_eq!(arguments, ["a integer", "a text"], "{node:?}");
            let mut routines = tree.schemas.iter().flat_map(|s| &s.routines);
            assert!(routines.all(|r| r.name != "digest"), "{tree:?}");
        } else {
            assert_eq!(functions.len(), 1, "{node:?}");
        }
    }
    let sequences = &node.sequences;
    let sequence = sequences.iter().find(|s| s.name == "voltius_live_seq");
    let type_name = sequence.and_then(|s| s.type_name.as_deref());
    match engine {
        Engine::Postgres | Engine::Mssql => assert_eq!(type_name, Some("bigint"), "{node:?}"),
        Engine::Mariadb => {
            assert!(sequence.is_some(), "{node:?}");
            assert!(node.tables.iter().all(|t| t.name != "voltius_live_seq"));
        }
        Engine::Mysql | Engine::Sqlite => assert!(sequences.is_empty(), "{node:?}"),
    }
    check_definitions(session, &schema, node).await;
    check_estimates_and_names(case, session).await;
    drop_objects(session, &objects).await;
}

async fn check_estimates_and_names(case: &Case, session: &mut dyn Session) {
    let analyse = match case.engine {
        Engine::Postgres => Some("ANALYZE voltius_live_t"),
        Engine::Mysql | Engine::Mariadb => Some("ANALYZE TABLE voltius_live_t"),
        Engine::Mssql => Some("UPDATE STATISTICS voltius_live_t"),
        Engine::Sqlite => None,
    };
    if let Some(sql) = analyse {
        collect(session, sql, EXEC).await;
    }
    let tree = session.schema().await.unwrap();
    let names = session.object_names().await.unwrap();
    let live_table = |tree: &SchemaTree| {
        let mut tables = tree.schemas.iter().flat_map(|s| &s.tables);
        tables
            .find(|t| t.name == "voltius_live_t")
            .cloned()
            .expect("table")
    };
    let (full, named) = (live_table(&tree), live_table(&names));
    assert_eq!(
        full.rows.is_some(),
        case.engine != Engine::Sqlite,
        "{full:?}"
    );
    assert_eq!(named.rows.is_some(), full.rows.is_some(), "{named:?}");
    assert!(
        !full.columns.is_empty() && named.columns.is_empty(),
        "{named:?}"
    );
    assert_eq!(named.kind, TableKind::Table);
    let objects = |tree: &SchemaTree| -> Vec<String> {
        let schema = |s: &SchemaNode| {
            let tables: Vec<_> = s.tables.iter().map(|t| (&t.name, t.kind)).collect();
            format!(
                "{} {tables:?} {:?} {:?} {:?}",
                s.name, s.routines, s.triggers, s.sequences
            )
        };
        tree.schemas.iter().map(schema).collect()
    };
    assert_eq!(objects(&names), objects(&tree));
}

fn object_in(schema: &str, name: &str, kind: ObjectKind) -> ObjectRef {
    ObjectRef {
        schema: schema.into(),
        name: name.into(),
        kind,
        arguments: None,
        table: None,
    }
}

async fn check_definitions(session: &mut dyn Session, schema: &str, node: &SchemaNode) {
    let routines = node.routines.iter().map(|r| {
        let kind = match r.kind {
            RoutineKind::Function => ObjectKind::Function,
            RoutineKind::Procedure => ObjectKind::Procedure,
        };
        ObjectRef {
            arguments: r.arguments.clone(),
            ..object_in(schema, &r.name, kind)
        }
    });
    let triggers = node.triggers.iter().map(|t| ObjectRef {
        table: Some(t.table.clone()),
        ..object_in(schema, &t.name, ObjectKind::Trigger)
    });
    let sequences = node
        .sequences
        .iter()
        .map(|s| object_in(schema, &s.name, ObjectKind::Sequence));
    let objects: Vec<ObjectRef> = routines
        .chain(triggers)
        .chain(sequences)
        .filter(|o| o.name.starts_with("voltius_live_"))
        .collect();
    assert!(!objects.is_empty(), "{node:?}");
    for object in &objects {
        let definition = session.object_definition(object).await;
        let definition = definition.unwrap_or_else(|e| panic!("{object:?}: {e:?}"));
        assert!(
            definition.to_lowercase().contains(&object.name),
            "{object:?}: {definition}"
        );
        if object.arguments.as_deref() == Some("a text") {
            assert!(
                definition.contains("text") && !definition.contains("integer"),
                "{definition}"
            );
        }
    }
    let missing = ObjectRef {
        table: Some("voltius_live_t".into()),
        ..object_in(schema, "voltius_live_missing", ObjectKind::Trigger)
    };
    assert!(session.object_definition(&missing).await.is_err());
}

fn target_in(schema: &str, table: &str, key: &str) -> EditTarget {
    EditTarget {
        schema: schema.into(),
        table: table.into(),
        primary_key: vec![key.into()],
    }
}

async fn first_cell(session: &mut dyn Session, sql: &str) -> Value {
    rows(session, sql).await.remove(0).remove(0)
}

async fn table_schema(session: &mut dyn Session, quoted: &str) -> String {
    let source = session
        .edit_source(&format!("SELECT * FROM {quoted}"))
        .await;
    let source = source.unwrap().expect("source");
    source.schema.expect("resolved schema")
}

async fn edit_target(session: &mut dyn Session) -> EditTarget {
    let schema = table_schema(session, "voltius_live_t").await;
    target_in(&schema, "voltius_live_t", "id")
}

async fn names(session: &mut dyn Session) -> Vec<(Value, Value)> {
    let sql = "SELECT id, name FROM voltius_live_t ORDER BY id";
    rows(session, sql)
        .await
        .into_iter()
        .map(|r| (r[0].clone(), r[1].clone()))
        .collect()
}

fn named(rows: &[(i64, Option<&str>)]) -> Vec<(Value, Value)> {
    let text = |v: &Option<&str>| v.map_or(Value::Null, |s| Value::Text(s.to_owned()));
    rows.iter()
        .map(|(id, v)| (Value::Int(*id), text(v)))
        .collect()
}

async fn check_edits(session: &mut dyn Session, guarded: &mut dyn Session) {
    use ChangeKind::*;
    let target = edit_target(session).await;
    let quoted = "O'Brien \"q\" \\";
    let first = [
        change(Insert, "2", Some("it's"), None),
        change(Update, "1", None, Some("x")),
    ];
    assert_eq!(
        session.apply_changes(&target, &first, false).await.unwrap(),
        2
    );
    assert_eq!(names(session).await, named(&[(1, None), (2, Some("it's"))]));

    let second = [
        change(Update, "2", Some(quoted), Some("it's")),
        change(Insert, "3", None, None),
    ];
    session
        .apply_changes(&target, &second, false)
        .await
        .unwrap();
    assert_eq!(
        names(session).await,
        named(&[(1, None), (2, Some(quoted)), (3, None)])
    );
    let preview = session
        .preview_changes(&target, &second[..1])
        .await
        .unwrap();
    assert!(preview[0].contains("O''Brien"), "{preview:?}");

    collect(
        session,
        "UPDATE voltius_live_t SET name = 'theirs' WHERE id = 2",
        EXEC,
    )
    .await;
    let stale = [
        change(Insert, "4", Some("new"), None),
        change(Update, "2", Some("mine"), Some(quoted)),
    ];
    let conflict = session
        .apply_changes(&target, &stale, false)
        .await
        .unwrap_err();
    assert_eq!(conflict.kind, DbErrorKind::Conflict);
    assert_eq!(conflict.row.as_deref(), Some("id = 2"));
    let kept = named(&[(1, None), (2, Some("theirs")), (3, None)]);
    assert_eq!(names(session).await, kept, "a conflict wrote");

    for theirs in ["THEIRS", "theirs "] {
        let sql = format!("UPDATE voltius_live_t SET name = '{theirs}' WHERE id = 2");
        collect(session, &sql, EXEC).await;
        let blind = [change(Update, "2", Some("mine"), Some("theirs"))];
        let missed = session
            .apply_changes(&target, &blind, false)
            .await
            .unwrap_err();
        assert_eq!(missed.kind, DbErrorKind::Conflict, "{theirs:?}");
    }
    collect(
        session,
        "UPDATE voltius_live_t SET name = 'theirs' WHERE id = 2",
        EXEC,
    )
    .await;

    let stale_delete = [change(Delete, "2", None, Some("stale"))];
    let refused = session.apply_changes(&target, &stale_delete, false).await;
    assert_eq!(refused.unwrap_err().kind, DbErrorKind::Conflict);
    assert_eq!(names(session).await, kept, "a stale delete wrote");

    let pending = "INSERT INTO voltius_live_t (id, name) VALUES (4, 'open')";
    collect(session, pending, MANUAL).await;
    let joined = [
        change(Update, "1", Some("in"), None),
        change(Delete, "99", None, None),
    ];
    let missed = session
        .apply_changes(&target, &joined, false)
        .await
        .unwrap_err();
    assert_eq!(missed.kind, DbErrorKind::Conflict);
    assert_eq!(session.transaction(), opened(1));
    let with_pending = named(&[(1, None), (2, Some("theirs")), (3, None), (4, Some("open"))]);
    assert_eq!(
        names(session).await,
        with_pending,
        "the conflict undid too much"
    );
    ended(session, false).await;
    assert_eq!(names(session).await, kept);

    check_single_precision(session, &target).await;

    let gone = [change(Delete, "99", None, None)];
    let missing = session
        .apply_changes(&target, &gone, false)
        .await
        .unwrap_err();
    assert_eq!(missing.kind, DbErrorKind::Conflict);
    session
        .apply_changes(&target, &[change(Delete, "3", None, None)], false)
        .await
        .unwrap();
    assert_eq!(
        names(session).await,
        named(&[(1, None), (2, Some("theirs"))])
    );

    let refused = guarded
        .apply_changes(&target, &first, false)
        .await
        .unwrap_err();
    assert_eq!(refused.kind, DbErrorKind::ReadOnly);
    assert_eq!(names(session).await.len(), 2);
}

async fn check_single_precision(session: &mut dyn Session, target: &EditTarget) {
    collect(
        session,
        "UPDATE voltius_live_t SET score = 0.1 WHERE id = 1",
        EXEC,
    )
    .await;
    let shown = first_cell(session, "SELECT score FROM voltius_live_t WHERE id = 1").await;
    let shown = match shown {
        Value::Float(f) => f.to_string(),
        other => panic!("{other:?}"),
    };
    let mut edit = change(ChangeKind::Update, "1", None, None);
    edit.values = values(&[("score", Some("0.25"))]);
    edit.original = values(&[("score", Some(&shown))]);
    session.apply_changes(target, &[edit], false).await.unwrap();
    let mut gone = change(ChangeKind::Insert, "7", Some("seven"), None);
    session
        .apply_changes(target, &[gone.clone()], false)
        .await
        .unwrap();
    collect(
        session,
        "UPDATE voltius_live_t SET score = 0.3 WHERE id = 7",
        EXEC,
    )
    .await;
    gone.kind = ChangeKind::Delete;
    gone.key = values(&[("id", Some("7"))]);
    gone.original = values(&[
        ("id", Some("7")),
        ("name", Some("seven")),
        ("score", Some("0.3")),
    ]);
    gone.values = RowValues::new();
    session.apply_changes(target, &[gone], false).await.unwrap();
}

async fn check_schemas_resolve(case: &Case, session: &mut dyn Session) {
    let (default, create_schema, drop_schema) = match case.engine {
        Engine::Postgres => (
            "public",
            "CREATE SCHEMA voltius_other",
            "DROP SCHEMA IF EXISTS voltius_other CASCADE",
        ),
        Engine::Mssql => ("dbo", "CREATE SCHEMA voltius_other", ""),
        _ => return,
    };
    let other = "voltius_other.voltius_live_t";
    if case.engine == Engine::Mssql {
        let drop = format!("IF OBJECT_ID('{other}') IS NOT NULL DROP TABLE {other}");
        collect(session, &drop, EXEC).await;
        let drop = "IF SCHEMA_ID('voltius_other') IS NOT NULL DROP SCHEMA voltius_other";
        collect(session, drop, EXEC).await;
    } else {
        collect(session, drop_schema, EXEC).await;
    }
    collect(session, create_schema, EXEC).await;
    let create = format!("CREATE TABLE {other} (id INT PRIMARY KEY, name VARCHAR(20))");
    collect(session, &create, EXEC).await;
    collect(
        session,
        &format!("INSERT INTO {other} (id, name) VALUES (1, 'other')"),
        EXEC,
    )
    .await;

    let target = edit_target(session).await;
    assert_eq!(target.schema, default);
    let ours = [change(ChangeKind::Update, "1", Some("ours"), None)];
    session.apply_changes(&target, &ours, false).await.unwrap();
    let untouched = first_cell(session, &format!("SELECT name FROM {other} WHERE id = 1")).await;
    assert_eq!(untouched, Value::Text("other".into()));
    let back = [change(ChangeKind::Update, "1", None, Some("ours"))];
    session.apply_changes(&target, &back, false).await.unwrap();

    if case.engine == Engine::Postgres {
        collect(session, "SET search_path TO voltius_other, public", EXEC).await;
        assert_eq!(edit_target(session).await.schema, "voltius_other");
        collect(session, "SET search_path TO DEFAULT", EXEC).await;
    }
    collect(session, &format!("DROP TABLE {other}"), EXEC).await;
    collect(session, "DROP SCHEMA voltius_other", EXEC).await;
}

async fn check_mssql_counts_and_times(session: &mut dyn Session) {
    collect(session, "DROP TABLE IF EXISTS voltius_live_log", EXEC).await;
    collect(session, "CREATE TABLE voltius_live_log (n INT)", EXEC).await;
    let trigger = "CREATE TRIGGER voltius_live_trg ON voltius_live_t AFTER INSERT, UPDATE, DELETE \
        AS INSERT INTO voltius_live_log (n) SELECT 1 UNION ALL SELECT 2";
    collect(session, trigger, EXEC).await;
    let target = edit_target(session).await;
    let edit = [change(ChangeKind::Update, "1", Some("trig"), None)];
    session.apply_changes(&target, &edit, false).await.unwrap();
    let logged = first_cell(session, "SELECT COUNT(*) FROM voltius_live_log").await;
    assert_eq!(logged, Value::Int(2));
    let back = [change(ChangeKind::Update, "1", None, Some("trig"))];
    session.apply_changes(&target, &back, false).await.unwrap();
    collect(session, "DROP TRIGGER voltius_live_trg", EXEC).await;
    collect(session, "DROP TABLE voltius_live_log", EXEC).await;

    collect(session, "DROP TABLE IF EXISTS voltius_live_dt", EXEC).await;
    let create = "CREATE TABLE voltius_live_dt (at DATETIME2(7) PRIMARY KEY, legacy DATETIME, \
        clock TIME(7), zoned DATETIMEOFFSET(7))";
    collect(session, create, EXEC).await;
    let insert = "INSERT INTO voltius_live_dt VALUES ('2024-01-02T03:04:05.1234567', \
        '2024-01-02T03:04:05.007', '03:04:05.1234567', '2024-01-02T03:04:05.1234567+02:00')";
    collect(session, insert, EXEC).await;
    let row = rows(
        session,
        "SELECT at, legacy, clock, zoned FROM voltius_live_dt",
    )
    .await;
    let text: Vec<String> = row[0]
        .iter()
        .map(|v| match v {
            Value::Text(s) => s.clone(),
            other => panic!("{other:?}"),
        })
        .collect();
    assert_eq!(
        text,
        [
            "2024-01-02T03:04:05.1234567",
            "2024-01-02T03:04:05.007",
            "03:04:05.1234567",
            "2024-01-02T03:04:05.1234567+02:00",
        ]
    );
    let original = ["legacy", "clock", "zoned"]
        .iter()
        .zip(&text[1..])
        .map(|(c, v)| ((*c).to_owned(), Some(v.clone())))
        .collect();
    let edit = RowChange {
        kind: ChangeKind::Update,
        key: values(&[("at", Some(&text[0]))]),
        values: values(&[("legacy", Some("2025-05-06T07:08:09.003"))]),
        original,
        kinds: Default::default(),
    };
    let target = target_in("dbo", "voltius_live_dt", "at");
    session
        .apply_changes(&target, &[edit], false)
        .await
        .unwrap();
    collect(session, "DROP TABLE voltius_live_dt", EXEC).await;
}

async fn check_sqlite_untyped(session: &mut dyn Session) {
    collect(session, "DROP TABLE IF EXISTS voltius_live_u", EXEC).await;
    collect(
        session,
        "CREATE TABLE voltius_live_u (id PRIMARY KEY, v)",
        EXEC,
    )
    .await;
    collect(session, "INSERT INTO voltius_live_u VALUES (1, 2)", EXEC).await;
    let int = |c: &str| (c.to_owned(), ValueKind::Int);
    let edit = RowChange {
        kind: ChangeKind::Update,
        key: values(&[("id", Some("1"))]),
        values: values(&[("v", Some("3"))]),
        original: values(&[("v", Some("2"))]),
        kinds: [int("id"), int("v")].into(),
    };
    let target = target_in("main", "voltius_live_u", "id");
    session
        .apply_changes(&target, &[edit], false)
        .await
        .unwrap();
    let stored = first_cell(session, "SELECT typeof(v) || ':' || v FROM voltius_live_u").await;
    assert_eq!(stored, Value::Text("integer:3".into()));
    collect(session, "DROP TABLE voltius_live_u", EXEC).await;
}

const BROWSED: &str = "Order Lines";
const BROWSED_ROWS: usize = 1234;
const ORDER_KEY: [&str; 2] = ["Order Id", "line"];

fn browsed(schema: &str, table: &str) -> TableRef {
    TableRef {
        schema: schema.into(),
        table: table.into(),
        qualify: true,
    }
}

fn rows_request(table: TableRef, key: &[&str], sort: Option<SortKey>, limit: usize) -> RowsRequest {
    RowsRequest {
        table,
        primary_key: key.iter().map(|k| (*k).to_owned()).collect(),
        sort,
        after: None,
        offset: 0,
        limit,
        filter: RowFilter::default(),
    }
}

fn text_types(engine: Engine) -> (&'static str, &'static str) {
    match engine {
        Engine::Mssql => ("NVARCHAR(20)", "NVARCHAR(MAX)"),
        Engine::Mysql | Engine::Mariadb => ("VARCHAR(20)", "LONGTEXT"),
        _ => ("VARCHAR(20)", "TEXT"),
    }
}

fn key_text(value: &Value) -> String {
    match value {
        Value::Int(n) => format!("{n:08}"),
        other => serde_json::to_value(other).unwrap()["v"]
            .as_str()
            .unwrap()
            .to_owned(),
    }
}

async fn walk(
    session: &mut dyn Session,
    [first, second]: [&str; 2],
    mut req: RowsRequest,
) -> (Vec<String>, usize, bool) {
    let (mut keys, mut chunks, mut keyed) = (Vec::new(), 0, false);
    loop {
        let chunk = session.table_rows(&req).await.unwrap();
        let at = |name: &str| chunk.columns.iter().position(|c| c.name == name).unwrap();
        let (id, line) = (at(first), at(second));
        keys.extend(
            chunk
                .rows
                .iter()
                .map(|r| format!("{}/{}", key_text(&r[id]), key_text(&r[line]))),
        );
        chunks += 1;
        keyed |= chunk.after.is_some();
        if !chunk.more {
            return (keys, chunks, keyed);
        }
        req.after = chunk.after;
        req.offset += chunk.rows.len() as u64;
    }
}

// Keys past 2^53 and timestamps, walked on a read-only connection, which wraps each chunk in a rolled-back transaction.
async fn check_browse_wide_keys(case: &Case, session: &mut dyn Session, guarded: &mut dyn Session) {
    let engine = case.engine;
    let at_type = match engine {
        Engine::Postgres => "TIMESTAMP",
        Engine::Mysql | Engine::Mariadb => "DATETIME",
        Engine::Mssql => "DATETIME2",
        Engine::Sqlite => "TIMESTAMP",
    };
    let table = quote_ident(engine, "voltius_live_wide");
    collect(session, &format!("DROP TABLE IF EXISTS {table}"), EXEC).await;
    let create = format!(
        "CREATE TABLE {table} (big BIGINT NOT NULL, at {at_type} NOT NULL, PRIMARY KEY (big, at))"
    );
    collect(session, &create, EXEC).await;
    let rows: Vec<String> = (0..BROWSED_ROWS)
        .map(|i| {
            format!(
                "({}, '2026-01-01 00:00:{:02}')",
                9_007_199_254_740_993u64 + i as u64 / 2,
                i % 2
            )
        })
        .collect();
    for batch in rows.chunks(200) {
        let sql = format!("INSERT INTO {table} (big, at) VALUES {}", batch.join(", "));
        collect(session, &sql, EXEC).await;
    }
    let schema = table_schema(session, &table).await;
    let req = rows_request(
        browsed(&schema, "voltius_live_wide"),
        &["big", "at"],
        None,
        500,
    );
    let (keys, chunks, keyed) = walk(guarded, ["big", "at"], req.clone()).await;
    assert_eq!((chunks, keyed), (3, true), "{engine:?} wide keyset");
    let mut sorted = keys.clone();
    sorted.sort();
    sorted.dedup();
    assert_eq!(sorted.len(), BROWSED_ROWS, "{engine:?} every wide key once");
    assert_eq!(keys, sorted, "{engine:?} wide key order");
    // As doubles, ...995 and ...997 would equal ...996 too.
    let exact = RowsRequest {
        filter: RowFilter {
            conditions: vec![Condition::Column {
                column: "big".into(),
                op: FilterOp::Eq,
                values: vec!["9007199254740996".into()],
            }],
            where_text: String::new(),
        },
        ..req
    };
    let chunk = guarded.table_rows(&exact).await.unwrap();
    assert_eq!(chunk.rows.len(), 2, "{engine:?} filter on a key past 2^53");
    collect(session, &format!("DROP TABLE {table}"), EXEC).await;
}

async fn check_browse(case: &Case, session: &mut dyn Session) {
    let engine = case.engine;
    let q = |name: &str| quote_ident(engine, name);
    let (text, long) = text_types(engine);
    let (table, keyless, view) = (q(BROWSED), q("voltius_live_keyless"), q("voltius_live_v"));
    let id = q("Order Id");
    for sql in [
        format!("DROP VIEW IF EXISTS {view}"),
        format!("DROP TABLE IF EXISTS {table}"),
        format!("DROP TABLE IF EXISTS {keyless}"),
        format!(
            "CREATE TABLE {table} ({id} INT NOT NULL, line {text} NOT NULL, note {long}, \
             PRIMARY KEY ({id}, line))"
        ),
        format!("CREATE TABLE {keyless} ({id} INT, line {text}, note {long})"),
    ] {
        collect(session, &sql, EXEC).await;
    }
    let rows: Vec<String> = (1..=BROWSED_ROWS / 2)
        .flat_map(|n| ["a", "b"].map(|line| format!("({n}, '{line}', 'n{n}')")))
        .collect();
    for batch in rows.chunks(200) {
        let sql = format!(
            "INSERT INTO {table} ({id}, line, note) VALUES {}",
            batch.join(", ")
        );
        collect(session, &sql, EXEC).await;
    }
    let long_note = format!(
        "UPDATE {table} SET note = '{}' WHERE {id} = 1 AND line = 'a'",
        "x".repeat(5000)
    );
    collect(session, &long_note, EXEC).await;
    collect(
        session,
        &format!("INSERT INTO {keyless} SELECT {id}, line, note FROM {table}"),
        EXEC,
    )
    .await;
    collect(
        session,
        &format!("CREATE VIEW {view} AS SELECT * FROM {table}"),
        EXEC,
    )
    .await;

    let schema = table_schema(session, &table).await;
    let request = |name: &str, key: &[&str], sort: Option<SortKey>| {
        rows_request(browsed(&schema, name), key, sort, 500)
    };
    let mut expected: Vec<String> = (1..=BROWSED_ROWS / 2)
        .flat_map(|n| ["a", "b"].map(|line| format!("{n:08}/{line}")))
        .collect();

    let (keys, chunks, keyed) = walk(session, ORDER_KEY, request(BROWSED, &ORDER_KEY, None)).await;
    assert_eq!((chunks, keyed), (3, true), "{engine:?} keyset");
    assert_eq!(keys, expected, "{engine:?} keyset order");

    let by_note = Some(SortKey {
        column: "note".into(),
        descending: true,
    });
    for (name, key, sort) in [
        (BROWSED, &["Order Id", "line"][..], by_note),
        ("voltius_live_keyless", &[][..], None),
        ("voltius_live_v", &[][..], None),
    ] {
        let (mut keys, chunks, keyed) = walk(session, ORDER_KEY, request(name, key, sort)).await;
        assert_eq!((chunks, keyed), (3, false), "{engine:?} {name} by offset");
        keys.sort();
        expected.sort();
        assert_eq!(keys, expected, "{engine:?} {name} every row once");
    }

    let first = session
        .table_rows(&request(BROWSED, &["Order Id", "line"], None))
        .await
        .unwrap();
    let note = first.columns.iter().position(|c| c.name == "note").unwrap();
    assert!(
        matches!(&first.rows[0][note], Value::TextPreview { len: 5000, .. }),
        "{engine:?} preview"
    );
    let target = EditTarget {
        schema: schema.clone(),
        table: BROWSED.into(),
        primary_key: vec!["Order Id".into(), "line".into()],
    };
    let key = |n: &str, line: &str| values(&[("Order Id", Some(n)), ("line", Some(line))]);
    let whole = session
        .table_values(
            &target,
            "note",
            &[key("1", "a"), key("99999", "z"), key("2", "b")],
        )
        .await
        .unwrap();
    assert!(
        matches!(&whole[0], Some(Value::Text(t)) if t.len() == 5000),
        "{engine:?} whole value"
    );
    assert_eq!(whole[1], None, "{engine:?} missing key");
    assert_eq!(
        whole[2],
        Some(Value::Text("n2".into())),
        "{engine:?} short value"
    );

    let none = RowFilter::default();
    let counted = session
        .table_count(&browsed(&schema, BROWSED), &none, true)
        .await
        .unwrap();
    assert_eq!(counted, Some(BROWSED_ROWS as u64), "{engine:?} exact count");
    let analyze = match engine {
        Engine::Postgres => Some(format!("ANALYZE {table}")),
        Engine::Mysql | Engine::Mariadb => Some(format!("ANALYZE TABLE {table}")),
        _ => None,
    };
    if let Some(sql) = analyze {
        collect(session, &sql, EXEC).await;
    }
    let estimate = session
        .table_count(&browsed(&schema, BROWSED), &none, false)
        .await
        .unwrap();
    match engine {
        Engine::Sqlite => assert_eq!(estimate, None),
        Engine::Mssql => assert_eq!(estimate, Some(BROWSED_ROWS as u64)),
        _ => assert!(
            estimate.is_some_and(|n| n > 0),
            "{engine:?} estimate {estimate:?}"
        ),
    }
    let view_estimate = session
        .table_count(&browsed(&schema, "voltius_live_v"), &none, false)
        .await
        .unwrap();
    assert_eq!(view_estimate, None, "{engine:?} view estimate");

    for sql in [
        format!("DROP VIEW {view}"),
        format!("DROP TABLE {table}"),
        format!("DROP TABLE {keyless}"),
    ] {
        collect(session, &sql, EXEC).await;
    }
}

async fn check_filters_walk_each_matching_row_once(
    case: &Case,
    session: &mut dyn Session,
    guarded: &mut dyn Session,
) {
    let engine = case.engine;
    let (text, _) = text_types(engine);
    let (table, id) = (
        quote_ident(engine, "voltius_live_filtered"),
        quote_ident(engine, "Order Id"),
    );
    collect(session, &format!("DROP TABLE IF EXISTS {table}"), EXEC).await;
    let create = format!(
        "CREATE TABLE {table} (a INT NOT NULL, {id} {text} NOT NULL, PRIMARY KEY (a, {id}))"
    );
    collect(session, &create, EXEC).await;
    let rows: Vec<String> = (1..=6)
        .flat_map(|a| ["x", "y", "z"].map(|line| format!("({a}, '{line}')")))
        .collect();
    let insert = format!("INSERT INTO {table} (a, {id}) VALUES {}", rows.join(", "));
    collect(session, &insert, EXEC).await;
    let schema = table_schema(session, &table).await;
    let key = ["a", "Order Id"];
    let filter = RowFilter {
        conditions: vec![Condition::Column {
            column: "a".into(),
            op: FilterOp::Ge,
            values: vec!["2".into()],
        }],
        where_text: format!("{id} <> 'y'"),
    };
    let req = RowsRequest {
        filter: filter.clone(),
        ..rows_request(browsed(&schema, "voltius_live_filtered"), &key, None, 3)
    };
    let (keys, chunks, keyed) = walk(guarded, key, req.clone()).await;
    let expected: Vec<String> = (2..=6)
        .flat_map(|a| ["x", "z"].map(|line| format!("{a:08}/{line}")))
        .collect();
    assert_eq!(
        keys, expected,
        "{engine:?} filtered rows once, in key order"
    );
    assert_eq!((chunks, keyed), (4, true), "{engine:?} filtered keyset");
    let counted = guarded
        .table_count(&req.table, &filter, true)
        .await
        .unwrap();
    assert_eq!(
        counted,
        Some(expected.len() as u64),
        "{engine:?} filtered count"
    );
    let estimate = guarded
        .table_count(&req.table, &filter, false)
        .await
        .unwrap();
    assert_eq!(estimate, None, "{engine:?} filtered estimate");
    collect(session, &format!("DROP TABLE {table}"), EXEC).await;
}

async fn ids_of(session: &mut dyn Session, req: &RowsRequest) -> Vec<Value> {
    let chunk = session.table_rows(req).await.unwrap();
    let at = chunk.columns.iter().position(|c| c.name == "id").unwrap();
    chunk.rows.iter().map(|r| r[at].clone()).collect()
}

async fn check_mysql_bit_filter(session: &mut dyn Session) {
    let table = "voltius_live_bits";
    collect(session, &format!("DROP TABLE IF EXISTS {table}"), EXEC).await;
    let create = format!("CREATE TABLE {table} (id INT NOT NULL PRIMARY KEY, flag BIT(1))");
    collect(session, &create, EXEC).await;
    let insert = format!("INSERT INTO {table} (id, flag) VALUES (1, b'1'), (2, b'0'), (3, b'1')");
    collect(session, &insert, EXEC).await;
    let schema = table_schema(session, table).await;
    let req = RowsRequest {
        filter: RowFilter {
            conditions: vec![Condition::Column {
                column: "flag".into(),
                op: FilterOp::Eq,
                values: vec!["1".into()],
            }],
            where_text: String::new(),
        },
        ..rows_request(browsed(&schema, table), &["id"], None, 10)
    };
    assert_eq!(ids_of(session, &req).await, [Value::Int(1), Value::Int(3)]);
    collect(session, &format!("DROP TABLE {table}"), EXEC).await;
}

async fn check_search_skips_binary_columns(case: &Case, session: &mut dyn Session) {
    let engine = case.engine;
    let (text, _) = text_types(engine);
    let (binary, world) = match engine {
        Engine::Postgres => ("BYTEA", "decode('776f726c64', 'hex')"),
        Engine::Mssql => ("VARBINARY(20)", "0x776f726c64"),
        Engine::Mysql | Engine::Mariadb => ("VARBINARY(20)", "X'776f726c64'"),
        Engine::Sqlite => ("BLOB", "X'776f726c64'"),
    };
    let table = quote_ident(engine, "voltius_live_search");
    collect(session, &format!("DROP TABLE IF EXISTS {table}"), EXEC).await;
    let create =
        format!("CREATE TABLE {table} (id INT NOT NULL PRIMARY KEY, label {text}, data {binary})");
    collect(session, &create, EXEC).await;
    let insert = format!(
        "INSERT INTO {table} (id, label, data) VALUES (1, 'Hello World', NULL), (2, 'other', {world})"
    );
    collect(session, &insert, EXEC).await;
    let schema = table_schema(session, &table).await;
    let filter = RowFilter {
        conditions: vec![Condition::Search {
            text: "wORLD".into(),
        }],
        where_text: String::new(),
    };
    let req = RowsRequest {
        filter: filter.clone(),
        ..rows_request(browsed(&schema, "voltius_live_search"), &["id"], None, 10)
    };
    assert_eq!(
        ids_of(session, &req).await,
        [Value::Int(1)],
        "{engine:?} search"
    );
    let counted = session
        .table_count(&req.table, &filter, true)
        .await
        .unwrap();
    assert_eq!(counted, Some(1), "{engine:?} search count");
    collect(session, &format!("DROP TABLE {table}"), EXEC).await;
}

async fn check_read_only_refuses_pg_terminate_backend_in_where(
    session: &mut dyn Session,
    guarded: &mut dyn Session,
) {
    let schema = table_schema(session, "voltius_live_t").await;
    let base = rows_request(browsed(&schema, "voltius_live_t"), &["id"], None, 10);
    for where_text in [
        "pg_terminate_backend(1) IS NOT NULL",
        "set_config('voltius.x', 'b', false) = 'b'",
    ] {
        let filter = RowFilter {
            conditions: Vec::new(),
            where_text: where_text.into(),
        };
        let req = RowsRequest {
            filter: filter.clone(),
            ..base.clone()
        };
        let rows = guarded.table_rows(&req).await.unwrap_err();
        assert_eq!(rows.kind, DbErrorKind::ReadOnly, "{where_text}");
        let count = guarded.table_count(&req.table, &filter, true).await;
        assert_eq!(
            count.unwrap_err().kind,
            DbErrorKind::ReadOnly,
            "{where_text}"
        );
    }
}

const AUTO: ExecOptions = ExecOptions {
    origin: Origin::User { manual: false },
    ..EXEC
};
const MANUAL: ExecOptions = ExecOptions {
    origin: Origin::User { manual: true },
    ..EXEC
};

fn opened(statements: u32) -> TxState {
    TxState {
        open: true,
        statements,
        failed: false,
    }
}

async fn ended(session: &mut dyn Session, commit: bool) {
    let state = session.end_transaction(commit).await.unwrap();
    assert_eq!(state, TxState::default());
}

async fn check_manual_transaction(case: &Case, session: &mut dyn Session) {
    let table = format!("voltius_live_tx_{:?}", case.engine).to_lowercase();
    collect(session, &format!("DROP TABLE IF EXISTS {table}"), EXEC).await;
    let create = format!("CREATE TABLE {table} (id INT PRIMARY KEY)");
    collect(session, &create, EXEC).await;
    let insert = |id: i32| format!("INSERT INTO {table} (id) VALUES ({id})");
    // SQL Server's locking read would wait on the other session's uncommitted row.
    let hint = if case.engine == Engine::Mssql {
        " WITH (READPAST)"
    } else {
        ""
    };
    let count = format!("SELECT COUNT(*) FROM {table}{hint}");
    let mut other = open_with(case, None, None).await;
    collect(session, &insert(1), MANUAL).await;
    assert_eq!(session.transaction(), opened(1));
    assert_eq!(first_cell(other.as_mut(), &count).await, Value::Int(0));
    ended(session, true).await;
    assert_eq!(first_cell(other.as_mut(), &count).await, Value::Int(1));

    collect(session, &insert(2), MANUAL).await;
    ended(session, false).await;
    assert_eq!(first_cell(session, &count).await, Value::Int(1));

    collect(session, case.begin, AUTO).await;
    assert_eq!(session.transaction(), opened(0));
    ended(session, true).await;

    match case.engine {
        Engine::Postgres => {
            collect(session, &insert(3), MANUAL).await;
            let mut sink = Collected::default();
            let failed = session.execute("SELECT 1/0", &MANUAL, &mut sink).await;
            assert!(failed.is_err());
            let schema = table_schema(session, &table).await;
            let req = rows_request(browsed(&schema, &table), &["id"], None, 10);
            let chunk = session.table_rows(&req).await.unwrap();
            assert_eq!(chunk.rows.len(), 2);
            assert_eq!(session.transaction(), opened(1));
            ended(session, false).await;

            collect(session, &insert(4), MANUAL).await;
            let broken = session.execute("RELEASE SAVEPOINT voltius_missing", &MANUAL, &mut sink);
            assert!(broken.await.is_err());
            assert!(session.transaction().failed, "{:?}", session.transaction());
            let refused = session.end_transaction(true).await.unwrap_err();
            assert!(
                refused.message.contains("nothing was committed"),
                "{refused:?}"
            );
            assert_eq!(session.transaction(), TxState::default());
            assert_eq!(first_cell(other.as_mut(), &count).await, Value::Int(1));
        }
        Engine::Mysql | Engine::Mariadb => {
            collect(session, &insert(3), MANUAL).await;
            let implicit = format!("{table}_implicit");
            let create = format!("CREATE TABLE {implicit} (id INT)");
            collect(session, &create, MANUAL).await;
            assert!(!session.transaction().open, "DDL did not commit");
            collect(session, &format!("DROP TABLE {implicit}"), EXEC).await;
        }
        _ => {}
    }
    other.close().await;
    collect(session, &format!("DROP TABLE {table}"), EXEC).await;
}

async fn poll_activity(
    monitor: &mut dyn Session,
    what: &str,
    done: impl Fn(&ServerActivity) -> bool,
) -> ServerActivity {
    let mut last = ServerActivity::default();
    for _ in 0..80 {
        last = monitor.server_activity().await.expect("server activity");
        if done(&last) {
            return last;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    panic!("{what} never showed: {last:?}");
}

async fn watch(
    monitor: &mut dyn Session,
    id: i64,
    ready: impl Fn(&ServerSession) -> bool,
) -> (ServerActivity, ServerSession) {
    let matching = |s: &ServerSession| s.id == id && ready(s);
    let what = format!("session {id}");
    let activity = poll_activity(monitor, &what, |a| a.sessions.iter().any(matching)).await;
    let at = activity.sessions.iter().position(matching).unwrap();
    let seen = activity.sessions[at].clone();
    (activity, seen)
}

fn end_target(seen: &ServerSession) -> EndTarget {
    EndTarget {
        id: seen.id,
        started: seen.started.clone(),
        user: seen.user.clone(),
        host: seen.client.clone(),
    }
}

fn bare_target(id: i64) -> EndTarget {
    EndTarget {
        id,
        started: None,
        user: None,
        host: None,
    }
}

fn current_ids(activity: &ServerActivity) -> Vec<i64> {
    let current = activity.sessions.iter().filter(|s| s.current);
    current.map(|s| s.id).collect()
}

async fn ended_while_sleeping(
    case: &Case,
    busy: &mut dyn Session,
    monitor: &mut dyn Session,
    modes: &[EndMode],
    named: bool,
) -> (Result<Collected, DbError>, Vec<EndOutcome>) {
    let id = busy.backend_id().expect("busy backend id");
    let monitor_id = monitor.backend_id().expect("monitor backend id");
    let mut sink = Collected::default();
    let sleeping = tokio::time::timeout(
        Duration::from_secs(30),
        busy.execute(case.sleep, &EXEC, &mut sink),
    );
    let ending = async {
        let running = |s: &ServerSession| s.running_ms.is_some_and(|ms| ms >= 1000);
        let (activity, seen) = watch(monitor, id, running).await;
        assert_eq!(seen.state, SessionState::Active, "{seen:?}");
        let query = seen.query.as_deref().unwrap_or_default();
        assert!(query.contains(case.sleep), "{seen:?}");
        assert!(seen.running_ms.is_some_and(|ms| ms < 60_000), "{seen:?}");
        assert_eq!(current_ids(&activity), [monitor_id]);
        if named {
            assert_eq!(seen.application.as_deref(), Some("Voltius"), "{seen:?}");
        }
        let stale = EndTarget {
            started: Some("1999-01-01T00:00:00.000Z".into()),
            user: Some("voltius_nobody".into()),
            ..end_target(&seen)
        };
        let refused = monitor.end_session(&stale, EndMode::Terminate).await;
        assert_eq!(refused.unwrap(), EndOutcome::AlreadyEnded);
        let mut outcomes = Vec::new();
        for &mode in modes {
            outcomes.push(monitor.end_session(&end_target(&seen), mode).await.unwrap());
        }
        outcomes
    };
    let (slept, outcomes) = tokio::join!(sleeping, ending);
    let slept = slept.expect("ending the session did not stop its sleep");
    (slept.map(|_| sink), outcomes)
}

// MySQL keeps connect attributes in performance_schema, and mysql_async drops them over TLS.
async fn names_application(case: &Case, opts: &ConnectOptions, monitor: &mut dyn Session) -> bool {
    if !is_mysql(case.engine) {
        return true;
    }
    let schema = first_cell(monitor, "SELECT @@performance_schema").await;
    opts.tls.mode == TlsMode::Disable && schema == Value::Int(1)
}

// A killed MySQL SLEEP() returns 1 instead of failing.
fn assert_sleep_stopped(case: &Case, slept: Result<Collected, DbError>, kind: Option<DbErrorKind>) {
    match slept {
        Err(e) => assert!(kind.is_none_or(|kind| e.kind == kind), "{e:?}"),
        Ok(sink) => {
            assert!(is_mysql(case.engine), "the sleep ran to its end");
            assert_eq!(sink.into_first_rows()[0][0], Value::Int(1));
        }
    }
}

async fn check_monitor_ends(case: &Case, opts: &ConnectOptions, monitor: &mut dyn Session) {
    let mssql = case.engine == Engine::Mssql;
    let named = names_application(case, opts, monitor).await;
    let mut busy = open(opts, false).await;
    let cancel: &[EndMode] = if mssql {
        &[EndMode::Cancel, EndMode::Terminate]
    } else {
        &[EndMode::Cancel]
    };
    let (slept, outcomes) = ended_while_sleeping(case, busy.as_mut(), monitor, cancel, named).await;
    if mssql {
        assert_eq!(outcomes, [EndOutcome::NotSupported, EndOutcome::Done]);
        assert_sleep_stopped(case, slept, None);
        busy.close().await;
        busy = open(opts, false).await;
    } else {
        assert_eq!(outcomes, [EndOutcome::Done]);
        assert_sleep_stopped(case, slept, Some(DbErrorKind::Cancelled));
        collect(busy.as_mut(), "SELECT 1", EXEC).await;
    }

    let terminate = [EndMode::Terminate];
    let (slept, outcomes) =
        ended_while_sleeping(case, busy.as_mut(), monitor, &terminate, named).await;
    assert_eq!(outcomes, [EndOutcome::Done]);
    assert_sleep_stopped(case, slept, None);
    let after = busy
        .execute("SELECT 1", &EXEC, &mut Collected::default())
        .await;
    assert!(after.is_err(), "the ended session still runs queries");
    let id = busy.backend_id().unwrap();
    poll_activity(monitor, "the ended session's exit", |a| {
        a.sessions.iter().all(|s| s.id != id)
    })
    .await;
    let ended = monitor
        .end_session(&bare_target(id), EndMode::Terminate)
        .await;
    assert_eq!(ended.unwrap(), EndOutcome::AlreadyEnded);
    busy.close().await;
}

async fn check_monitor_locks(case: &Case, opts: &ConnectOptions, monitor: &mut dyn Session) {
    let mut holder = open(opts, false).await;
    let mut waiter = open(opts, false).await;
    let holder_id = holder.backend_id().unwrap();
    let waiter_id = waiter.backend_id().unwrap();
    attempt(holder.as_mut(), "DROP TABLE voltius_monitor_t").await;
    let create = "CREATE TABLE voltius_monitor_t (id INT PRIMARY KEY, n INT)";
    collect(holder.as_mut(), create, EXEC).await;
    let insert = "INSERT INTO voltius_monitor_t (id, n) VALUES (1, 0)";
    collect(holder.as_mut(), insert, EXEC).await;
    collect(holder.as_mut(), case.begin, EXEC).await;
    let update = "UPDATE voltius_monitor_t SET n = 1 WHERE id = 1";
    collect(holder.as_mut(), update, EXEC).await;

    let open_for = |s: &ServerSession| s.transaction_ms.is_some_and(|ms| ms >= 1000);
    let (_, idle) = watch(monitor, holder_id, open_for).await;
    assert_eq!(idle.state, SessionState::IdleInTransaction, "{idle:?}");
    assert_eq!(idle.running_ms, None, "{idle:?}");

    let mut sink = Collected::default();
    let blocked_update = "UPDATE voltius_monitor_t SET n = 2 WHERE id = 1";
    let waiting = tokio::time::timeout(
        Duration::from_secs(30),
        waiter.execute(blocked_update, &EXEC, &mut sink),
    );
    let watching = async {
        let blocked = |s: &ServerSession| s.blocked_by.contains(&holder_id);
        let (activity, seen) = watch(monitor, waiter_id, blocked).await;
        assert_eq!(seen.state, SessionState::Waiting, "{seen:?}");
        let locks = &activity.locks;
        let mut waits = locks
            .iter()
            .filter(|l| l.session == waiter_id && !l.granted);
        assert!(
            waits.any(|l| l.blocked_by.contains(&holder_id)),
            "{locks:?}"
        );
        let held = locks.iter().any(|l| l.session == holder_id && l.granted);
        assert!(held, "{locks:?}");
        collect(holder.as_mut(), "ROLLBACK", EXEC).await;
    };
    let (updated, ()) = tokio::join!(waiting, watching);
    updated.expect("the waiter stayed blocked").expect("update");
    collect(holder.as_mut(), "DROP TABLE voltius_monitor_t", EXEC).await;
    holder.close().await;
    waiter.close().await;
}

const MONITOR_LIMITED: &str = "voltius_monitor_limited";

// Whether `$attempt` came true within ten seconds of trying again.
macro_rules! retrying {
    ($attempt:expr) => {{
        let mut done = false;
        for _ in 0..40 {
            if $attempt {
                done = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        done
    }};
}

async fn kept_trying(session: &mut dyn Session, sql: &str) -> bool {
    retrying!(session
        .execute(sql, &EXEC, &mut Collected::default())
        .await
        .is_ok())
}

async fn retried(session: &mut dyn Session, sql: &str) {
    assert!(kept_trying(session, sql).await, "{sql} kept failing");
}

async fn check_monitor_limited(case: &Case, admin: &mut dyn Session) {
    let user = MONITOR_LIMITED;
    let (create, remove) = match case.engine {
        Engine::Postgres => (
            vec![format!(
                "CREATE ROLE {user} LOGIN PASSWORD '{LIMITED_PASSWORD}'"
            )],
            format!("DROP ROLE {user}"),
        ),
        Engine::Mysql | Engine::Mariadb => (
            vec![
                format!("CREATE USER '{user}'@'%' IDENTIFIED BY '{LIMITED_PASSWORD}'"),
                format!("GRANT SELECT ON voltius.* TO '{user}'@'%'"),
            ],
            format!("DROP USER '{user}'@'%'"),
        ),
        Engine::Mssql => (
            vec![format!(
                "CREATE LOGIN {user} WITH PASSWORD = '{LIMITED_PASSWORD}', CHECK_POLICY = OFF"
            )],
            format!("DROP LOGIN {user}"),
        ),
        Engine::Sqlite => return,
    };
    attempt(admin, &remove).await;
    for sql in &create {
        collect(admin, sql, EXEC).await;
    }
    let admin_id = admin.backend_id().unwrap();
    let mut limited = open_with(case, Some(user), None).await;
    let own = limited.backend_id().unwrap();
    let activity = limited.server_activity().await.unwrap();
    assert_eq!(current_ids(&activity), [own]);
    let notes = &activity.notes;
    if case.engine == Engine::Postgres {
        assert!(notes.contains(&ActivityNote::QueryTextHidden), "{notes:?}");
        let other = activity.sessions.iter().find(|s| s.id == admin_id);
        let other = other.expect("admin listed");
        assert_eq!(other.state, SessionState::Other, "{other:?}");
        assert_eq!(
            (other.query.as_deref(), other.started.as_deref()),
            (None, None)
        );
        assert_eq!(other.user.as_deref(), Some("postgres"), "{other:?}");
    } else {
        let privilege = if case.engine == Engine::Mssql {
            "VIEW SERVER STATE"
        } else {
            "PROCESS"
        };
        let note = ActivityNote::OnlyOwnSessions {
            privilege: privilege.into(),
        };
        assert!(notes.contains(&note), "{notes:?}");
        let mut users = activity.sessions.iter().map(|s| s.user.as_deref());
        assert!(users.all(|u| u == Some(user)), "{activity:?}");
    }
    limited.close().await;
    retried(admin, &remove).await;
}

async fn check_monitor(case: &Case, opts: &ConnectOptions) {
    let mut monitor = open(opts, false).await;
    let monitor_id = monitor.backend_id().expect("monitor backend id");
    let itself = bare_target(monitor_id);
    let refused = monitor.end_session(&itself, EndMode::Cancel).await;
    assert!(refused.is_err(), "a session ended itself");

    check_monitor_ends(case, opts, monitor.as_mut()).await;
    check_monitor_locks(case, opts, monitor.as_mut()).await;
    check_monitor_limited(case, monitor.as_mut()).await;

    let mut read_only = opts.clone();
    read_only.read_only = true;
    let mut guarded = open(&read_only, false).await;
    let activity = guarded.server_activity().await.unwrap();
    assert_eq!(current_ids(&activity), [guarded.backend_id().unwrap()]);
    assert!(activity.sessions.iter().any(|s| s.id == monitor_id));
    for mode in [EndMode::Cancel, EndMode::Terminate] {
        let refused = guarded.end_session(&itself, mode).await.unwrap_err();
        assert_eq!(refused.kind, DbErrorKind::ReadOnly);
    }
    guarded.close().await;
    monitor.close().await;
}
// The copy test creates and drops tables in every engine's database, so it runs alone.
static SHARED_DATABASES: tokio::sync::RwLock<()> = tokio::sync::RwLock::const_new(());

const USER: &str = "voltius_u_user";
const ROLE: &str = "voltius_u_role";
const HOSTILE: &str = "voltius_u_a\"b'c]d`x@h é";
const ATOMIC: &str = "voltius_u_atomic";
const MAPPED: &str = "voltius_u_mapped";
const LOGIN: &str = "voltius_u_login";
const FIRST_PASSWORD: &str = "Volt'ius-u-1";
const SECOND_PASSWORD: &str = "Volt'ius-u-2";

struct UserFixtures {
    setup: &'static [&'static str],
    teardown: &'static [&'static str],
    table: GrantObject,
    column: GrantObject,
    container: GrantObject,
    container_privilege: &'static str,
    routine: GrantObject,
}

fn grant_object(
    kind: GrantObjectKind,
    schema: Option<&str>,
    name: Option<&str>,
    detail: Option<&str>,
) -> GrantObject {
    GrantObject {
        kind,
        schema: schema.map(Into::into),
        name: name.map(Into::into),
        detail: detail.map(Into::into),
    }
}

fn user_fixtures(engine: Engine) -> UserFixtures {
    use GrantObjectKind as K;
    let (schema, table) = match engine {
        Engine::Mysql | Engine::Mariadb => ("voltius", "voltius_u_t"),
        _ => ("voltius_u_s", "t"),
    };
    let table_object = grant_object(K::Table, Some(schema), Some(table), None);
    let column = grant_object(K::Column, Some(schema), Some(table), Some("note"));
    match engine {
        Engine::Postgres => UserFixtures {
            setup: &[
                "CREATE SCHEMA voltius_u_s",
                "CREATE TABLE voltius_u_s.t (id int, note text)",
                "CREATE FUNCTION voltius_u_s.f(a integer, b text) RETURNS integer \
                 LANGUAGE sql AS 'SELECT 1'",
            ],
            teardown: &["DROP SCHEMA IF EXISTS voltius_u_s CASCADE"],
            container: grant_object(K::Schema, Some(schema), None, None),
            container_privilege: "USAGE",
            routine: grant_object(
                K::Function,
                Some(schema),
                Some("f"),
                Some("a integer, b text"),
            ),
            table: table_object,
            column,
        },
        Engine::Mysql | Engine::Mariadb => UserFixtures {
            setup: &[
                "CREATE TABLE voltius_u_t (id INT, note TEXT)",
                "CREATE PROCEDURE voltius_u_p() SELECT 1",
            ],
            teardown: &[
                "DROP TABLE IF EXISTS voltius_u_t",
                "DROP PROCEDURE IF EXISTS voltius_u_p",
            ],
            container: grant_object(K::Database, None, Some(schema), None),
            container_privilege: "INSERT",
            routine: grant_object(K::Procedure, Some(schema), Some("voltius_u_p"), None),
            table: table_object,
            column,
        },
        _ => UserFixtures {
            setup: &[
                "CREATE SCHEMA voltius_u_s",
                "CREATE TABLE voltius_u_s.t (id INT, note NVARCHAR(20))",
                "CREATE PROCEDURE voltius_u_s.p AS SELECT 1",
            ],
            teardown: &[
                "DROP PROCEDURE IF EXISTS voltius_u_s.p",
                "DROP TABLE IF EXISTS voltius_u_s.t",
                "DROP SCHEMA IF EXISTS voltius_u_s",
            ],
            container: grant_object(K::Schema, Some(schema), None, None),
            container_privilege: "SELECT",
            routine: grant_object(K::Procedure, Some(schema), Some("p"), None),
            table: table_object,
            column,
        },
    }
}

fn user_id(engine: Engine, name: &str) -> PrincipalId {
    PrincipalId {
        name: name.into(),
        host: is_mysql(engine).then(|| "%".to_owned()),
    }
}

fn role_id(engine: Engine) -> PrincipalId {
    PrincipalId {
        name: ROLE.into(),
        host: (engine == Engine::Mysql).then(|| "%".to_owned()),
    }
}

fn create_account(name: &str, role: bool, login: bool, password: Option<&str>) -> PrincipalChange {
    PrincipalChange::Create {
        name: name.into(),
        host: None,
        role,
        login,
        password: password.map(Into::into),
        for_login: None,
    }
}

fn granting(
    id: &PrincipalId,
    object: &GrantObject,
    privilege: &str,
    option: bool,
) -> PrincipalChange {
    PrincipalChange::Grant {
        id: id.clone(),
        object: object.clone(),
        privileges: vec![privilege.into()],
        grant_option: option,
    }
}

fn revoking(id: &PrincipalId, object: &GrantObject, privilege: &str) -> PrincipalChange {
    PrincipalChange::Revoke {
        id: id.clone(),
        principal: PrincipalKind::User,
        object: object.clone(),
        privileges: vec![privilege.into()],
    }
}

fn new_password(id: &PrincipalId, principal: PrincipalKind, password: &str) -> PrincipalChange {
    PrincipalChange::Password {
        id: id.clone(),
        principal,
        password: password.into(),
    }
}

fn membership(id: &PrincipalId, role: &PrincipalId, add: bool) -> PrincipalChange {
    PrincipalChange::Membership {
        id: id.clone(),
        role: role.clone(),
        add,
    }
}

fn login_state(id: &PrincipalId, principal: PrincipalKind, enabled: bool) -> PrincipalChange {
    PrincipalChange::SetLogin {
        id: id.clone(),
        principal,
        enabled,
    }
}

async fn apply_principal(session: &mut dyn Session, change: &PrincipalChange) {
    if let Err(e) = session.change_principal(change).await {
        let preview = session.principal_statements(change).await;
        panic!("{preview:?} failed: {e:?}");
    }
}

async fn retried_change(session: &mut dyn Session, change: &PrincipalChange) {
    if !retrying!(session.change_principal(change).await.is_ok()) {
        apply_principal(session, change).await;
    }
}

async fn find_principal(session: &mut dyn Session, id: &PrincipalId) -> Option<Principal> {
    let listed = session.principals().await.unwrap().principals;
    listed.into_iter().find(|p| &p.id == id)
}

async fn principal_of(session: &mut dyn Session, id: &PrincipalId) -> Principal {
    let found = find_principal(session, id).await;
    found.unwrap_or_else(|| panic!("{id:?} is not listed"))
}

fn as_user(opts: &ConnectOptions, name: &str, password: &str) -> ConnectOptions {
    let mut opts = opts.clone();
    opts.username = name.into();
    opts.password = Some(password.into());
    if is_mysql(opts.engine) {
        opts.database = None;
    }
    opts
}

async fn try_open(opts: &ConnectOptions) -> Result<Box<dyn Session>, DbError> {
    connect(opts.clone(), Transport::Tcp).await
}

// Dropping a SQL Server user keeps its login, listed on its own until dropped in turn.
async fn drop_account(admin: &mut dyn Session, id: &PrincipalId, login: Option<&PrincipalId>) {
    let drop = |listed: Principal| PrincipalChange::Drop {
        id: listed.id,
        principal: listed.kind,
    };
    let account = principal_of(admin, id).await;
    apply_principal(admin, &drop(account)).await;
    if let Some(login) = login {
        let listed = principal_of(admin, login).await;
        assert_eq!(listed.kind, PrincipalKind::Login);
        retried_change(admin, &drop(listed)).await;
    }
    for gone in std::iter::once(id).chain(login) {
        let left = find_principal(admin, gone).await;
        assert!(left.is_none(), "{left:?} is still listed");
    }
}

async fn drop_user_fixtures(engine: Engine, admin: &mut dyn Session) {
    let names = [USER, HOSTILE, ATOMIC, MAPPED, ROLE];
    let quoted = names.map(|name| quote_ident(engine, name));
    let literal = |name: &str| sql_literal(engine, &Value::Text(name.into()));
    let role = &quoted[4];
    let mut statements = Vec::new();
    match engine {
        Engine::Postgres => {
            for name in &quoted {
                statements.push(format!("DROP OWNED BY {name}"));
                statements.push(format!("DROP ROLE IF EXISTS {name}"));
            }
        }
        Engine::Mysql | Engine::Mariadb => {
            for name in names {
                statements.push(format!("DROP USER IF EXISTS {}@'%'", literal(name)));
            }
            statements.push(format!("DROP ROLE IF EXISTS {role}"));
        }
        _ => {
            for name in &quoted {
                statements.push(format!("DROP USER IF EXISTS {name}"));
            }
            for role in [role, &quote_ident(engine, LOGIN)] {
                statements.push(format!("DROP ROLE IF EXISTS {role}"));
            }
        }
    }
    for sql in statements {
        attempt(admin, &sql).await;
    }
    if engine == Engine::Mssql {
        for name in [USER, HOSTILE, ATOMIC, LOGIN] {
            let quoted = quote_ident(engine, name);
            let drop = format!(
                "IF SUSER_ID({}) IS NOT NULL DROP LOGIN {quoted}",
                literal(name)
            );
            kept_trying(admin, &drop).await;
        }
    }
    for sql in user_fixtures(engine).teardown {
        attempt(admin, sql).await;
    }
}

async fn check_limited_view(engine: Engine, session: &mut dyn Session, user: &PrincipalId) {
    let overview = session.principals().await.unwrap();
    let me = overview.principals.iter().find(|p| &p.id == user);
    assert!(me.is_some_and(|p| p.current), "{overview:?}");
    let note = match engine {
        Engine::Mysql | Engine::Mariadb => Some(UsersNote::AccountsFromGrants),
        Engine::Mssql => Some(UsersNote::LoginsLimited),
        _ => None,
    };
    if let Some(note) = note {
        assert!(overview.notes.contains(&note), "{:?}", overview.notes);
    }
    session
        .principal_grants(user, PrincipalKind::User)
        .await
        .unwrap();
}

const MSSQL_SERVER_GRANT: &str = "VIEW SERVER STATE";

fn on_fixtures(engine: Engine, fixtures: &UserFixtures, grant: &Grant) -> bool {
    let ours = [
        &fixtures.table,
        &fixtures.column,
        &fixtures.container,
        &fixtures.routine,
    ];
    let server_wide = grant.object.kind == GrantObjectKind::Server
        && (is_mysql(engine) || grant.privilege == MSSQL_SERVER_GRANT);
    ours.contains(&&grant.object) || server_wide
}

async fn fixture_grants(
    engine: Engine,
    session: &mut dyn Session,
    fixtures: &UserFixtures,
    id: &PrincipalId,
) -> Vec<Grant> {
    let grants = session
        .principal_grants(id, PrincipalKind::User)
        .await
        .unwrap();
    let ours = grants
        .into_iter()
        .filter(|g| on_fixtures(engine, fixtures, g));
    ours.collect()
}

fn listed_grant(object: &GrantObject, privilege: &str, state: GrantState) -> Grant {
    Grant {
        object: object.clone(),
        privilege: privilege.into(),
        state,
    }
}

async fn check_grants(
    engine: Engine,
    admin: &mut dyn Session,
    fixtures: &UserFixtures,
    user: &PrincipalId,
) {
    let option = !is_mysql(engine);
    let (table, privilege) = (&fixtures.table, fixtures.container_privilege);
    apply_principal(admin, &granting(user, table, "SELECT", option)).await;
    apply_principal(admin, &granting(user, &fixtures.column, "UPDATE", false)).await;
    apply_principal(
        admin,
        &granting(user, &fixtures.container, privilege, false),
    )
    .await;
    apply_principal(admin, &granting(user, &fixtures.routine, "EXECUTE", false)).await;
    let selected = if option {
        GrantState::WithGrantOption
    } else {
        GrantState::Granted
    };
    let mut expected = vec![
        listed_grant(table, "SELECT", selected),
        listed_grant(&fixtures.column, "UPDATE", GrantState::Granted),
        listed_grant(&fixtures.container, privilege, GrantState::Granted),
        listed_grant(&fixtures.routine, "EXECUTE", GrantState::Granted),
    ];
    let quoted = quote_ident(engine, &user.name);
    let server = grant_object(GrantObjectKind::Server, None, None, None);
    if engine == Engine::Mssql {
        let deny = format!("DENY DELETE ON OBJECT::voltius_u_s.t TO {quoted}");
        collect(admin, &deny, EXEC).await;
        expected.push(listed_grant(table, "DELETE", GrantState::Denied));
        let widen = format!("GRANT {MSSQL_SERVER_GRANT} TO {quoted}");
        let widen = sql_literal(engine, &Value::Text(widen));
        let in_master = format!("EXEC master.sys.sp_executesql {widen}");
        collect(admin, &in_master, EXEC).await;
        let state = listed_grant(&server, MSSQL_SERVER_GRANT, GrantState::Granted);
        expected.push(state);
    } else if is_mysql(engine) {
        let account = sql_literal(engine, &Value::Text(user.name.clone()));
        collect(
            admin,
            &format!("GRANT PROCESS ON *.* TO {account}@'%'"),
            EXEC,
        )
        .await;
        expected.push(listed_grant(&server, "PROCESS", GrantState::Granted));
    }
    let listed = fixture_grants(engine, admin, fixtures, user).await;
    for grant in &expected {
        assert!(listed.contains(grant), "{grant:?} is not in {listed:?}");
    }
    for grant in &listed {
        apply_principal(admin, &revoking(user, &grant.object, &grant.privilege)).await;
    }
    let left = fixture_grants(engine, admin, fixtures, user).await;
    assert!(left.is_empty(), "revoking left {left:?}");
}

async fn refusal_of(admin: &mut dyn Session, change: &PrincipalChange) -> String {
    let refused = admin.change_principal(change).await.unwrap_err();
    assert_eq!(refused.kind, DbErrorKind::Other, "{refused:?}");
    refused.message
}

async fn check_role_guards(
    engine: Engine,
    admin: &mut dyn Session,
    user: &PrincipalId,
    role: &PrincipalId,
) {
    let into_user = membership(role, user, true);
    if matches!(engine, Engine::Mariadb | Engine::Mssql) {
        let refused = refusal_of(admin, &into_user).await;
        assert_eq!(refused, "Only a role can have members");
    } else {
        apply_principal(admin, &into_user).await;
        assert!(principal_of(admin, role).await.member_of.contains(user));
        apply_principal(admin, &membership(role, user, false)).await;
        assert!(!principal_of(admin, role).await.member_of.contains(user));
    }
    let expected = match engine {
        Engine::Postgres => return,
        Engine::Mssql => "This user has no login",
        _ => "A role has no password",
    };
    let password = refusal_of(
        admin,
        &new_password(role, PrincipalKind::Role, SECOND_PASSWORD),
    )
    .await;
    assert_eq!(password, expected);
    if is_mysql(engine) {
        let unlock = refusal_of(admin, &login_state(role, PrincipalKind::Role, true)).await;
        assert_eq!(unlock, "A role can't log in");
        assert!(!principal_of(admin, role).await.can_login);
    }
}

// A login with no user here, beside a same-named role: its grants and its drop leave the role be.
async fn check_login_beside_role(admin: &mut dyn Session) {
    let engine = Engine::Mssql;
    let id = user_id(engine, LOGIN);
    let quoted = quote_ident(engine, LOGIN);
    let password = sql_literal(engine, &Value::Text(FIRST_PASSWORD.into()));
    for sql in [
        format!("CREATE LOGIN {quoted} WITH PASSWORD = {password}"),
        format!("CREATE ROLE {quoted}"),
        format!("GRANT SELECT ON OBJECT::voltius_u_s.t TO {quoted}"),
    ] {
        collect(admin, &sql, EXEC).await;
    }
    let login = PrincipalKind::Login;
    let grants = admin.principal_grants(&id, login).await.unwrap();
    let server_only = grants
        .iter()
        .all(|g| g.object.kind == GrantObjectKind::Server);
    assert!(server_only, "{grants:?}");
    apply_principal(admin, &new_password(&id, login, SECOND_PASSWORD)).await;
    let drop = |principal| PrincipalChange::Drop {
        id: id.clone(),
        principal,
    };
    retried_change(admin, &drop(PrincipalKind::Login)).await;
    let name = sql_literal(engine, &Value::Text(LOGIN.into()));
    let logins = format!("SELECT COUNT(*) FROM sys.server_principals WHERE name = {name}");
    assert_eq!(first_cell(admin, &logins).await, Value::Int(0));
    assert_eq!(principal_of(admin, &id).await.kind, PrincipalKind::Role);
    apply_principal(admin, &drop(PrincipalKind::Role)).await;
}

async fn check_mapped_login(opts: &ConnectOptions, admin: &mut dyn Session) {
    let engine = Engine::Mssql;
    let password = sql_literal(engine, &Value::Text(FIRST_PASSWORD.into()));
    let login = quote_ident(engine, LOGIN);
    let create_login = format!("CREATE LOGIN {login} WITH PASSWORD = {password}");
    collect(admin, &create_login, EXEC).await;
    let mut mapped_user = create_account(MAPPED, false, true, None);
    if let PrincipalChange::Create { for_login, .. } = &mut mapped_user {
        *for_login = Some(LOGIN.into());
    }
    apply_principal(admin, &mapped_user).await;
    let mapped = user_id(engine, MAPPED);
    assert!(principal_of(admin, &mapped).await.can_login);
    apply_principal(admin, &login_state(&mapped, PrincipalKind::User, false)).await;
    assert!(!principal_of(admin, &mapped).await.can_login);
    let disabled = try_open(&as_user(opts, LOGIN, FIRST_PASSWORD)).await;
    assert!(disabled.is_err(), "a disabled mapped login connected");
    apply_principal(admin, &login_state(&mapped, PrincipalKind::User, true)).await;
    apply_principal(
        admin,
        &new_password(&mapped, PrincipalKind::User, SECOND_PASSWORD),
    )
    .await;
    let reopened = try_open(&as_user(opts, LOGIN, SECOND_PASSWORD)).await;
    reopened
        .expect("the mapped login's new password")
        .close()
        .await;
    drop_account(admin, &mapped, Some(&user_id(engine, LOGIN))).await;
}

async fn check_failed_change_leaves_session_idle(engine: Engine, admin: &mut dyn Session) {
    let atomic = user_id(engine, ATOMIC);
    let failing = match engine {
        Engine::Mssql => {
            apply_principal(admin, &create_account(ATOMIC, false, false, None)).await;
            create_account(ATOMIC, false, true, Some(FIRST_PASSWORD))
        }
        _ => membership(&atomic, &user_id(engine, "voltius_u_missing"), true),
    };
    let statements = admin.principal_statements(&failing).await.unwrap();
    assert!(
        admin.change_principal(&failing).await.is_err(),
        "{statements:?}"
    );
    assert_eq!(admin.transaction(), TxState::default());
    if engine == Engine::Mssql {
        assert_eq!(statements.len(), 2, "{statements:?}");
        let logins = "SELECT COUNT(*) FROM sys.server_principals WHERE name = 'voltius_u_atomic'";
        assert_eq!(first_cell(admin, logins).await, Value::Int(0));
        drop_account(admin, &atomic, None).await;
    } else {
        assert_eq!(rows(admin, "SELECT 1").await.len(), 1);
    }
}

async fn users_round_trip(engine: Engine, opts: &ConnectOptions, admin: &mut dyn Session) {
    let fixtures = user_fixtures(engine);
    for sql in fixtures.setup {
        collect(admin, sql, EXEC).await;
    }
    let overview = admin.principals().await.unwrap();
    assert!(overview.notes.is_empty(), "{:?}", overview.notes);
    assert!(!overview.grantable.is_empty());
    assert!(
        overview.principals.iter().any(|p| p.current),
        "{overview:?}"
    );

    let user = user_id(engine, USER);
    apply_principal(
        admin,
        &create_account(USER, false, true, Some(FIRST_PASSWORD)),
    )
    .await;
    let listed = principal_of(admin, &user).await;
    assert_eq!(
        (listed.kind, listed.can_login),
        (PrincipalKind::User, true),
        "{listed:?}"
    );
    let mut connected = try_open(&as_user(opts, USER, FIRST_PASSWORD))
        .await
        .expect("new user");
    check_limited_view(engine, connected.as_mut(), &user).await;
    connected.close().await;

    apply_principal(
        admin,
        &new_password(&user, PrincipalKind::User, SECOND_PASSWORD),
    )
    .await;
    let reopened = try_open(&as_user(opts, USER, SECOND_PASSWORD)).await;
    reopened.expect("the new password").close().await;
    let stale = try_open(&as_user(opts, USER, FIRST_PASSWORD)).await;
    assert!(stale.is_err(), "the old password still connects");

    let role = role_id(engine);
    apply_principal(admin, &create_account(ROLE, true, false, None)).await;
    assert_eq!(principal_of(admin, &role).await.kind, PrincipalKind::Role);
    apply_principal(admin, &membership(&user, &role, true)).await;
    assert!(principal_of(admin, &user).await.member_of.contains(&role));
    apply_principal(admin, &membership(&user, &role, false)).await;
    assert!(!principal_of(admin, &user).await.member_of.contains(&role));
    check_role_guards(engine, admin, &user, &role).await;

    check_grants(engine, admin, &fixtures, &user).await;

    apply_principal(admin, &login_state(&user, PrincipalKind::User, false)).await;
    assert!(!principal_of(admin, &user).await.can_login);
    let disabled = try_open(&as_user(opts, USER, SECOND_PASSWORD)).await;
    assert!(disabled.is_err(), "a disabled login connected");
    apply_principal(admin, &login_state(&user, PrincipalKind::User, true)).await;
    assert!(principal_of(admin, &user).await.can_login);
    let enabled = try_open(&as_user(opts, USER, SECOND_PASSWORD)).await;
    enabled.expect("an enabled login").close().await;

    let mut read_only = opts.clone();
    read_only.read_only = true;
    let mut guarded = open(&read_only, false).await;
    let drop_user = PrincipalChange::Drop {
        id: user.clone(),
        principal: PrincipalKind::User,
    };
    let refused = guarded.change_principal(&drop_user).await.unwrap_err();
    assert_eq!(refused.kind, DbErrorKind::ReadOnly);
    let preview = guarded.principal_statements(&drop_user).await.unwrap();
    assert_eq!(preview.len(), 1);
    assert!(find_principal(guarded.as_mut(), &user).await.is_some());
    guarded.close().await;

    if matches!(engine, Engine::Postgres | Engine::Mssql) {
        check_failed_change_leaves_session_idle(engine, admin).await;
    }

    let hostile = user_id(engine, HOSTILE);
    apply_principal(
        admin,
        &create_account(HOSTILE, false, true, Some(FIRST_PASSWORD)),
    )
    .await;
    assert_eq!(
        principal_of(admin, &hostile).await.kind,
        PrincipalKind::User
    );
    apply_principal(admin, &granting(&hostile, &fixtures.table, "SELECT", false)).await;
    let granted = fixture_grants(engine, admin, &fixtures, &hostile).await;
    let select = listed_grant(&fixtures.table, "SELECT", GrantState::Granted);
    assert_eq!(granted, std::slice::from_ref(&select));
    let revoke = revoking(&hostile, &fixtures.table, &select.privilege);
    apply_principal(admin, &revoke).await;
    assert!(fixture_grants(engine, admin, &fixtures, &hostile)
        .await
        .is_empty());
    apply_principal(admin, &membership(&hostile, &role, true)).await;
    assert_eq!(
        principal_of(admin, &hostile).await.member_of,
        std::slice::from_ref(&role)
    );
    apply_principal(admin, &membership(&hostile, &role, false)).await;
    if engine == Engine::Mssql {
        check_mapped_login(opts, admin).await;
        check_login_beside_role(admin).await;
    }
    let logins = engine == Engine::Mssql;
    drop_account(admin, &hostile, logins.then_some(&hostile)).await;
    drop_account(admin, &user, logins.then_some(&user)).await;
    drop_account(admin, &role, None).await;
}

async fn check_users(case: &Case, opts: &ConnectOptions) {
    let mut admin = open(opts, false).await;
    drop_user_fixtures(case.engine, admin.as_mut()).await;
    let checked = AssertUnwindSafe(users_round_trip(case.engine, opts, admin.as_mut()))
        .catch_unwind()
        .await;
    drop_user_fixtures(case.engine, admin.as_mut()).await;
    admin.close().await;
    if let Err(panic) = checked {
        std::panic::resume_unwind(panic);
    }
}

async fn suite(case: &Case) {
    let _shared = SHARED_DATABASES.read().await;
    let dir = tempfile::tempdir().unwrap();
    let network = case.engine != Engine::Sqlite;
    let opts = if network {
        let Ok(raw) = std::env::var(case.env) else {
            eprintln!("{} not set, skipping", case.env);
            return;
        };
        from_url(case.engine, &raw)
    } else {
        let mut opts = base_options(Engine::Sqlite);
        opts.sqlite_path = Some(dir.path().join("live.db"));
        opts
    };
    for stream in [false, true].into_iter().filter(|&s| network || !s) {
        let mut session = open(&opts, stream).await;
        assert_eq!(session.engine(), case.engine);
        check_values(case, session.as_mut()).await;
        check_truncation(case, session.as_mut()).await;
        check_cancel(case, session.as_mut(), stream).await;
        session.close().await;
    }

    let mut session = open(&opts, false).await;
    check_schema(case, session.as_mut()).await;
    check_describe(session.as_mut()).await;
    check_schema_objects(case, session.as_mut()).await;
    if network {
        check_databases(case, session.as_mut()).await;
        check_monitor(case, &opts).await;
        check_users(case, &opts).await;
    } else {
        let activity = session.server_activity().await.unwrap_err();
        assert_eq!(activity.kind, DbErrorKind::Unsupported);
        assert_eq!(session.backend_id(), None);
        let users = session.principals().await.unwrap_err();
        assert_eq!(users.kind, DbErrorKind::Unsupported);
    }
    let mut read_only = opts.clone();
    read_only.read_only = true;
    let mut guarded = open(&read_only, false).await;
    let first = "INSERT INTO voltius_live_t (id, name) VALUES (1, 'x')";
    collect(session.as_mut(), first, EXEC).await;
    check_refusals(case, guarded.as_mut(), EXEC).await;
    let forced = ExecOptions {
        read_only: true,
        ..EXEC
    };
    check_refusals(case, session.as_mut(), forced).await;
    check_explain(case, session.as_mut(), guarded.as_mut()).await;
    for sql in case.setup {
        collect(session.as_mut(), sql, EXEC).await;
    }
    check_lasting(case, guarded.as_mut(), EXEC).await;
    check_lasting(case, session.as_mut(), forced).await;
    for sql in case.teardown {
        collect(session.as_mut(), sql, EXEC).await;
    }
    check_open_transaction(case, session.as_mut(), forced).await;
    if case.engine == Engine::Mssql {
        check_xact_abort_restored(session.as_mut(), forced).await;
    }
    let more =
        "INSERT INTO voltius_live_t (id, name) VALUES (2, 'b'), (3, 'c'), (4, 'd'), (5, 'e')";
    collect(session.as_mut(), more, EXEC).await;
    check_export(guarded.as_mut()).await;
    check_typed_xlsx(case, session.as_mut()).await;
    check_dump(case, session.as_mut(), guarded.as_mut()).await;
    check_diff(case, &opts, session.as_mut(), dir.path()).await;
    check_data_diff(case, &opts, session.as_mut(), dir.path()).await;
    check_restore_continues(case, session.as_mut()).await;
    check_import(case, session.as_mut()).await;
    collect(
        session.as_mut(),
        "DELETE FROM voltius_live_t WHERE id > 1",
        EXEC,
    )
    .await;
    check_edits(session.as_mut(), guarded.as_mut()).await;
    check_schemas_resolve(case, session.as_mut()).await;
    check_browse(case, session.as_mut()).await;
    check_browse_wide_keys(case, session.as_mut(), guarded.as_mut()).await;
    check_filters_walk_each_matching_row_once(case, session.as_mut(), guarded.as_mut()).await;
    check_search_skips_binary_columns(case, session.as_mut()).await;
    match case.engine {
        Engine::Postgres => {
            check_read_only_refuses_pg_terminate_backend_in_where(
                session.as_mut(),
                guarded.as_mut(),
            )
            .await
        }
        Engine::Mssql => check_mssql_counts_and_times(session.as_mut()).await,
        Engine::Sqlite => check_sqlite_untyped(session.as_mut()).await,
        Engine::Mysql | Engine::Mariadb => check_mysql_bit_filter(session.as_mut()).await,
    }
    if network {
        check_manual_transaction(case, session.as_mut()).await;
    }
    guarded.close().await;
    collect(session.as_mut(), "DROP TABLE voltius_live_t", EXEC).await;
    session.close().await;
}

#[tokio::test]
async fn postgres() {
    suite(&POSTGRES).await;
}

#[tokio::test]
async fn mysql() {
    suite(&MYSQL).await;
}

#[tokio::test]
async fn mariadb() {
    suite(&MARIADB).await;
}

#[tokio::test]
async fn mssql() {
    suite(&MSSQL).await;
}

#[tokio::test]
async fn sqlite() {
    suite(&SQLITE).await;
}

const COPY_SOURCE: &str = "voltius_copy_src";
const COPY_TARGET: &str = "voltius_copy_dst";
const COPY_COLUMNS: [&str; 8] = ["id", "flag", "uid", "doc", "stamp", "amount", "raw", "note"];

struct CopyRow {
    id: i64,
    flag: Option<bool>,
    uid: Option<&'static str>,
    doc: Option<&'static str>,
    stamp: Option<&'static str>,
    amount: Option<&'static str>,
    // SQLite keeps a NUMERIC value as a double, so its rows hold amounts a double keeps exactly.
    sqlite_amount: Option<&'static str>,
    raw: Option<&'static [u8]>,
    note: Option<&'static str>,
}

const COPY_ROWS: [CopyRow; 3] = [
    CopyRow {
        id: 1,
        flag: Some(true),
        uid: Some("a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"),
        doc: Some(r#"{"a": [1, "x"], "s": "it's \"q\""}"#),
        stamp: Some("2026-01-02 03:04:05.123456"),
        amount: Some("12345678901234.123456"),
        sqlite_amount: Some("1234.5"),
        raw: Some(&[0, 255, 16]),
        note: Some("it's \"quoted\"\nline two\ttab — ünïcødé 漢字 😀 back\\slash"),
    },
    CopyRow {
        id: 2,
        flag: Some(false),
        uid: Some("00000000-0000-0000-0000-000000000000"),
        doc: Some("{}"),
        stamp: Some("1999-12-31 23:59:59"),
        amount: Some("-0.000001"),
        sqlite_amount: Some("-0.25"),
        raw: Some(&[]),
        note: Some(""),
    },
    CopyRow {
        id: 3,
        flag: None,
        uid: None,
        doc: None,
        stamp: None,
        amount: None,
        sqlite_amount: None,
        raw: None,
        note: None,
    },
];

const COPY_PAIRS: [(Engine, Engine); 12] = [
    (Engine::Postgres, Engine::Postgres),
    (Engine::Postgres, Engine::Mysql),
    (Engine::Mysql, Engine::Postgres),
    (Engine::Postgres, Engine::Mssql),
    (Engine::Mssql, Engine::Postgres),
    (Engine::Mysql, Engine::Mssql),
    (Engine::Mssql, Engine::Mysql),
    (Engine::Postgres, Engine::Mariadb),
    (Engine::Mariadb, Engine::Postgres),
    (Engine::Mysql, Engine::Mariadb),
    (Engine::Mssql, Engine::Mssql),
    (Engine::Sqlite, Engine::Postgres),
];

impl CopyRow {
    fn amount(&self, engine: Engine) -> Option<&'static str> {
        if engine == Engine::Sqlite {
            self.sqlite_amount
        } else {
            self.amount
        }
    }
}

async fn copy_session(engine: Engine, dir: &std::path::Path) -> Option<Box<dyn Session>> {
    let opts = if engine == Engine::Sqlite {
        let mut opts = base_options(engine);
        opts.sqlite_path = Some(dir.join("copy.db"));
        opts
    } else {
        let cases = [&POSTGRES, &MYSQL, &MARIADB, &MSSQL];
        let case = cases.into_iter().find(|c| c.engine == engine)?;
        from_url(engine, &std::env::var(case.env).ok()?)
    };
    Some(open(&opts, false).await)
}

fn copy_table(engine: Engine, name: &str) -> TableRef {
    let schema = match engine {
        Engine::Postgres => "public",
        Engine::Mysql | Engine::Mariadb => "voltius",
        Engine::Mssql => "dbo",
        Engine::Sqlite => "main",
    };
    TableRef {
        schema: schema.into(),
        table: name.into(),
        qualify: engine != Engine::Sqlite,
    }
}

fn copy_source_objects(engine: Engine) -> Vec<String> {
    let types = match engine {
        Engine::Postgres => [
            "INT GENERATED ALWAYS AS IDENTITY",
            "BOOLEAN",
            "UUID",
            "JSONB",
            "TIMESTAMPTZ",
            "NUMERIC(20,6)",
            "BYTEA",
            "TEXT",
        ],
        Engine::Mysql | Engine::Mariadb => [
            "INT AUTO_INCREMENT",
            "BOOLEAN",
            "CHAR(36)",
            "JSON",
            "DATETIME(6)",
            "DECIMAL(20,6)",
            "VARBINARY(64)",
            "TEXT",
        ],
        Engine::Mssql => [
            "INT IDENTITY(1,1)",
            "BIT",
            "UNIQUEIDENTIFIER",
            "NVARCHAR(MAX)",
            "DATETIMEOFFSET(6)",
            "DECIMAL(20,6)",
            "VARBINARY(64)",
            "NVARCHAR(MAX)",
        ],
        Engine::Sqlite => [
            "INTEGER",
            "BOOLEAN",
            "UUID",
            "JSON",
            "TIMESTAMPTZ",
            "NUMERIC(20,6)",
            "BLOB",
            "TEXT",
        ],
    };
    let columns: Vec<String> = COPY_COLUMNS
        .iter()
        .zip(types)
        .map(|(c, t)| format!("{c} {t}"))
        .collect();
    let charset = if is_mysql(engine) {
        " CHARACTER SET utf8mb4"
    } else {
        ""
    };
    let create = format!(
        "CREATE TABLE {COPY_SOURCE} ({}, PRIMARY KEY (id)){charset}",
        columns.join(", ")
    );
    let literal = |value: Value| sql_literal(engine, &value);
    let text = |v: Option<&str>| v.map_or(Value::Null, |v| Value::Text(v.into()));
    let rows: Vec<String> = COPY_ROWS
        .iter()
        .map(|r| {
            let stamp = r.stamp.map(|s| match engine {
                Engine::Mysql | Engine::Mariadb => s.to_owned(),
                _ => format!("{}+00:00", s.replacen(' ', "T", 1)),
            });
            let cells = [
                r.id.to_string(),
                literal(r.flag.map_or(Value::Null, Value::Bool)),
                literal(text(r.uid)),
                literal(text(r.doc)),
                literal(text(stamp.as_deref())),
                r.amount(engine).unwrap_or("NULL").to_owned(),
                literal(r.raw.map_or(Value::Null, Value::bytes)),
                literal(text(r.note)),
            ];
            format!("({})", cells.join(", "))
        })
        .collect();
    let values = if engine == Engine::Postgres {
        "OVERRIDING SYSTEM VALUE VALUES"
    } else {
        "VALUES"
    };
    let insert = format!(
        "INSERT INTO {COPY_SOURCE} ({}) {values} {}",
        COPY_COLUMNS.join(", "),
        rows.join(", ")
    );
    let insert = if engine == Engine::Mssql {
        format!(
            "SET IDENTITY_INSERT {COPY_SOURCE} ON; {insert}; SET IDENTITY_INSERT {COPY_SOURCE} OFF"
        )
    } else {
        insert
    };
    vec![
        format!("DROP TABLE IF EXISTS {COPY_SOURCE}"),
        format!("DROP TABLE IF EXISTS {COPY_TARGET}"),
        create,
        insert,
    ]
}

// The same value read from any engine: flags as 1/0, bytes as hex, instants in UTC without a
// zone, decimals without trailing zeros, JSON reserialised.
fn copy_canonical(column: &str, value: &Value) -> Option<String> {
    let text = match value {
        Value::Null => return None,
        Value::Bool(b) => u8::from(*b).to_string(),
        Value::Int(i) => i.to_string(),
        Value::Float(f) => f.to_string(),
        Value::Text(t) | Value::TextPreview { text: t, .. } => t.clone(),
        Value::Bytes { data, .. } => data.iter().map(|b| format!("{b:02x}")).collect(),
    };
    let fraction = |t: &str| {
        if t.contains('.') {
            t.trim_end_matches('0').trim_end_matches('.').to_owned()
        } else {
            t.to_owned()
        }
    };
    Some(match column {
        "uid" => text.to_ascii_lowercase(),
        "doc" => serde_json::from_str::<serde_json::Value>(&text).map_or(text, |j| j.to_string()),
        "stamp" => {
            let t = text.replacen(' ', "T", 1);
            let utc = ["Z", "+00:00", "+00"]
                .iter()
                .find_map(|z| t.strip_suffix(z));
            fraction(utc.unwrap_or(&t))
        }
        "amount" => fraction(&text),
        _ => text,
    })
}

fn copy_expected(source: Engine) -> Vec<Vec<Option<String>>> {
    let text = |v: Option<&str>| v.map_or(Value::Null, |v| Value::Text(v.into()));
    let row = |r: &CopyRow| {
        let cells = [
            Value::Int(r.id),
            r.flag.map_or(Value::Null, Value::Bool),
            text(r.uid),
            text(r.doc),
            text(r.stamp),
            text(r.amount(source)),
            r.raw.map_or(Value::Null, Value::bytes),
            text(r.note),
        ];
        let canonical = COPY_COLUMNS.iter().zip(&cells);
        canonical.map(|(c, v)| copy_canonical(c, v)).collect()
    };
    COPY_ROWS.iter().map(row).collect()
}

async fn copy_rows_of(session: &mut dyn Session) -> Vec<Vec<Option<String>>> {
    let sql = format!(
        "SELECT {} FROM {COPY_TARGET} ORDER BY id",
        COPY_COLUMNS.join(", ")
    );
    let rows = collect(session, &sql, EXEC).await.into_first_rows();
    let canonical = |row: &Vec<Value>| {
        let cells = COPY_COLUMNS.iter().zip(row);
        cells.map(|(c, v)| copy_canonical(c, v)).collect()
    };
    rows.iter().map(canonical).collect()
}

async fn copied(
    source: &mut dyn Session,
    target: &mut dyn Session,
    plan: &CopyPlan,
    req: &CopyRequest,
) -> Result<CopySummary, DbError> {
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let spool = copy_source(source, plan, req, &cancel, |_| {}).await?;
    copy_into(target, spool, plan, req, &cancel, |_| {}).await
}

async fn check_copy(from: Engine, to: Engine, dir: &std::path::Path) {
    let case = format!("{from:?} -> {to:?}");
    let mut source = copy_session(from, dir).await.unwrap();
    let mut target = copy_session(to, dir).await.unwrap();
    let drop_target = format!("DROP TABLE IF EXISTS {COPY_TARGET}");
    collect(target.as_mut(), &drop_target, EXEC).await;
    let req = CopyRequest {
        source: copy_table(from, COPY_SOURCE),
        target: copy_table(to, COPY_TARGET),
        mode: None,
    };
    let details = source.describe_table(&req.source).await.unwrap();
    let plan = plan_copy(from, &details, to, None, &req, false);
    assert_eq!(plan.refused, None, "{case}: {plan:?}");
    let created = plan.create.clone().unwrap_or_default();
    if (from, to) == (Engine::Mssql, Engine::Mssql) {
        let checked = created.replacen("(\n  ", "(\n  CHECK ([amount] > 0),\n  ", 1);
        assert_ne!(checked, created, "{case}");
        let mut failing = plan.clone();
        failing.create = Some(checked);
        let err = copied(source.as_mut(), target.as_mut(), &failing, &req).await;
        let err = err.expect_err(&case);
        let named = "Copy failed on rows 1–3: ";
        assert!(err.message.starts_with(named), "{case}: {}", err.message);
        assert_copy_missing(target.as_mut(), COPY_TARGET, &case).await;
    }
    let summary = copied(source.as_mut(), target.as_mut(), &plan, &req).await;
    let summary = summary.unwrap_or_else(|e| panic!("{case}: {e:?}\n{created}"));
    assert_eq!(
        (summary.rows, summary.mode, summary.replaced),
        (3, CopyMode::Create, None),
        "{case}"
    );
    let expected = copy_expected(from);
    let found = copy_rows_of(target.as_mut()).await;
    assert_eq!(found, expected, "{case}\n{created}");

    if from == to || (is_mysql(from) && is_mysql(to)) {
        let diff = DataDiffRequest {
            source: req.source.clone(),
            target: req.target.clone(),
            columns: None,
            skip_deletes: false,
        };
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let none = None::<Vec<u8>>;
        let diffed = data_diff(
            source.as_mut(),
            target.as_mut(),
            &diff,
            none,
            &cancel,
            |_| {},
        );
        let summary = diffed.await.unwrap_or_else(|e| panic!("{case}: {e:?}"));
        let s = &summary;
        assert_eq!(
            (s.compared, s.inserts, s.updates, s.deletes),
            (3, 0, 0, 0),
            "{case}: {summary:#?}"
        );
        let next = format!("INSERT INTO {COPY_TARGET} (note) VALUES ('next')");
        collect(target.as_mut(), &next, EXEC).await;
        let highest = format!("SELECT MAX(id) FROM {COPY_TARGET}");
        let highest = first_cell(target.as_mut(), &highest).await;
        let id = copy_canonical("id", &highest);
        assert_eq!(id.as_deref(), Some("4"), "{case}: identity after the copy");
    }

    if (from, to) == (Engine::Postgres, Engine::Mysql) {
        let replace = CopyRequest {
            mode: Some(CopyMode::Replace),
            ..req.clone()
        };
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let existing = copy_target(target.as_mut(), &replace.target, &cancel).await;
        let existing = existing.unwrap_or_else(|e| panic!("{case}: {e:?}"));
        let plan = plan_copy(from, &details, to, existing.as_ref(), &replace, false);
        assert_eq!(plan.refused, None, "{case}: {plan:?}");
        let summary = copied(source.as_mut(), target.as_mut(), &plan, &replace).await;
        let summary = summary.unwrap_or_else(|e| panic!("{case} replace: {e:?}"));
        assert_eq!(
            (summary.rows, summary.mode, summary.replaced),
            (3, CopyMode::Replace, Some(3)),
            "{case}"
        );
        assert_eq!(copy_rows_of(target.as_mut()).await, expected, "{case}");
    }

    collect(target.as_mut(), &drop_target, EXEC).await;
    source.close().await;
    target.close().await;
}

const COPY_FAILING: [&str; 4] = [
    "CREATE TABLE voltius_copy_bad (id INTEGER PRIMARY KEY, n INTEGER)",
    "WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 700) \
     INSERT INTO voltius_copy_bad (id, n) SELECT i, CASE WHEN i = 600 THEN 'oops' ELSE i END FROM s",
    "CREATE TABLE voltius_copy_good (id INTEGER PRIMARY KEY, n INTEGER)",
    "WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 700) \
     INSERT INTO voltius_copy_good (id, n) SELECT i, i FROM s",
];

async fn assert_copy_missing(session: &mut dyn Session, table: &str, case: &str) {
    let mut sink = Collected::default();
    let sql = format!("SELECT COUNT(*) FROM {table}");
    let counted = session.execute(&sql, &EXEC, &mut sink).await;
    assert!(counted.is_err(), "{case}: {table} is still there");
}

// A value only the target refuses fails the second batch; then a cancel after the first batch.
async fn check_copy_rolls_back(dir: &std::path::Path) {
    let mut lite = copy_session(Engine::Sqlite, dir).await.unwrap();
    for sql in COPY_FAILING {
        collect(lite.as_mut(), sql, EXEC).await;
    }
    let targets = [
        Engine::Postgres,
        Engine::Mysql,
        Engine::Mariadb,
        Engine::Mssql,
    ];
    for to in targets {
        let Some(mut target) = copy_session(to, dir).await else {
            continue;
        };
        let case = format!("Sqlite -> {to:?}");
        let request = |name: &str| CopyRequest {
            source: copy_table(Engine::Sqlite, name),
            target: copy_table(to, name),
            mode: None,
        };
        let (bad, good) = (request("voltius_copy_bad"), request("voltius_copy_good"));
        for req in [&bad, &good] {
            let gone = format!("DROP TABLE IF EXISTS {}", req.target.table);
            collect(target.as_mut(), &gone, EXEC).await;
        }

        let details = lite.describe_table(&bad.source).await.unwrap();
        let plan = plan_copy(Engine::Sqlite, &details, to, None, &bad, false);
        let err = copied(lite.as_mut(), target.as_mut(), &plan, &bad).await;
        let err = err.expect_err(&case);
        let named = "Copy failed on rows 501–700: ";
        assert!(err.message.starts_with(named), "{case}: {}", err.message);
        assert_copy_missing(target.as_mut(), &bad.target.table, &case).await;

        let details = lite.describe_table(&good.source).await.unwrap();
        let plan = plan_copy(Engine::Sqlite, &details, to, None, &good, false);
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let spool = copy_source(lite.as_mut(), &plan, &good, &cancel, |_| {}).await;
        let spool = spool.unwrap_or_else(|e| panic!("{case}: {e:?}"));
        let stop = |_| cancel.store(true, std::sync::atomic::Ordering::SeqCst);
        let err = copy_into(target.as_mut(), spool, &plan, &good, &cancel, stop).await;
        let err = err.expect_err(&case);
        assert_eq!(err.kind, DbErrorKind::Cancelled, "{case}: {err:?}");
        assert_eq!(err.message, "Copy cancelled; nothing was written", "{case}");
        assert_copy_missing(target.as_mut(), &good.target.table, &case).await;
        assert_eq!(first_cell(target.as_mut(), "SELECT 1").await, Value::Int(1));
        target.close().await;
    }
    lite.close().await;
}

#[tokio::test]
async fn copies_tables_across_engines() {
    let _alone = SHARED_DATABASES.write().await;
    let dir = tempfile::tempdir().unwrap();
    let engines = [
        Engine::Postgres,
        Engine::Mysql,
        Engine::Mariadb,
        Engine::Mssql,
        Engine::Sqlite,
    ];
    let mut ready = Vec::new();
    for engine in engines {
        let Some(mut session) = copy_session(engine, dir.path()).await else {
            eprintln!("{engine:?} not configured, its copies are skipped");
            continue;
        };
        for sql in copy_source_objects(engine) {
            collect(session.as_mut(), &sql, EXEC).await;
        }
        session.close().await;
        ready.push(engine);
    }
    for (from, to) in COPY_PAIRS {
        if ready.contains(&from) && ready.contains(&to) {
            check_copy(from, to, dir.path()).await;
        }
    }
    check_copy_rolls_back(dir.path()).await;
    check_copy_bits(dir.path()).await;
    check_replace_reaches_other_tables(dir.path()).await;
    for engine in ready {
        let mut session = copy_session(engine, dir.path()).await.unwrap();
        let gone = format!("DROP TABLE IF EXISTS {COPY_SOURCE}");
        collect(session.as_mut(), &gone, EXEC).await;
        session.close().await;
    }
}

const COPY_PARENT: &str = "voltius_copy_parent";
const COPY_KID: &str = "voltius_copy_kid";
const COPY_MYISAM: &str = "voltius_copy_myisam";

// A Replace's DELETE runs on through ON DELETE CASCADE, and a MyISAM target never rolls back.
async fn check_replace_reaches_other_tables(dir: &std::path::Path) {
    let mut lite = copy_session(Engine::Sqlite, dir).await.unwrap();
    let seed = [
        format!("DROP TABLE IF EXISTS {COPY_PARENT}"),
        format!("CREATE TABLE {COPY_PARENT} (id INTEGER PRIMARY KEY)"),
        format!("INSERT INTO {COPY_PARENT} (id) VALUES (1), (2)"),
    ];
    for sql in &seed {
        collect(lite.as_mut(), sql, EXEC).await;
    }
    let targets = [
        Engine::Postgres,
        Engine::Mysql,
        Engine::Mariadb,
        Engine::Mssql,
    ];
    for to in targets {
        let Some(mut target) = copy_session(to, dir).await else {
            continue;
        };
        let case = format!("Sqlite -> {to:?} replace");
        let gone = [
            format!("DROP TABLE IF EXISTS {COPY_KID}"),
            format!("DROP TABLE IF EXISTS {COPY_PARENT}"),
            format!("DROP TABLE IF EXISTS {COPY_MYISAM}"),
        ];
        let setup = [
            format!("CREATE TABLE {COPY_PARENT} (id INT PRIMARY KEY)"),
            format!(
                "CREATE TABLE {COPY_KID} (id INT PRIMARY KEY, parent INT, \
                 FOREIGN KEY (parent) REFERENCES {COPY_PARENT} (id) ON DELETE CASCADE)"
            ),
            format!("INSERT INTO {COPY_PARENT} (id) VALUES (1)"),
            format!("INSERT INTO {COPY_KID} (id, parent) VALUES (1, 1)"),
        ];
        for sql in gone.iter().chain(&setup) {
            collect(target.as_mut(), sql, EXEC).await;
        }
        let request = |name: &str, mode| CopyRequest {
            source: copy_table(Engine::Sqlite, COPY_PARENT),
            target: copy_table(to, name),
            mode: Some(mode),
        };
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let req = request(COPY_PARENT, CopyMode::Replace);
        let details = lite.describe_table(&req.source).await.unwrap();
        let existing = copy_target(target.as_mut(), &req.target, &cancel).await;
        let existing = existing.unwrap_or_else(|e| panic!("{case}: {e:?}"));
        let plan = plan_copy(Engine::Sqlite, &details, to, existing.as_ref(), &req, false);
        assert_eq!(plan.refused, None, "{case}: {plan:?}");
        let kid = copy_table(to, COPY_KID);
        let cascades = CopyNote::DeleteCascades {
            tables: vec![format!("{}.{}", kid.schema, kid.table)],
        };
        assert!(plan.notes.contains(&cascades), "{case}: {:?}", plan.notes);
        let summary = copied(lite.as_mut(), target.as_mut(), &plan, &req).await;
        let summary = summary.unwrap_or_else(|e| panic!("{case}: {e:?}"));
        assert_eq!(summary.rows, 2, "{case}");
        let kids = format!("SELECT COUNT(*) FROM {COPY_KID}");
        let kids = first_cell(target.as_mut(), &kids).await;
        assert_eq!(kids, Value::Int(0), "{case}: the cascade emptied it");

        if is_mysql(to) {
            let myisam = format!("CREATE TABLE {COPY_MYISAM} (id INT PRIMARY KEY) ENGINE=MyISAM");
            collect(target.as_mut(), &myisam, EXEC).await;
            let req = request(COPY_MYISAM, CopyMode::Append);
            let existing = copy_target(target.as_mut(), &req.target, &cancel).await;
            let existing = existing.unwrap_or_else(|e| panic!("{case}: {e:?}"));
            let plan = plan_copy(Engine::Sqlite, &details, to, existing.as_ref(), &req, false);
            let kept = CopyNote::NotTransactional {
                engine: "MyISAM".into(),
            };
            assert!(plan.notes.contains(&kept), "{case}: {:?}", plan.notes);
        }
        for sql in &gone {
            collect(target.as_mut(), sql, EXEC).await;
        }
        target.close().await;
    }
    collect(lite.as_mut(), &seed[0], EXEC).await;
    lite.close().await;
}

const COPY_BITS: &str = "voltius_copy_bits";
const COPY_BITS_TARGET: &str = "voltius_copy_bits_dst";

async fn bits_of(session: &mut dyn Session) -> Vec<Vec<Option<String>>> {
    let read = if is_mysql(session.engine()) {
        "b1 + 0, b8 + 0"
    } else {
        "CAST(b1 AS INT), b8"
    };
    let sql = format!("SELECT id, {read} FROM {COPY_BITS_TARGET} ORDER BY id");
    let rows = collect(session, &sql, EXEC).await.into_first_rows();
    let canonical = |row: &Vec<Value>| row.iter().map(|v| copy_canonical("", v)).collect();
    rows.iter().map(canonical).collect()
}

fn bit_rows(rows: &[[Option<&str>; 3]]) -> Vec<Vec<Option<String>>> {
    let owned = |row: &[Option<&str>; 3]| row.iter().map(|v| v.map(str::to_owned)).collect();
    rows.iter().map(owned).collect()
}

// MySQL BIT reads as bytes and takes a bound string as bytes, so it is copied as a number.
async fn check_copy_bits(dir: &std::path::Path) {
    let Some(mut mysql) = copy_session(Engine::Mysql, dir).await else {
        return;
    };
    let seed = [
        format!("DROP TABLE IF EXISTS {COPY_BITS}"),
        format!("CREATE TABLE {COPY_BITS} (id INT PRIMARY KEY, b1 BIT(1), b8 BIT(8))"),
        format!(
            "INSERT INTO {COPY_BITS} VALUES (1, b'1', b'00000101'), (2, b'0', b'11111111'), \
             (3, NULL, NULL)"
        ),
    ];
    for sql in &seed {
        collect(mysql.as_mut(), sql, EXEC).await;
    }
    let drop_target = format!("DROP TABLE IF EXISTS {COPY_BITS_TARGET}");
    for to in [Engine::Mysql, Engine::Mariadb, Engine::Postgres] {
        let Some(mut target) = copy_session(to, dir).await else {
            continue;
        };
        let case = format!("Mysql bits -> {to:?}");
        collect(target.as_mut(), &drop_target, EXEC).await;
        let req = CopyRequest {
            source: copy_table(Engine::Mysql, COPY_BITS),
            target: copy_table(to, COPY_BITS_TARGET),
            mode: None,
        };
        let details = mysql.describe_table(&req.source).await.unwrap();
        let plan = plan_copy(Engine::Mysql, &details, to, None, &req, false);
        let summary = copied(mysql.as_mut(), target.as_mut(), &plan, &req).await;
        let summary = summary.unwrap_or_else(|e| panic!("{case}: {e:?}"));
        assert_eq!(summary.rows, 3, "{case}");
        let eights = if is_mysql(to) {
            ["5", "255"]
        } else {
            ["0x05", "0xff"]
        };
        let wanted = bit_rows(&[
            [Some("1"), Some("1"), Some(eights[0])],
            [Some("2"), Some("0"), Some(eights[1])],
            [Some("3"), None, None],
        ]);
        assert_eq!(bits_of(target.as_mut()).await, wanted, "{case}");
        if to == Engine::Mysql {
            check_booleans_append_into_bits(target.as_mut(), dir).await;
        }
        collect(target.as_mut(), &drop_target, EXEC).await;
        target.close().await;
    }
    collect(mysql.as_mut(), &seed[0], EXEC).await;
    mysql.close().await;
}

async fn check_booleans_append_into_bits(target: &mut dyn Session, dir: &std::path::Path) {
    let Some(mut pg) = copy_session(Engine::Postgres, dir).await else {
        return;
    };
    let seed = [
        format!("DROP TABLE IF EXISTS {COPY_BITS}"),
        format!("CREATE TABLE {COPY_BITS} (id INT PRIMARY KEY, b1 BOOLEAN, b8 SMALLINT)"),
        format!("INSERT INTO {COPY_BITS} VALUES (4, TRUE, 7), (5, FALSE, NULL)"),
    ];
    for sql in &seed {
        collect(pg.as_mut(), sql, EXEC).await;
    }
    let req = CopyRequest {
        source: copy_table(Engine::Postgres, COPY_BITS),
        target: copy_table(Engine::Mysql, COPY_BITS_TARGET),
        mode: Some(CopyMode::Append),
    };
    let details = pg.describe_table(&req.source).await.unwrap();
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let existing = copy_target(target, &req.target, &cancel).await.unwrap();
    let plan = plan_copy(
        Engine::Postgres,
        &details,
        Engine::Mysql,
        existing.as_ref(),
        &req,
        false,
    );
    assert_eq!(plan.refused, None, "{plan:?}");
    let summary = copied(pg.as_mut(), target, &plan, &req).await;
    let summary = summary.unwrap_or_else(|e| panic!("Postgres booleans -> Mysql bits: {e:?}"));
    assert_eq!(summary.rows, 2);
    let appended = bits_of(target).await;
    let wanted = bit_rows(&[
        [Some("4"), Some("1"), Some("7")],
        [Some("5"), Some("0"), None],
    ]);
    assert_eq!(appended[3..], wanted[..], "Postgres booleans -> Mysql bits");
    collect(pg.as_mut(), &seed[0], EXEC).await;
    pg.close().await;
}
