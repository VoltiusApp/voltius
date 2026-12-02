use std::time::{Duration, Instant};
use tokio::net::TcpStream;
use voltius_db::{
    connect, export_table, ChangeKind, Collected, ConnectOptions, DbErrorKind, EditTarget, Engine,
    ExecOptions, ExportFormat, RowChange, RowValues, Session, TableKind, TableRef, TlsMode,
    TlsOptions, Transport, Value,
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

const MYSQL: Case = Case {
    engine: Engine::Mysql,
    env: "VOLTIUS_DB_TEST_MYSQL",
    values: MYSQL_VALUES,
    kinds: MYSQL_KINDS,
    ten_rows: TEN_ROWS,
    sleep: "SELECT SLEEP(60)",
    begin: "START TRANSACTION",
    bypasses: &["SELECT 1 /*! ; SET SESSION TRANSACTION READ WRITE; DELETE FROM voltius_live_t */"],
    setup: &[],
    lasting: &[],
    teardown: &[],
};

const MARIADB: Case = Case {
    engine: Engine::Mariadb,
    env: "VOLTIUS_DB_TEST_MARIADB",
    bypasses: &[
        "SELECT 1 /*M! ; SET SESSION TRANSACTION READ WRITE; DELETE FROM voltius_live_t */",
    ],
    setup: SEQUENCE,
    lasting: &[NEXT_VALUE],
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

async fn check_schema(session: &mut dyn Session) {
    collect(session, "DROP TABLE IF EXISTS voltius_live_t", EXEC).await;
    let create = "CREATE TABLE voltius_live_t (id INT PRIMARY KEY, name VARCHAR(20))";
    collect(session, create, EXEC).await;
    let tree = session.schema().await.unwrap();
    let mut tables = tree.schemas.iter().flat_map(|s| &s.tables);
    let table = tables.find(|t| t.name == "voltius_live_t").expect("table");
    assert_eq!(table.kind, TableKind::Table);
    let id = table.columns.iter().find(|c| c.name == "id").unwrap();
    assert!(id.primary_key);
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
    ] {
        let mut out = Vec::new();
        let mut reported = 0;
        let written = export_table(reader, &table, format, &mut out, |n| reported = n)
            .await
            .unwrap();
        assert_eq!((written, reported), (5, 5), "{format:?}");
        let lines = String::from_utf8(out).unwrap().lines().count();
        assert_eq!(lines, 5 + header, "{format:?}");
    }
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
            RowValues::new(),
        ),
    };
    RowChange {
        kind,
        key,
        values,
        original,
    }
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
    let tree = session.schema().await.unwrap();
    let owner = tree
        .schemas
        .iter()
        .find(|s| s.tables.iter().any(|t| t.name == "voltius_live_t"));
    let target = EditTarget {
        schema: owner.expect("schema").name.clone(),
        table: "voltius_live_t".into(),
        primary_key: vec!["id".into()],
    };
    let quoted = "O'Brien \"q\" \\";
    let first = [
        change(Insert, "2", Some("it's"), None),
        change(Update, "1", None, Some("x")),
    ];
    assert_eq!(session.apply_changes(&target, &first).await.unwrap(), 2);
    assert_eq!(names(session).await, named(&[(1, None), (2, Some("it's"))]));

    let second = [
        change(Update, "2", Some(quoted), Some("it's")),
        change(Insert, "3", None, None),
    ];
    session.apply_changes(&target, &second).await.unwrap();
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
    let conflict = session.apply_changes(&target, &stale).await.unwrap_err();
    assert_eq!(conflict.kind, DbErrorKind::Conflict);
    assert_eq!(conflict.row.as_deref(), Some("id = 2"));
    let kept = named(&[(1, None), (2, Some("theirs")), (3, None)]);
    assert_eq!(names(session).await, kept, "a conflict wrote");

    let gone = [change(Delete, "99", None, None)];
    let missing = session.apply_changes(&target, &gone).await.unwrap_err();
    assert_eq!(missing.kind, DbErrorKind::Conflict);
    session
        .apply_changes(&target, &[change(Delete, "3", None, None)])
        .await
        .unwrap();
    assert_eq!(
        names(session).await,
        named(&[(1, None), (2, Some("theirs"))])
    );

    let refused = guarded.apply_changes(&target, &first).await.unwrap_err();
    assert_eq!(refused.kind, DbErrorKind::ReadOnly);
    assert_eq!(names(session).await.len(), 2);
}

async fn suite(case: &Case) {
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
    check_schema(session.as_mut()).await;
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
    collect(
        session.as_mut(),
        "DELETE FROM voltius_live_t WHERE id > 1",
        EXEC,
    )
    .await;
    check_edits(session.as_mut(), guarded.as_mut()).await;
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
