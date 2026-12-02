import assert from "node:assert/strict";
import { test } from "node:test";
import {
  analyzeSql,
  bindParameters,
  errorOffset,
  explainStatements,
  formatSql,
  parameterNames,
  splitStatements,
  statementAt,
} from "../../src/lib/database/sqlText.ts";
import { lex } from "../../src/lib/database/sql/lexer.ts";

const texts = (engine, sql) => splitStatements(engine, sql).map((r) => r.text);

test("lexer tokens always reassemble the input exactly", () => {
  const inputs = [
    ["postgresql", "SELECT E'a\\'b', $tag$ x $tag$, $1, x::int, 'unterminated"],
    ["mysql", "SELECT `a``b`, \"c\\\"d\", @v, @@session.x # c\nDELIMITER //\nSELECT 1//"],
    ["sqlserver", "SELECT [a]]b], N'x', #tmp, @p\nGO 2\n/* /* nested */ */"],
    ["sqlite", "SELECT [x], `y`, X'00', :p -- end"],
  ];
  for (const [engine, sql] of inputs) assert.equal(lex(engine, sql).map((t) => t.text).join(""), sql);
});

test("splitStatements returns trimmed ranges that slice the input", () => {
  const sql = "  SELECT 1;\n-- note\nSELECT ';' ; ;\n\n";
  const ranges = splitStatements("postgresql", sql);
  assert.deepEqual(ranges.map((r) => r.text), ["SELECT 1", "-- note\nSELECT ';'"]);
  for (const r of ranges) assert.equal(sql.slice(r.from, r.to), r.text);
  assert.deepEqual(splitStatements("postgresql", "  -- only a comment\n"), []);
  assert.deepEqual(splitStatements("mysql", ""), []);
});

test("PostgreSQL keeps dollar bodies, E strings, nested comments and BEGIN ATOMIC together", () => {
  const fn = "CREATE FUNCTION f() RETURNS int AS $f$ BEGIN RETURN 1; END; $f$ LANGUAGE plpgsql";
  const atomic = "CREATE FUNCTION g() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; SELECT CASE WHEN true THEN 2 END; END";
  const sql = [fn, "SELECT E'it\\'s;'", "/* a /* b */ ; */ SELECT 2", atomic, "BEGIN", "COMMIT"].join(";\n") + ";";
  assert.deepEqual(texts("postgresql", sql), [fn, "SELECT E'it\\'s;'", "/* a /* b */ ; */ SELECT 2", atomic, "BEGIN", "COMMIT"]);
});

test("unterminated quotes never throw in the editor splitter", () => {
  assert.deepEqual(texts("postgresql", "SELECT 1; SELECT 'open; SELECT 2"), ["SELECT 1", "SELECT 'open; SELECT 2"]);
  assert.deepEqual(texts("sqlserver", "SELECT 1; /* open"), ["SELECT 1"]);
});

test("MySQL handles # comments, -- rules, backslash escapes, DELIMITER and routine bodies", () => {
  const proc = "CREATE PROCEDURE p() BEGIN DECLARE x INT; IF x THEN SELECT 1; END IF; SELECT CASE WHEN 1 THEN 2 END; END";
  assert.deepEqual(texts("mysql", proc + ";\nSELECT 'a\\';b' # c;\n;SELECT 1--1\n"), [
    proc,
    "SELECT 'a\\';b' # c;",
    "SELECT 1--1",
  ]);
  const body = "CREATE TRIGGER t BEFORE INSERT ON x FOR EACH ROW BEGIN SET NEW.a = 1; END";
  assert.deepEqual(texts("mariadb", "DELIMITER $$\n" + body + "$$\nDELIMITER ;\nSELECT 2;"), [body, "SELECT 2"]);
  assert.deepEqual(texts("mariadb", "BEGIN NOT ATOMIC SELECT 1; SELECT 2; END;\nBEGIN; SELECT 3;"), [
    "BEGIN NOT ATOMIC SELECT 1; SELECT 2; END",
    "BEGIN",
    "SELECT 3",
  ]);
  assert.deepEqual(texts("mysql", "SELECT begin, end FROM t; SELECT 2"), ["SELECT begin, end FROM t", "SELECT 2"]);
});

