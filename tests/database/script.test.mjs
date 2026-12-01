import assert from "node:assert/strict";
import { test } from "node:test";
import { scriptBatches } from "../../src/lib/database/script.ts";

test("PostgreSQL preserves function bodies, escape strings and nested comments", () => {
  const statements = [
    "CREATE FUNCTION f() RETURNS void AS $body$ BEGIN PERFORM ';'; END; $body$ LANGUAGE plpgsql",
    "SELECT E'a\\';b'",
    "/* outer /* nested */ ; */ SELECT 4",
  ];
  assert.deepEqual(
    scriptBatches("postgresql", statements.join(";\n") + ";\n-- done"),
    statements,
  );
});
test("T-SQL only splits GO on a separate line outside quoted text", () => {
  const first = "SELECT 'abc\nGO\nxyz';\nSELECT [GO]]col] FROM t;";
  assert.deepEqual(
    scriptBatches("sqlserver", first + "\n GO -- split\r\nSELECT 3;"),
    [first, "SELECT 3;"],
  );
  assert.throws(
    () => scriptBatches("sqlserver", "SELECT 1\nGO 3"),
    /repeat counts/,
  );
});
test("MariaDB custom delimiters preserve internal semicolons and comments", () => {
  const body = "CREATE PROCEDURE p() BEGIN SELECT ';'; END";
  assert.deepEqual(
    scriptBatches(
      "mysql",
      "DELIMITER //\n" + body + "//\nDELIMITER ;\n/*!40000 SELECT 4 */;",
    ),
    [body, "/*!40000 SELECT 4 */"],
  );
  assert.throws(
    () => scriptBatches("mariadb", "SELECT 1; SELECT 'incomplete"),
    /Unterminated/,
  );
});
