import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { delimiter } from "node:path";
import {
  describeTable,
  listObjects,
  pageQuery,
  tableInfo,
} from "../src/lib/database/catalog.ts";
import { saveGridEdits } from "../src/lib/database/gridEdits.ts";
import { importCsv } from "../src/lib/database/csv.ts";
import { insertScript } from "../src/lib/database/sqlExport.ts";
import { importTypedRows } from "../src/lib/database/typedImport.ts";
import {
  catalogReport,
  catalogSections,
  schemaStatement,
} from "../src/lib/database/schema.ts";

const engine = process.argv[2];
const classpath = [
  "database-jdbc/target/classes",
  "database-jdbc/target/drivers/*",
].join(delimiter);
const child = spawn(
  "database-jdbc/target/runtime/bin/java",
  ["-cp", classpath, "app.voltius.database.JdbcWorker"],
  { stdio: ["pipe", "pipe", "inherit"] },
);
const exited = once(child, "exit"),
  lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
async function request(data) {
  child.stdin.write(JSON.stringify(data) + "\n");
  const { done, value } = await lines.next();
  if (done) throw Error("Worker closed its pipe");
  const reply = JSON.parse(value);
  if (reply.error) throw Error(reply.error);
  return reply.ok;
}
const encode = (v) =>
  v === null
    ? { type: "null" }
    : { type: typeof v === "bigint" ? "integer" : "text", value: String(v) };
const decode = (c) =>
  c.type === "null" ? null : c.type === "integer" ? BigInt(c.value) : c.value;