test("SQL Server splits on GO and semicolons but keeps DECLARE batches and modules", () => {
  const sql = [
    "SELECT 1; SELECT [a;b] FROM t",
    "GO",
    "DECLARE @x int = 1; SELECT @x;",
    "go 2",
    "CREATE OR ALTER PROCEDURE p AS SELECT 1; SELECT 2;",
    "GO",
    "IF 1 = 1 BEGIN SELECT 1; SELECT 2; END; BEGIN TRAN; BEGIN TRY SELECT 1; END TRY BEGIN CATCH SELECT 2; END CATCH;",
  ].join("\n");
  assert.deepEqual(texts("sqlserver", sql), [
    "SELECT 1",
    "SELECT [a;b] FROM t",
    "DECLARE @x int = 1; SELECT @x;",
    "CREATE OR ALTER PROCEDURE p AS SELECT 1; SELECT 2;",
    "IF 1 = 1 BEGIN SELECT 1; SELECT 2; END",
    "BEGIN TRAN",
    "BEGIN TRY SELECT 1; END TRY BEGIN CATCH SELECT 2; END CATCH",
  ]);
});

test("SQLite keeps trigger bodies with CASE ... END intact", () => {
  const trigger = "CREATE TRIGGER tr AFTER UPDATE ON t BEGIN UPDATE u SET n = CASE WHEN 1 THEN 2 ELSE 3 END; DELETE FROM v WHERE 1; END";
  assert.deepEqual(texts("sqlite", trigger + "; BEGIN IMMEDIATE; SELECT [x;y];"), [trigger, "BEGIN IMMEDIATE", "SELECT [x;y]"]);
});

test("E'' strings escape backslashes only where the engine has them", () => {
  assert.deepEqual(texts("sqlserver", "SELECT E'\\'; SELECT 2"), ["SELECT E'\\'", "SELECT 2"]);
  assert.deepEqual(texts("sqlite", "SELECT E'\\'; SELECT 2"), ["SELECT E'\\'", "SELECT 2"]);
  assert.deepEqual(texts("postgresql", "SELECT E'\\'; SELECT 2'; SELECT 3"), ["SELECT E'\\'; SELECT 2'", "SELECT 3"]);
});

test("statementAt picks the containing or preceding statement", () => {
  const sql = "SELECT 1;\n\nSELECT 2;  \nSELECT 3";
  assert.equal(statementAt("postgresql", sql, 3).text, "SELECT 1");
  assert.equal(statementAt("postgresql", sql, 9).text, "SELECT 1");
  assert.equal(statementAt("postgresql", sql, 10).text, "SELECT 1");
  assert.equal(statementAt("postgresql", sql, 22).text, "SELECT 2");
  assert.equal(statementAt("postgresql", sql, sql.length).text, "SELECT 3");
  assert.equal(statementAt("postgresql", "  \nSELECT 9", 0).text, "SELECT 9");
  assert.equal(statementAt("postgresql", "-- nothing", 3), null);
});

test("analyzeSql classifies reads conservatively", () => {
  const read = (engine, sql) => analyzeSql(engine, sql).readOnly;
  for (const sql of [
    "SELECT * FROM t",
    "with x as (select 1) select * from x",
    "(SELECT 1) UNION (SELECT 2)",
    "VALUES (1), (2)",
    "SHOW TABLES",
    "EXPLAIN SELECT 1",
    "EXPLAIN DELETE FROM t",
    "EXPLAIN (ANALYZE false) DELETE FROM t",
    "EXPLAIN ANALYZE SELECT 1",
    "SET search_path TO app, public",
    "SET LOCAL statement_timeout = '5s'",
    "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE",
    "",
  ])
    assert.equal(read("postgresql", sql), true, sql);
  for (const sql of [
    "UPDATE t SET a = 1",
    "SELECT * INTO copy FROM t",
    "WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d",
    "EXPLAIN ANALYZE DELETE FROM t",
    "EXPLAIN (ANALYZE, BUFFERS) UPDATE t SET a = 1",
    "SELECT * FROM t FOR UPDATE",
    "SELECT * FROM t FOR SHARE",
    "SELECT nextval('s')",
    "SELECT pg_catalog.pg_terminate_backend(1)",
    "SET ROLE admin",
    "SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE",
    "SET default_transaction_read_only = off",
    "CALL p()",
    "DO $$ BEGIN END $$",
    "BEGIN",
    "COPY t FROM '/tmp/x'",
    "VACUUM",
    "SELECT 1; DROP TABLE t",
    "frobnicate",
  ])
    assert.equal(read("postgresql", sql), false, sql);
});

