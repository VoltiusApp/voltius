import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  schemaStatement,
  catalogReport,
  catalogSections,
} from "../../src/lib/database/schema.ts";
test("schema tools create and inspect quoted tables, indexes, views and columns", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ddl = (change) =>
      db.exec(schemaStatement("sqlite", "main", 'sales" ledger', change));
    const id = { name: "id", type: "integer", primary: true, required: true };
    ddl({ kind: "table", columns: [id] });
    ddl({
      kind: "column",
      column: {
        name: "full name",
        type: "text",
        primary: false,
        required: false,
      },
    });
    ddl({
      kind: "index",
      index: "by name",
      columns: ["full name"],
      unique: true,
    });
    ddl({ kind: "view", view: "names", columns: ["id", "full name"] });
    for (const s of catalogSections) {
      const q = catalogReport("sqlite", s);
      if (q) db.prepare(q.sql).all();
    }
    assert.ok(
      db
        .prepare(catalogReport("sqlite", "Indexes").sql)
        .all()
        .some((r) => r.name === "by name"),
    );
    assert.deepEqual(db.prepare("SELECT * FROM names").all(), []);
    assert.throws(
      () =>
        schemaStatement("sqlite", "main", "t", {
          kind: "table",
          columns: [id, id],
        }),
      /distinct/,
    );
  } finally {
    db.close();
  }
});
