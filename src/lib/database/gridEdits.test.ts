import { describe, expect, it } from "vitest";
import { previewEdits, saveGridEdits, type GridEdit, type GridTable, type Statement } from "./gridEdits.ts";

const table: GridTable = {
  schema: "public",
  name: "items",
  columns: [
    { name: "id", writable: true },
    { name: "name", writable: true },
    { name: "note", writable: true },
    { name: "total", writable: false },
  ],
  primaryKey: [0],
};
const original = [7n, "old", null, 3n];

describe("previewEdits", () => {
  it("renders the write statements with inlined literals per engine", () => {
    const edits: GridEdit[] = [
      { kind: "delete", original },
      { kind: "update", original, values: new Map([[1, "O'Brien"]]) },
      { kind: "insert", values: new Map<number, string | bigint | null>([[0, 8n], [2, null]]) },
    ];
    expect(previewEdits("postgresql", table, edits)).toEqual([
      'DELETE FROM "public"."items" WHERE "id" = 7;',
      'UPDATE "public"."items" SET "name" = \'O\'\'Brien\' WHERE "id" = 7;',
      'INSERT INTO "public"."items" ("id", "note") VALUES (8, NULL);',
    ]);
    expect(previewEdits("sqlserver", table, [edits[1]])).toEqual([
      "UPDATE [public].[items] SET [name] = N'O''Brien' WHERE [id] = 7;",
    ]);
    expect(previewEdits("mysql", table, [{ kind: "update", original, values: new Map([[1, "a\\b"]]) }])).toEqual([
      "UPDATE `public`.`items` SET `name` = 'a\\\\b' WHERE `id` = 7;",
    ]);
  });

  it("renders binary values, booleans and DEFAULT resets", () => {
    const edit: GridEdit = {
      kind: "update",
      original,
      values: new Map<number, Uint8Array | boolean>([[1, new Uint8Array([0xde, 0xad])], [2, true]]),
      defaults: new Set([1, 2]),
    };
    // A value set explicitly wins over a DEFAULT for the same column.
    expect(previewEdits("postgresql", table, [edit])).toEqual([
      'UPDATE "public"."items" SET "name" = \'\\xdead\'::bytea, "note" = TRUE WHERE "id" = 7;',
    ]);
    const reset: GridEdit = { kind: "update", original, values: new Map(), defaults: new Set([2]) };
    expect(previewEdits("mariadb", table, [reset])).toEqual(["UPDATE `public`.`items` SET `note` = DEFAULT WHERE `id` = 7;"]);
    expect(previewEdits("sqlserver", table, [{ kind: "insert", values: new Map([[1, new Uint8Array([1])]]) }])).toEqual([
      "INSERT INTO [public].[items] ([name]) VALUES (0x01);",
    ]);
  });

  it("skips updates that change nothing and inserts with only defaults use DEFAULT VALUES", () => {
    expect(previewEdits("postgresql", table, [{ kind: "update", original, values: new Map([[1, "old"]]) }])).toEqual([]);
    expect(previewEdits("sqlite", table, [{ kind: "insert", values: new Map() }])).toEqual([
      'INSERT INTO "public"."items" DEFAULT VALUES;',
    ]);
  });

  it("rejects the same invalid edits as saving", () => {
    expect(() => previewEdits("postgresql", table, [{ kind: "update", original, values: new Map([[3, 1n]]) }])).toThrow(/read-only/);
    expect(() => previewEdits("postgresql", { ...table, primaryKey: [] }, [{ kind: "delete", original }])).toThrow(/primary key/);
    expect(() => previewEdits("sqlite", table, [{ kind: "update", original, values: new Map(), defaults: new Set([2]) }])).toThrow(/SQLite/);
  });
});

describe("saveGridEdits with defaults", () => {
  it("re-reads the row and resets the column to DEFAULT", async () => {
    const executed: Statement[] = [];
    await saveGridEdits(
      {
        engine: "postgresql",
        writeTransaction: (work) =>
          work({
            rows: async (statement) => {
              executed.push(statement);
              return [original];
            },
            execute: async (statement) => {
              executed.push(statement);
              return 1;
            },
          }),
      },
      table,
      [{ kind: "update", original, values: new Map(), defaults: new Set([2]) }],
    );
    expect(executed.map((s) => s.sql)).toEqual([
      'SELECT "id", "name", "note", "total" FROM "public"."items" WHERE "id" = $1 FOR UPDATE',
      'UPDATE "public"."items" SET "note" = DEFAULT WHERE "id" = $1',
    ]);
    expect(executed[1].parameters).toEqual([7n]);
  });
});