test("analyzeSql handles engine specific statements", () => {
  const read = (engine, sql) => analyzeSql(engine, sql).readOnly;
  // Side-effecting functions make an otherwise reading SELECT a write.
  for (const sql of [
    "SELECT pg_advisory_lock(1)",
    "SELECT pg_try_advisory_xact_lock(1)",
    "SELECT lo_unlink(42)",
    "SELECT lo_import('/etc/passwd')",
    "SELECT pg_create_logical_replication_slot('s', 'p')",
    "SELECT pg_drop_replication_slot('s')",
    "SELECT set_config('a.b', 'c', false)",
    "SELECT dblink_exec('x', 'DELETE FROM t')",
    "SELECT pg_reload_conf()",
  ])
    assert.equal(read("postgresql", sql), false, sql);
  assert.equal(read("mysql", "SELECT GET_LOCK('x', 10)"), false);
  assert.equal(read("mysql", "SELECT RELEASE_LOCK('x')"), false);
  assert.equal(read("mysql", "SELECT SLEEP(1)"), true);
  assert.equal(read("postgresql", "SELECT pg_sleep(1), now(), lower('A')"), true);
  assert.equal(read("mysql", "SET NAMES utf8mb4"), true);
  assert.equal(read("mysql", "SET @a = (SELECT COUNT(*) FROM t), @b = 2"), true);
  assert.equal(read("mysql", "SET @@session.sql_mode = ''"), true);
  assert.equal(read("mysql", "SET GLOBAL max_connections = 10"), false);
  assert.equal(read("mysql", "SET @@global.max_connections = 10"), false);
  assert.equal(read("mysql", "SET SESSION TRANSACTION READ WRITE"), false);
  assert.equal(read("mysql", "SET autocommit = 0"), false);
  assert.equal(read("mysql", "SELECT * FROM t LOCK IN SHARE MODE"), false);
  assert.equal(read("mysql", "SELECT a INTO OUTFILE '/tmp/x' FROM t"), false);
  assert.equal(read("mysql", "SELECT REPLACE(a, 'x', 'y'), INSERT('abc', 1, 1, 'z') FROM t"), true);
  assert.equal(read("mysql", "DESCRIBE t"), true);
  assert.equal(read("mysql", "EXPLAIN FORMAT=TREE SELECT 1"), true);
  assert.equal(read("mysql", "/*!40101 SET NAMES utf8 */"), true);
  assert.equal(read("mysql", "/*!40000 ALTER TABLE t DISABLE KEYS */"), false);
  assert.equal(read("mariadb", "ANALYZE SELECT 1"), true);
  assert.equal(read("mariadb", "ANALYZE UPDATE t SET a = 1"), false);
  assert.equal(read("mariadb", "ANALYZE TABLE t"), false);
  assert.equal(read("sqlite", "PRAGMA table_info(t)"), true);
  assert.equal(read("sqlite", "PRAGMA main.index_list('t')"), true);
  assert.equal(read("sqlite", "PRAGMA foreign_keys"), true);
  assert.equal(read("sqlite", "PRAGMA foreign_keys = OFF"), false);
  assert.equal(read("sqlite", "PRAGMA journal_mode(WAL)"), false);
  assert.equal(read("sqlite", "PRAGMA optimize"), false);
  assert.equal(read("sqlite", "EXPLAIN QUERY PLAN DELETE FROM t"), true);
  assert.equal(read("sqlserver", "SET NOCOUNT ON"), true);
  assert.equal(read("sqlserver", "DECLARE @x int = 1; SET @x = 2; SELECT @x"), true);
  assert.equal(read("sqlserver", "SELECT 1 DELETE FROM t"), false);
  assert.equal(read("sqlserver", "SELECT * FROM OPENQUERY(srv, 'SELECT 1')"), false);
  assert.equal(read("sqlserver", "SET IDENTITY_INSERT t ON"), false);
  assert.equal(read("sqlserver", "SELECT NEXT VALUE FOR s"), false);
  assert.equal(read("sqlserver", "EXEC sp_who"), false);
  assert.equal(read("sqlserver", "USE master"), true);
});

