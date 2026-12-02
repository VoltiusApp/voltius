import { describe, expect, it } from "vitest";
import type { DatabaseEngine } from "../gridEdits";
import { transactionEffect, type TransactionEffect } from "./transactionControl";

type Case = [sql: string, effect: TransactionEffect | null];

function check(engine: DatabaseEngine, cases: Case[]) {
  for (const [sql, effect] of cases) expect(transactionEffect(engine, sql), `${engine}: ${sql}`).toBe(effect);
}

describe("transactionEffect", () => {
  it("PostgreSQL: transaction statements, not PL/pgSQL or function bodies", () => {
    check("postgresql", [
      ["BEGIN", "begin"],
      ["begin;", "begin"],
      ["-- start\nBEGIN ISOLATION LEVEL SERIALIZABLE", "begin"],
      ["BEGIN WORK", "begin"],
      ["START TRANSACTION READ ONLY", "begin"],
      ["COMMIT", "commit"],
      ["commit work", "commit"],
      ["END", "commit"],
      ["END TRANSACTION", "commit"],
      ["COMMIT AND NO CHAIN", "commit"],
      ["COMMIT AND CHAIN", "begin"],
      ["ROLLBACK", "rollback"],
      ["ABORT", "rollback"],
      ["ROLLBACK AND CHAIN", "begin"],
      ["ROLLBACK TO SAVEPOINT a", null],
      ["ROLLBACK TO a", null],
      ["ROLLBACK WORK TO SAVEPOINT a", null],
      ["SAVEPOINT a", null],
      ["RELEASE SAVEPOINT a", null],
      ["COMMIT PREPARED 'tx1'", null],
      ["ROLLBACK PREPARED 'tx1'", null],
      ["PREPARE TRANSACTION 'tx1'", "commit"],
      ["DO $$ BEGIN PERFORM 1; END $$", null],
      ["CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $$ BEGIN RETURN 1; END $$", null],
      ["CREATE FUNCTION f() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; END", null],
      ["CREATE TABLE t (a int)", null],
      ["SELECT 'BEGIN'", null],
      ["UPDATE t SET a = 1", null],
      ["BEGIN; UPDATE t SET a = 1; COMMIT", "commit"],
      ["", null],
    ]);
  });

  it("MySQL: transaction statements and implicit commits", () => {
    check("mysql", [
      ["BEGIN", "begin"],
      ["BEGIN WORK;", "begin"],
      ["START TRANSACTION WITH CONSISTENT SNAPSHOT", "begin"],
      ["COMMIT", "commit"],
      ["COMMIT WORK AND CHAIN", "begin"],
      ["ROLLBACK", "rollback"],
      ["ROLLBACK WORK", "rollback"],
      ["ROLLBACK TO SAVEPOINT s1", null],
      ["ROLLBACK WORK TO s1", null],
      ["SAVEPOINT s1", null],
      ["RELEASE SAVEPOINT s1", null],
      ["CREATE TABLE t (a int)", "implicit-commit"],
      ["CREATE INDEX i ON t (a)", "implicit-commit"],
      ["ALTER TABLE t ADD b int", "implicit-commit"],
      ["DROP TABLE t", "implicit-commit"],
      ["RENAME TABLE a TO b", "implicit-commit"],
      ["TRUNCATE TABLE t", "implicit-commit"],
      ["CREATE USER bob", "implicit-commit"],
      ["GRANT SELECT ON db.* TO bob", "implicit-commit"],
      ["SET PASSWORD FOR bob = 'x'", "implicit-commit"],
      ["LOCK TABLES t WRITE", "implicit-commit"],
      ["ANALYZE TABLE t", "implicit-commit"],
      ["OPTIMIZE TABLE t", "implicit-commit"],
      ["FLUSH PRIVILEGES", "implicit-commit"],
      ["START REPLICA", "implicit-commit"],
      ["CREATE PROCEDURE p() BEGIN COMMIT; END", "implicit-commit"],
      ["CREATE TEMPORARY TABLE t (a int)", null],
      ["DROP TEMPORARY TABLE t", null],
      ["RESET PERSIST", null],
      ["SET autocommit = 1", null],
      ["INSERT INTO t VALUES (1)", null],
      ["SELECT 1", null],
      ["END", null],
      ["START TRANSACTION; CREATE TABLE t (a int)", "implicit-commit"],
    ]);
  });

  it("MariaDB: compound statements and ANALYZE SELECT are no transaction statements", () => {
    check("mariadb", [
      ["BEGIN", "begin"],
      ["BEGIN NOT ATOMIC SELECT 1; END", null],
      ["ANALYZE SELECT * FROM t", null],
      ["CREATE OR REPLACE TEMPORARY TABLE t (a int)", null],
      ["CREATE OR REPLACE TABLE t (a int)", "implicit-commit"],
      ["ROLLBACK", "rollback"],
    ]);
  });

  it("SQLite: BEGIN variants, END and savepoints", () => {
    check("sqlite", [
      ["BEGIN", "begin"],
      ["BEGIN IMMEDIATE TRANSACTION", "begin"],
      ["BEGIN EXCLUSIVE", "begin"],
      ["COMMIT TRANSACTION", "commit"],
      ["END", "commit"],
      ["ROLLBACK", "rollback"],
      ["ROLLBACK TRANSACTION TO SAVEPOINT a", null],
      ["SAVEPOINT a", null],
      ["RELEASE a", null],
      ["CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE x SET a = 1; END", null],
      ["CREATE TABLE t (a)", null],
    ]);
  });

  it("SQL Server: BEGIN TRAN versus BEGIN … END blocks", () => {
    check("sqlserver", [
      ["BEGIN TRAN", "begin"],
      ["BEGIN TRANSACTION t1", "begin"],
      ["BEGIN DISTRIBUTED TRANSACTION", "begin"],
      ["BEGIN SELECT 1 END", null],
      ["BEGIN TRY SELECT 1 END TRY BEGIN CATCH SELECT 2 END CATCH", null],
      ["COMMIT", "commit"],
      ["COMMIT TRAN", "commit"],
      ["COMMIT TRANSACTION t1", "commit"],
      ["ROLLBACK", "rollback"],
      ["ROLLBACK TRAN", "rollback"],
      ["ROLLBACK WORK", "rollback"],
      ["ROLLBACK TRANSACTION\nUPDATE t SET a = 1", "rollback"],
      ["ROLLBACK TRAN sp1", null],
      ["SAVE TRANSACTION sp1", null],
      ["IF @@TRANCOUNT > 0 ROLLBACK", "rollback"],
      ["BEGIN TRAN\nUPDATE t SET a = 1\nCOMMIT", "commit"],
      ["DECLARE @x int = 1; BEGIN TRAN; UPDATE t SET a = @x", "begin"],
      ["IF 1 = 1 BEGIN BEGIN TRAN; UPDATE t SET a = 1; END", "begin"],
      ["CREATE PROCEDURE p AS BEGIN BEGIN TRAN; COMMIT; END", null],
      ["CREATE OR ALTER PROCEDURE p AS BEGIN TRAN", null],
      ["CREATE TABLE t (a int)", null],
      ["SELECT 'COMMIT' AS x", null],
    ]);
  });
});