async function query({ sql, parameters = [] }) {
  const sets = await request({
    op: "query",
    sql,
    parameters: parameters.map(encode),
  });
  return sets.map((s) => ({
    ...s,
    rows: s.rows.map((row) => row.map(decode)),
  }));
}
const connection = {
  engine,
  positionalParameters: true,
  async writeTransaction(run) {
    await request({ op: "begin" });
    try {
      const value = await run({
        rows: async (q) => (await query(q))[0].rows,
        execute: async (q) => (await query(q))[0].affected,
      });
      await request({ op: "commit" });
      return value;
    } catch (e) {
      await request({ op: "rollback" });
      throw e;
    }
  },
};
const timeout = setTimeout(() => child.kill(), 60_000);
try {
  const login = await request({
    engine,
    host: "localhost",
    port: Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    caPem: await readFile(process.env.DB_TEST_CA, "utf8"),
  });
  assert.ok(login.version, "The login reply lacks the server version");
  const name = "voltius_workbench_check";
  await query({
    sql:
      "CREATE TABLE " + name + " (id BIGINT PRIMARY KEY, label VARCHAR(100))",
  });
  try {
    const [set] = await query(listObjects(engine, name));
    const row = set.rows.find((r) => r[1] === name);
    assert.ok(row, "Table missing from the catalog");
    const object = {
      schema: String(row[0]),
      name,
      kind: String(row[2]),
      editable: Number(row[3]) === 1,
    };
    assert.equal(object.editable, true);
    const [cols] = await query(describeTable(engine, object));
    const info = tableInfo(object, cols.rows);
    assert.deepEqual(info.primaryKey, [0]);
    const ddl = (change) =>
      query({ sql: schemaStatement(engine, object.schema, name, change) });
    await ddl({
      kind: "index",
      index: "voltius by label",
      columns: ["label"],
      unique: false,
    });
    await ddl({
      kind: "view",
      view: "voltius_fixture_view",
      columns: ["id", "label"],
    });
    try {
      for (const section of catalogSections)
        await query(catalogReport(engine, section));
    } finally {
      await query({
        sql: schemaStatement(engine, object.schema, "voltius_fixture_view", {
          kind: "drop view",
        }),
      });
    }
    await query({
      sql:
        engine === "sqlserver"
          ? "BEGIN TRANSACTION"
          : engine === "postgresql"
            ? "BEGIN"
            : "START TRANSACTION",
    });
    await query({
      sql: "INSERT INTO " + name + " (id,label) VALUES (9,'manual')",
    });
    await assert.rejects(request({ op: "begin" }), /Transaction already open/);
    await query({ sql: "ROLLBACK" });
    assert.deepEqual((await query(pageQuery(engine, info, 0)))[0].rows, []);
    await saveGridEdits(
      connection,
      info,
      importCsv('id,label\r\n123,"Ada, Jr."\r\n', info, false),
    );
    const [page] = await query(
      pageQuery(engine, info, 0, {
        filterColumn: 1,
        contains: "Ada",
        sort: 1,
        descending: true,
      }),
    );
    assert.deepEqual(page.rows, [[123n, "Ada, Jr."]]);
    const original = page.rows[0];
    await saveGridEdits(connection, info, [
      { kind: "update", original, values: new Map([[1, "Changed"]]) },
    ]);
    await assert.rejects(
      saveGridEdits(connection, info, [{ kind: "delete", original }]),
      /Row changed/,
    );
    await saveGridEdits(connection, info, [
      { kind: "delete", original: [123n, "Changed"] },
    ]);
    await query({ sql: insertScript(engine, info, [original]) });
    assert.deepEqual((await query(pageQuery(engine, info, 0)))[0].rows, [
      original,
    ]);
    const values = Array.from(
      { length: 600 },
      (_, i) => "(" + String(i + 1000) + ",'=A1')",
    ).join(",");
    const [bulk] = await query({
      sql: "INSERT INTO " + name + " (id,label) VALUES " + values,
    });
    assert.equal(bulk.affected, 600);
    const limited = async (maxRows) =>
      (
        await request({
          op: "query",
          sql: "SELECT id FROM " + name,
          parameters: [],
          maxRows,
        })
      )[0];
    const [few, all] = [await limited(10), await limited(1000)];
    assert.deepEqual(
      [few.rows.length, few.truncated, all.rows.length, all.truncated],
      [10, true, 601, false],
    );
    // A cancel line interrupts the running request; it is never answered itself.
    const sleep =
      {
        postgresql: "SELECT pg_sleep(20)",
        sqlserver: "WAITFOR DELAY '00:00:20'",
      }[engine] ?? "SELECT SLEEP(20)";
    const started = Date.now();
    child.stdin.write(
      JSON.stringify({ op: "query", sql: sleep, parameters: [], seq: 41 }) + "\n",
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    child.stdin.write(JSON.stringify({ op: "cancel", seq: 41 }) + "\n");
    const interrupted = JSON.parse((await lines.next()).value);
    assert.ok(Date.now() - started < 15_000, "Cancel did not stop the statement");
    // MySQL reports an interrupted SLEEP() as a normal result.
    assert.ok(interrupted.error || engine === "mysql" || engine === "mariadb");
    assert.equal((await query({ sql: "SELECT 1" }))[0].rows.length, 1);
    const dir = await mkdtemp(join(tmpdir(), "voltius-export-"));
    try {
      for (const format of ["csv", "ndjson"]) {
        const path = join(dir, "export." + format);
        await writeFile(path, "");
        assert.equal(
          await request({
            op: "export",
            path,
            format,
            schema: object.schema,
            table: name,
          }),
          601,
        );
        const content = await readFile(path, "utf8");
        assert.equal(content.trimEnd().split("\n").length, 602);
        if (format === "csv") assert.ok(content.includes('"\'=A1"'));
        else {
          const edits = importTypedRows(content, info, false);
          assert.equal(edits.length, 601);
          const keep = edits.find((e) => e.values.get(0) === 123n);
          assert.ok(keep);
          await query({ sql: "DELETE FROM " + name + " WHERE id=123" });
          await saveGridEdits(connection, info, [keep]);
          assert.deepEqual(
            (
              await query(
                pageQuery(engine, info, 0, {
                  filterColumn: 1,
                  contains: "Ada",
                }),
              )
            )[0].rows,
            [original],
          );
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  } finally {
    await query({ sql: "DROP TABLE " + name });
  }
  console.log(
    "Workbench catalog, paging, filter, CSV, grid conflict and SQL export round trip passed for " +
      engine,
  );
} finally {
  child.stdin.end();
  await exited;
  clearTimeout(timeout);
}