test("analyzeSql on SQL Server rejects any statement appended without a semicolon", () => {
  const read = (sql) => analyzeSql("sqlserver", sql).readOnly;
  for (const sql of [
    "SELECT 1 DISABLE TRIGGER t ON dbo.x",
    "SELECT 1 x ENABLE TRIGGER ALL ON dbo.x",
    "SELECT 1 WAITFOR DELAY '0:0:1' INSERT INTO t VALUES (1)",
    "SELECT 1 WAITFOR DELAY '0:0:1'",
    "SELECT 1 THROW 50000, 'x', 1",
    "SELECT 1 RAISERROR('x', 16, 1) WITH LOG",
    "SELECT 1 SEND ON CONVERSATION @h MESSAGE TYPE m (N'x')",
    "SELECT 1 GET CONVERSATION GROUP @g FROM q",
    "GET CONVERSATION GROUP @g FROM q",
    "SELECT 1 MOVE CONVERSATION @h TO @g",
    "MOVE CONVERSATION @h TO @g",
    "SELECT 1 RECEIVE TOP (1) * FROM q",
    "RECEIVE * FROM q",
    "SELECT 1 END CONVERSATION @h",
    "SELECT * FROM t WHERE a = 1 RECEIVE * FROM q",
    "SELECT CASE WHEN a = 1 THEN 1 END DISABLE TRIGGER t ON x FROM t",
    "WITH c AS (SELECT 1 a) SELECT a FROM c ENABLE TRIGGER t ON y",
    "SELECT a FROM t ORDER BY a DESC DISABLE TRIGGER t ON y",
    "SELECT a FROM t FOR XML PATH THROW 50000, 'x', 1",
    "SELECT 1 FETCH NEXT FROM c",
    "SELECT 1 sp_configure 'show advanced options', 1",
    "DECLARE @x int DISABLE TRIGGER t ON y",
    "DECLARE @x int = 1 THROW 50000, 'x', 1",
    "PRINT 'x' THROW 50000, 'x', 1",
    "SET NOCOUNT ON DISABLE TRIGGER t ON y",
    "SET LANGUAGE us_english DISABLE TRIGGER t ON y",
    "SET STATISTICS IO, IDENTITY_INSERT ON",
    "USE master DISABLE TRIGGER t ON y",
    "SELECT * FROM t WHERE a = 1 foo",
    "SELECT 1 x y",
    "SELECT CASE WHEN 1 = 1 THEN 1",
    "SELECT 1)",
    "SHOW TABLES",
  ])
    assert.equal(read(sql), false, sql);
});

test("analyzeSql on SQL Server rejects linked servers, procedures and EXEC anywhere", () => {
  const read = (sql) => analyzeSql("sqlserver", sql).readOnly;
  for (const sql of [
    "SELECT * FROM t WHERE a IN (SELECT b FROM OPENQUERY(srv, 'SELECT 1'))",
    "SELECT * FROM OPENROWSET('SQLNCLI', 'Server=x', 'SELECT 1') AS r",
    "SELECT * FROM OPENDATASOURCE('SQLNCLI', 'Data Source=x').db.dbo.t",
    "SELECT master.dbo.xp_cmdshell('dir')",
    "SELECT * FROM t WHERE 1 = dbo.sp_x(1)",
    "SELECT [xp_regread]('HKEY_LOCAL_MACHINE', 'x', 'y')",
    "SELECT 1 EXEC('DELETE FROM t')",
    "SELECT * FROM t WHERE a = (EXECUTE ('SELECT 1'))",
    "SELECT * FROM t WHERE EXISTS (SELECT 1 WHERE 1 = 1 EXEC sp_who)",
    "{call sp_who}",
    "SELECT 1 x {call sp_who}",
  ])
    assert.equal(read(sql), false, sql);
});

