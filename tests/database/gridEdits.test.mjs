import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { saveGridEdits } from "../../src/lib/database/gridEdits.ts";

const table = {
  schema: "main",
  name: 'customer "notes"',
  columns: ["tenant", "id", "note", "photo", "revision"].map((name) => ({
    name,
    writable: name !== "revision",
  })),
  primaryKey: [0, 1],
};
const name = '"customer ""notes"""';
const select =
  "SELECT tenant, id, note, photo, revision FROM " +
  name +
  " ORDER BY tenant, id";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "voltius-grid-"));
  const path = join(dir, "grid.sqlite");
  const db = new DatabaseSync(path);
  const other = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE " +
      name +
      " (tenant TEXT, id INTEGER, note TEXT, photo BLOB, revision INTEGER GENERATED ALWAYS AS (length(note)) STORED, PRIMARY KEY (tenant,id))",
  );
  const add = db.prepare(
    "INSERT INTO " + name + " (tenant,id,note,photo) VALUES (?,?,?,?)",
  );
  for (const tenant of ["a", "b"])
    add.run(tenant, 1, null, new Uint8Array([0, 1, 255]));
  t.after(() => {
    other.close();
    db.close();
    rmSync(dir, { recursive: true });
  });
  const read = (sql, args = []) => {
    const stmt = db.prepare(sql);
    stmt.setReturnArrays(true);
    return stmt.all(...args);
  };
  const tx = {
    rows: async ({ sql, parameters }) => read(sql, parameters),
    execute: async ({ sql, parameters }) =>
      db.prepare(sql).run(...parameters).changes,
  };
  const connection = {
    engine: "sqlite",
    writeTransaction: async (run) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await run(tx);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { connection, read: () => read(select), other };
}
const change = (original, value) => ({
  kind: "update",
  original,
  values: new Map([[2, value]]),
});

test("composite key targets one row and preserves arbitrary text, null and binary values", async (t) => {
  const { connection, read } = fixture(t);
  const [a, b] = read();
  const note = "O'Brien\n— \u{1f419}";
  await saveGridEdits(connection, table, [change(a, note)]);
  assert.equal(read()[0][2], note);
  assert.deepEqual(read()[1], b);
  await saveGridEdits(connection, table, [
    { kind: "delete", original: read()[0] },
  ]);
  assert.deepEqual(read(), [b]);
});

test("a stale edit rolls the entire batch back across two real connections", async (t) => {
  const { connection, read, other } = fixture(t);
  const [a, b] = read();
  other
    .prepare("UPDATE " + name + " SET note=? WHERE tenant=?")
    .run("remote", "b");
  await assert.rejects(
    saveGridEdits(connection, table, [change(a, "first"), change(b, "lost")]),
    /Row changed/,
  );
  assert.equal(read()[0][2], null);
  assert.equal(read()[1][2], "remote");
});

test("a deleted row or a changed binary cell causes a conflict", async (t) => {
  const { connection, read, other } = fixture(t);
  const [a, b] = read();
  other.prepare("DELETE FROM " + name + " WHERE tenant=?").run("a");
  other
    .prepare("UPDATE " + name + " SET photo=? WHERE tenant=?")
    .run(new Uint8Array([9]), "b");
  for (const original of [a, b]) {
    await assert.rejects(
      saveGridEdits(connection, table, [{ kind: "delete", original }]),
      /Row changed/,
    );
  }
  assert.equal(read().length, 1);
});

test("invalid identity, missing projection and writes to generated columns fail", async (t) => {
  const { connection, read } = fixture(t);
  const [a] = read();
  await assert.rejects(
    saveGridEdits(connection, { ...table, primaryKey: [] }, [change(a, "x")]),
    /primary key/,
  );
  await assert.rejects(
    saveGridEdits(connection, table, [change([], "x")]),
    /Incomplete/,
  );
  await assert.rejects(
    saveGridEdits(connection, table, [change([null, ...a.slice(1)], "x")]),
    /nullable/,
  );
  for (const index of [4, 33, 1.5]) {
    await assert.rejects(
      saveGridEdits(connection, table, [
        { kind: "update", original: a, values: new Map([[index, 0]]) },
      ]),
    );
  }
  assert.deepEqual(read()[0], a);
});

test("inserts preserve defaults and roll back earlier inserts on a constraint failure", async (t) => {
  const { connection, read } = fixture(t);
  const insert = {
    kind: "insert",
    values: new Map([
      [0, "c"],
      [1, 2],
      [2, "new"],
    ]),
  };
  await assert.rejects(
    saveGridEdits(connection, table, [insert, insert]),
    /UNIQUE/,
  );
  assert.equal(read().length, 2);
  await saveGridEdits(connection, table, [insert]);
  assert.deepEqual(read()[2], ["c", 2, "new", null, 3]);
});

test("a competing writer cannot slip between checking the snapshot and updating", async (t) => {
  const { connection, read, other } = fixture(t);
  const [a] = read();
  const racingConnection = {
    ...connection,
    writeTransaction: (run) =>
      connection.writeTransaction((tx) =>
        run({
          ...tx,
          rows: async (q) => {
            const snapshot = await tx.rows(q);
            assert.throws(
              () =>
                other
                  .prepare("UPDATE " + name + " SET note=? WHERE tenant=?")
                  .run("race", "a"),
              /locked/,
            );
            return snapshot;
          },
        }),
      ),
  };
  await saveGridEdits(racingConnection, table, [change(a, "saved")]);
  assert.equal(read()[0][2], "saved");
});

for (const [engine, schema, column, lock, expected] of [
  ["postgresql", '"a"""', '"id"', " FOR UPDATE", "$2"],
  ["mysql", "`a``b`", "`id`", " FOR UPDATE", "?"],
  ["mariadb", "`a``b`", "`id`", " FOR UPDATE", "?"],
  ["sqlserver", "[a]]b]", "[id]", " WITH (UPDLOCK, HOLDLOCK)", "@P2"],
]) {
  test(
    engine + " uses its row lock, identifier quoting and bound values",
    async () => {
      const statements = [];
      const original = ["old", 123];
      const tx = {
        rows: async (q) => {
          statements.push(q);
          return [original];
        },
        execute: async (q) => {
          statements.push(q);
          return 1;
        },
      };
      const data =
        engine === "sqlserver" ? "a]b" : engine === "postgresql" ? 'a"' : "a`b";
      await saveGridEdits(
        { engine, writeTransaction: (run) => run(tx) },
        {
          schema: data,
          name: "items",
          columns: [
            { name: "label", writable: true },
            { name: "id", writable: true },
          ],
          primaryKey: [1],
        },
        [{ kind: "update", original, values: new Map([[0, "new value"]]) }],
      );
      assert.ok(statements[0].sql.includes(schema));
      assert.ok(statements[0].sql.includes(lock));
      assert.ok(statements[1].sql.endsWith(column + " = " + expected));
      assert.deepEqual(statements[0].parameters, [123]);
      assert.deepEqual(statements[1].parameters, ["new value", 123]);
      assert.ok(!statements[1].sql.includes("new value"));
    },
  );
}