test("analyzeSql on SQL Server keeps reading queries read-only", () => {
  const read = (sql) => analyzeSql("sqlserver", sql).readOnly;
  for (const sql of [
    "SELECT a.x, b.y FROM a INNER JOIN b ON a.id = b.id LEFT OUTER JOIN c ON c.id = a.id WHERE a.z > 1",
    "SELECT * FROM a FULL JOIN b ON a.x = b.x CROSS JOIN c INNER HASH JOIN d ON d.x = c.x",
    "WITH cte AS (SELECT 1 AS n) SELECT n FROM cte",
    "WITH a AS (SELECT 1 x), b (y) AS (SELECT 2) SELECT * FROM a CROSS JOIN b",
    "SELECT ROW_NUMBER() OVER (PARTITION BY a ORDER BY b DESC) AS rn, SUM(c) OVER w total FROM t WINDOW w AS (PARTITION BY a)",
    "SELECT * FROM t CROSS APPLY f(t.id) AS x OUTER APPLY (SELECT 1 y) z",
    "SELECT a FROM t FOR JSON PATH, ROOT('x'), INCLUDE_NULL_VALUES, WITHOUT_ARRAY_WRAPPER",
    "SELECT a FROM t FOR XML PATH('row'), ROOT('rows'), TYPE",
    "SELECT a FROM t FOR XML RAW('r'), ELEMENTS XSINIL, BINARY BASE64",
    "SELECT a FROM t FOR BROWSE",
    "SELECT a FROM t OPTION (RECOMPILE, MAXDOP 1)",
    "SELECT a FROM t ORDER BY a OFFSET 10 ROWS FETCH NEXT 5 ROWS ONLY",
    "SELECT CASE WHEN a > 1 THEN 'x' ELSE 'y' END AS c, CASE a WHEN 1 THEN 'one' END d FROM t",
    "SELECT * FROM t WHERE a IN (SELECT b FROM u) AND NOT EXISTS (SELECT 1 FROM v WHERE v.a = t.a)",
    "SELECT (SELECT MAX(b) FROM u WHERE u.a = t.a) AS m FROM t",
    "SELECT TOP (10) PERCENT WITH TIES a FROM t ORDER BY a",
    "SELECT DISTINCT TOP 5 a, b c, d AS e, f = g FROM t",
    "SELECT 'DELETE FROM t; DROP TABLE x' AS s, N'EXEC sp_who WAITFOR' t",
    "SELECT a AS [update], b \"delete\", [exec] FROM [db].[dbo].[t] AS [x]",
    "SELECT COUNT(*) FROM t WITH (NOLOCK) WHERE x IS NOT NULL GROUP BY a HAVING COUNT(*) > 1",
    "SELECT a FROM t UNION ALL SELECT b FROM u EXCEPT SELECT c FROM v INTERSECT SELECT d FROM w",
    "SELECT a FROM t GROUP BY a WITH ROLLUP",
    "SELECT a FROM t GROUP BY GROUPING SETS ((a), ())",
    "SELECT x AT TIME ZONE 'UTC' AS utc FROM t",
    "SELECT STRING_AGG(a, ',') WITHIN GROUP (ORDER BY a) s FROM t",
    "SELECT * FROM t FOR SYSTEM_TIME AS OF '2020-01-01' AS h",
    "SELECT * FROM t PIVOT (SUM(v) FOR k IN ([a], [b])) AS p",
    "SELECT * FROM t TABLESAMPLE SYSTEM (10 PERCENT) REPEATABLE (5)",
    "SELECT * FROM OPENJSON(@j) WITH (a int '$.a') j",
    "SELECT a FROM t WHERE b BETWEEN 1 AND 2 AND c LIKE 'x!%' ESCAPE '!' OR a IS DISTINCT FROM b",
    "SELECT a COLLATE Latin1_General_CI_AS x FROM t ORDER BY a COLLATE Latin1_General_CI_AS DESC",
    "SELECT geography::Point(1, 2, 4326), t.c.value('(/a)[1]', 'int') FROM t",
    "SELECT * FROM db..t x, #tmp y, @tv z WHERE x.a = ?",
    "SELECT @x = COUNT(*) FROM t",
    "SELECT LEFT(a, 2) l, RIGHT(a, 2) r, IIF(a > 1, 'x', 'y') i FROM t",
    "SELECT path, type t, get, move FROM t",
    "SELECT 1 SELECT 2",
    "(SELECT 1) UNION (SELECT 2)",
    "DECLARE @x int = 1 SELECT @x",
    "DECLARE @x int, @y nvarchar(50) = N'a', @t TABLE (a int PRIMARY KEY)",
    "DECLARE @x AS decimal(10, 2) = 1.5 PRINT @x",
    "PRINT N'Hello ' + @name",
    "SET NOCOUNT ON SELECT 1",
    "SET STATISTICS IO, TIME ON",
    "SET ANSI_NULLS, QUOTED_IDENTIFIER ON",
    "SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED",
    "SET LOCK_TIMEOUT -1",
    "SET DATEFORMAT dmy SELECT 1",
    "SET @x = (SELECT COUNT(*) FROM t)",
    "USE [my db] SELECT 1",
    "EXPLAIN SELECT 1",
  ])
    assert.equal(read(sql), true, sql);
});

test("analyzeSql reports dangerous statements and kinds", () => {
  const danger = (engine, sql) => analyzeSql(engine, sql).dangerous;
  assert.deepEqual(danger("postgresql", "UPDATE t SET a = (SELECT b FROM u WHERE u.id = 1)"), ["update-without-where"]);
  assert.deepEqual(danger("postgresql", "UPDATE t SET a = 1 WHERE id IN (SELECT id FROM u)"), []);
  assert.deepEqual(danger("postgresql", "delete from t; truncate u; drop table v; alter table w add c int"), [
    "delete-without-where",
    "truncate",
    "drop",
    "alter",
  ]);
  assert.deepEqual(danger("postgresql", "WITH d AS (DELETE FROM t RETURNING id) SELECT * FROM d WHERE id > 1"), ["delete-without-where"]);
  assert.deepEqual(danger("postgresql", "EXPLAIN ANALYZE DELETE FROM t"), ["delete-without-where"]);
  assert.deepEqual(danger("postgresql", "EXPLAIN DELETE FROM t"), []);
  assert.deepEqual(danger("postgresql", "INSERT INTO t VALUES (1) ON CONFLICT (id) DO UPDATE SET a = 2"), []);
  assert.deepEqual(danger("mysql", "INSERT INTO t VALUES (1) ON DUPLICATE KEY UPDATE a = 2"), []);
  assert.deepEqual(danger("mysql", "SELECT * FROM t FOR UPDATE"), []);
  assert.deepEqual(danger("mysql", "GRANT SELECT, UPDATE, DELETE ON t TO u"), []);
  assert.deepEqual(danger("mysql", "CREATE TRIGGER x AFTER DELETE ON t FOR EACH ROW BEGIN DELETE FROM u; END"), []);
  assert.deepEqual(danger("mysql", "ALTER TABLE t DROP COLUMN c"), ["alter", "drop"]);
  assert.deepEqual(danger("mysql", "SELECT TRUNCATE(1.5, 0)"), []);
  assert.deepEqual(danger("sqlserver", "IF @x = 1 DELETE FROM t"), ["delete-without-where"]);
  assert.deepEqual(danger("sqlserver", "MERGE t USING s ON t.id = s.id WHEN MATCHED THEN DELETE;"), []);
  assert.deepEqual(danger("sqlserver", "DECLARE @n int; UPDATE TOP (5) t SET a = 1;"), ["update-without-where"]);
  assert.deepEqual(analyzeSql("postgresql", "(select 1); explain select 2; with x as (select 1) select 1").kinds, [
    "SELECT",
    "EXPLAIN",
    "WITH",
  ]);
});

test("parameterNames and bindParameters skip strings, comments, casts and assignments", () => {
  const sql = "SELECT :a, ':b', \"c:d\", x::int, :c, @v := 1, :a -- :d\n/* :e */ $$ :f $$ WHERE arr[1:n] = :g";
  assert.deepEqual(parameterNames(sql), ["a", "c", "g"]);
  const bound = bindParameters("SELECT * FROM t WHERE a = :a AND b = :b OR a = :a", { a: 1n, b: null });
  assert.deepEqual(bound, { sql: "SELECT * FROM t WHERE a = ? AND b = ? OR a = ?", parameters: [1n, null, 1n] });
  assert.throws(() => bindParameters("SELECT :missing", {}), /:missing/);
  assert.throws(() => bindParameters("SELECT :toString", {}), /:toString/);
  assert.deepEqual(bindParameters("SELECT 1", {}), { sql: "SELECT 1", parameters: [] });
});

test("explainStatements builds engine specific plans", () => {
  assert.equal(explainStatements("postgresql", "SELECT 1;  ", true).plan.sql, "EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) SELECT 1");
  assert.equal(explainStatements("postgresql", "SELECT 1", false).plan.sql, "EXPLAIN (FORMAT TEXT) SELECT 1");
  assert.equal(explainStatements("mysql", "SELECT 1", true).plan.sql, "EXPLAIN ANALYZE SELECT 1");
  assert.equal(explainStatements("mysql", "SELECT 1", false).plan.sql, "EXPLAIN FORMAT=TREE SELECT 1");
  assert.equal(explainStatements("mariadb", "SELECT 1", true).plan.sql, "ANALYZE SELECT 1");
  assert.equal(explainStatements("mariadb", "SELECT 1", false).plan.sql, "EXPLAIN SELECT 1");
  assert.equal(explainStatements("sqlite", "SELECT 1", true).plan.sql, "EXPLAIN QUERY PLAN SELECT 1");
  const plan = explainStatements("sqlserver", "SELECT 1;", false);
  assert.deepEqual(plan.before.map((s) => s.sql), ["SET SHOWPLAN_TEXT ON"]);
  assert.equal(plan.plan.sql, "SELECT 1");
  assert.deepEqual(plan.after.map((s) => s.sql), ["SET SHOWPLAN_TEXT OFF"]);
  assert.deepEqual(explainStatements("sqlserver", "SELECT 1", true).before[0], { sql: "SET STATISTICS PROFILE ON", parameters: [] });
});

test("errorOffset maps positions and lines", () => {
  assert.equal(errorOffset("postgresql", "SELECT\n  frm t", 'ERROR: syntax error at or near "frm"\n  Position: 10'), 9);
  assert.equal(errorOffset("postgresql", "SELECT '😀', frm", "ERROR: x\n  Position: 13"), 13);
  assert.equal(errorOffset("postgresql", "SELECT 1", "ERROR: x\n  Internal Position: 3"), null);
  assert.equal(errorOffset("mysql", "SELECT 1\nFROM tt WHERE", "syntax to use near 'WHERE' at line 2"), 17);
  assert.equal(errorOffset("mariadb", "SELECT 1\nFROM", "syntax to use near '' at line 2"), 13);
  assert.equal(errorOffset("mysql", "SELECT 1", "Unknown column 'x'"), null);
  assert.equal(errorOffset("sqlserver", "SELECT 1\nSELECT * FORM t", "Msg 102, Level 15, State 1, Line 2\nIncorrect syntax near 'FORM'."), 18);
  assert.equal(errorOffset("sqlserver", "SELECT 1\nSELECT 2", "Line 2: boom"), 9);
  assert.equal(errorOffset("sqlite", "SELECT 'frm', frm FROM t", 'near "frm": syntax error'), 14);
  assert.equal(errorOffset("sqlite", "SELECT 1", "no such table: t"), null);
});

test("formatSql lays out clauses and is idempotent", () => {
  const sql =
    "select a, count(*) from orders o left outer join customers c on c.id = o.cid " +
    "where o.total > 100 and o.d between 1 and 2 or not c.x group by a having count(*) > 1 order by 2 desc limit 5";
  const expected = [
    "SELECT a, COUNT(*)",
    "FROM orders o",
    "  LEFT OUTER JOIN customers c ON c.id = o.cid",
    "WHERE o.total > 100",
    "  AND o.d BETWEEN 1 AND 2",
    "  OR NOT c.x",
    "GROUP BY a",
    "HAVING COUNT(*) > 1",
    "ORDER BY 2 DESC",
    "LIMIT 5",
  ].join("\n");
  assert.equal(formatSql("postgresql", sql), expected);
  assert.equal(formatSql("postgresql", expected), expected);
});

test("formatSql indents subqueries, CTEs, CREATE TABLE and blocks", () => {
  const out = formatSql("postgresql", "with x as (select 1 as a) select * from x where a in (select a from y);");
  assert.equal(out, "WITH x AS (\n  SELECT 1 AS a\n)\nSELECT *\nFROM x\nWHERE a IN (\n  SELECT a\n  FROM y\n);");
  assert.equal(
    formatSql("mysql", "create table t (id int primary key, name varchar(20) not null)"),
    "CREATE TABLE t (\n  id int PRIMARY KEY,\n  name varchar(20) NOT NULL\n)",
  );
  assert.equal(
    formatSql("sqlserver", "if @a = 1 begin select 1; update t set x = 1 where y = 2; end"),
    "IF @a = 1 BEGIN\n  SELECT 1;\n  UPDATE t\n  SET x = 1\n  WHERE y = 2;\nEND",
  );
  const long = formatSql("postgresql", "select aaaaaaaaaa, bbbbbbbbbbbb, cccccccccccc, dddddddddddd, eeeeeeeeeeee, ffffffffffff from t");
  assert.equal(long, "SELECT\n  aaaaaaaaaa,\n  bbbbbbbbbbbb,\n  cccccccccccc,\n  dddddddddddd,\n  eeeeeeeeeeee,\n  ffffffffffff\nFROM t");
});

test("formatSql keeps strings, comments, casts, operators and function spacing intact", () => {
  const sql =
    "select 'a  b', \"Mixed Case\", x::int[], -1, a-1, j->>'k', count (*), f(x), t.* -- trailing\n" +
    "/* own line */ from t where id = :id and v = ? and s like 'x%' escape '!'";
  const out = formatSql("postgresql", sql);
  assert.equal(
    out,
    // The comment forces one item per line; the source glued "count (*)" with a space, so it keeps it.
    "SELECT\n  'a  b',\n  \"Mixed Case\",\n  x::int[],\n  -1,\n  a - 1,\n  j ->> 'k',\n  COUNT (*),\n  f(x),\n  t.* -- trailing\n" +
      "/* own line */\nFROM t\nWHERE id = :id\n  AND v = ?\n  AND s LIKE 'x%' ESCAPE '!'",
  );
  assert.equal(formatSql("postgresql", out), out);
  assert.equal(formatSql("mysql", "select x from t where y = 1 -- c\n;"), "SELECT x\nFROM t\nWHERE y = 1 -- c\n;");
  assert.equal(formatSql("postgresql", "select 1; -- after\nselect 2;\n"), "SELECT 1; -- after\n\nSELECT 2;\n");
  assert.equal(formatSql("postgresql", "-- just a comment"), "-- just a comment");
  assert.equal(formatSql("postgresql", ""), "");
  assert.equal(
    formatSql("postgresql", "select नाम, naïve from café"),
    "SELECT नाम, naïve\nFROM café",
    "identifiers with combining marks stay whole",
  );
});

test("formatSql preserves every token for awkward scripts", () => {
  const scripts = [
    ["mysql", "DELIMITER //\ncreate procedure p() begin declare x int; if x then select 1; end if; end//\nDELIMITER ;\nselect `a`, @v := 1, b'01', x'ff', _utf8mb4'x' from t"],
    ["sqlserver", "select top (5) [a b], N'x' from #tmp where @p = 1\nGO\nbegin try select 1; end try begin catch select 2; end catch"],
    ["postgresql", "create function f() returns int as $$ select 1 $$ language sql; select e'\\n', u&'\\0041', array[1,2][1], (select 1) union (select 2)"],
    ["sqlite", "insert into t default values; update t set a = case when b then 1 else 2 end; select * from (values (1),(2)) v"],
    ["postgresql", "select ((a + b) * c) / d, not exists (select 1), x is distinct from y, cast(a as text) from t"],
  ];
  for (const [engine, sql] of scripts) {
    const out = formatSql(engine, sql);
    const code = (s) =>
      lex(engine, s)
        .filter((t) => t.kind !== "space")
        .map((t) => (t.kind === "word" ? t.text.toUpperCase() : t.text));
    assert.deepEqual(code(out), code(sql), out);
    assert.equal(formatSql(engine, out), out, out);
  }
});
