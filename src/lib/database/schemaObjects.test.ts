import { describe, expect, it } from "vitest";
import type { DbColumnNode, DbSchemaNode, DbTableDetails } from "@/services/database";
import {
  findObject, objectDetail, objectIcon, objectId, objectKey, objectLabel, objectRef, refKey, sameObject, schemaFolders, schemaObjects, signature,
  tableFolders, tableTriggers, type SchemaObject,
} from "./schemaObjects";
import { schemaNode, tableNode } from "./schemaTestFixtures";

const column: DbColumnNode = { name: "id", type_name: "int", nullable: false, primary_key: true, generated: false, comparable: true };

const schema: DbSchemaNode = {
  name: "public",
  tables: [
    tableNode("users", { columns: [column] }),
    tableNode("audit_log", { columns: [column] }),
    tableNode("active_users", { kind: "view", columns: [column] }),
  ],
  routines: [
    { name: "f", kind: "function", arguments: "a integer", returns: "integer" },
    { name: "f", kind: "function", arguments: "a text", returns: "text" },
    { name: "purge", kind: "procedure", arguments: null, returns: null },
  ],
  triggers: [{ name: "audit_users", table: "users", timing: "BEFORE INSERT" }],
  sequences: [{ name: "users_id_seq", type_name: "bigint" }],
};

const empty = schemaNode({ name: "main" });

describe("schemaFolders", () => {
  it("orders folders and opens only tables and views", () => {
    const folders = schemaFolders(schema);
    expect(folders.map((f) => f.kind)).toEqual(["table", "view", "routine", "trigger", "sequence"]);
    expect(folders.map((f) => f.defaultOpen)).toEqual([true, true, false, false, false]);
    expect(folders.map((f) => f.items.length)).toEqual([2, 1, 3, 1, 1]);
  });

  it("omits empty folders but keeps Tables without a needle", () => {
    expect(schemaFolders(empty).map((f) => f.kind)).toEqual(["table"]);
    expect(schemaFolders(undefined).map((f) => f.kind)).toEqual(["table"]);
    expect(schemaFolders(empty, "x")).toEqual([]);
  });

  it("filters every kind by the needle, ignoring case", () => {
    const folders = schemaFolders(schema, "AUD");
    expect(folders.map((f) => [f.kind, f.items.map(objectLabel)])).toEqual([
      ["table", ["audit_log"]],
      ["trigger", ["audit_users"]],
    ]);
  });
});

describe("object keys", () => {
  const tree = { schemas: [schema] };

  it("find every object of a tree again by its key", () => {
    for (const o of schemaObjects(schema)) expect(findObject(tree, objectKey(o, "shop"))).toEqual(o);
  });

  it("tell overloads, databases and table from view apart", () => {
    const [, , , f1, f2] = schemaObjects(schema);
    expect(sameObject(objectKey(f1, null), objectKey(f2, null))).toBe(false);
    expect(sameObject(objectKey(f1, null), objectKey(f1, "shop"))).toBe(false);
    expect(findObject(tree, { ...objectKey(schemaObjects(schema)[0], null), kind: "view" })).toBeNull();
    expect(findObject(null, objectKey(f1, null))).toBeNull();
  });

  it("key a definition's object as its tree node", () => {
    const [, , , f1, , purge, trigger, sequence] = schemaObjects(schema);
    for (const o of [f1, purge, trigger, sequence]) expect(refKey(objectRef(o)!, "shop")).toEqual(objectKey(o, "shop"));
    expect(objectKey(trigger, null)).toEqual({ database: null, schema: "public", kind: "trigger", name: "audit_users", arguments: null, table: "users" });
  });
});

describe("object helpers", () => {
  const [f1, , purge] = schemaFolders(schema)[2].items;
  const [trigger] = schemaFolders(schema)[3].items;
  const [sequence] = schemaFolders(schema)[4].items;

  it("labels overloads with their arguments", () => {
    expect(objectLabel(f1)).toBe("f(a integer)");
    expect(objectLabel(purge)).toBe("purge");
    expect(signature({ name: "g", arguments: "" })).toBe("g()");
    expect(signature({ name: "t", arguments: null })).toBe("t");
  });

  it("identifies objects by kind, schema, signature and a trigger's table", () => {
    expect(objectId(f1)).toBe("function:public.f(a integer)");
    expect(objectId(purge)).toBe("procedure:public.purge");
    expect(objectId(trigger)).toBe("trigger:public.audit_users@users");
    expect(objectId(sequence)).toBe("sequence:public.users_id_seq");
    const procedureF: SchemaObject = { kind: "routine", schema: "public", node: { name: "f", kind: "procedure", arguments: "a integer", returns: null } };
    expect(objectId(procedureF)).not.toBe(objectId(f1));
  });

  it("picks icons and details per kind", () => {
    expect(objectIcon(f1)).toBe("lucide:square-function");
    expect(objectIcon(purge)).toBe("lucide:workflow");
    expect(objectIcon(trigger)).toBe("lucide:zap");
    expect(objectIcon(sequence)).toBe("lucide:list-ordered");
    expect(objectIcon(schemaFolders(schema)[1].items[0])).toBe("lucide:eye");
    expect(objectDetail(f1)).toBe("integer");
    expect(objectDetail(trigger)).toBe("users");
    expect(objectDetail(trigger, true)).toBe("BEFORE INSERT · users");
    const untimed: SchemaObject = { kind: "trigger", schema: "main", node: { name: "t", table: "orders", timing: "" } };
    expect(objectDetail(untimed, true)).toBe("orders");
    expect(objectDetail(f1, true)).toBe("integer");
    expect(objectDetail(sequence)).toBe("bigint");
    expect(objectDetail(schemaFolders(schema)[0].items[0])).toBeNull();
  });

  it("builds a definition ref, carrying the table for a trigger and none for tables", () => {
    expect(objectRef(trigger)).toEqual({ schema: "public", name: "audit_users", kind: "trigger", arguments: null, table: "users" });
    expect(objectRef(f1)).toEqual({ schema: "public", name: "f", kind: "function", arguments: "a integer", table: null });
    expect(objectRef(schemaFolders(schema)[0].items[0])).toBeNull();
  });
});

describe("tableFolders", () => {
  const details: DbTableDetails = {
    columns: [],
    indexes: [{ name: "orders_pkey", columns: ["id"], unique: true, primary: true, method: "btree", definition: null, included: [], filter: null }],
    constraints: [
      { name: "orders_pkey", kind: "primary_key", columns: ["id"], definition: "PRIMARY KEY (id)", references: null },
      {
        name: "orders_user_fk", kind: "foreign_key", columns: ["user_id"], definition: "FOREIGN KEY (user_id) REFERENCES users(id)",
        references: { schema: "public", table: "users", columns: ["id"], on_delete: null, on_update: null },
      },
      { name: "orders_total_ck", kind: "check", columns: [], definition: "CHECK (total >= 0)", references: null },
    ],
    comment: null,
    ddl: "",
  };

  it("splits keys, indexes and checks and drops empty triggers", () => {
    const folders = tableFolders(details, []);
    expect(folders.map((f) => [f.kind, f.items.length])).toEqual([["keys", 2], ["indexes", 1], ["checks", 1]]);
  });

  it("describes a foreign key and links its target", () => {
    const fk = tableFolders(details, [])[0].items[1];
    expect(fk.detail).toBe("user_id → users(id)");
    expect(fk.references).toEqual({ schema: "public", table: "users" });
  });

  it("leaves the parentheses off a foreign key without referenced columns", () => {
    const bare: DbTableDetails = {
      ...details,
      constraints: [{ name: "fk", kind: "foreign_key", columns: ["user_id"], definition: "", references: { schema: "public", table: "users", columns: [], on_delete: null, on_update: null } }],
    };
    expect(tableFolders(bare, [])[0].items[0].detail).toBe("user_id → users");
  });

  it("leaves an unnamed constraint without a label", () => {
    const unnamed: DbTableDetails = { ...details, constraints: [{ name: null, kind: "unique", columns: ["code"], definition: "UNIQUE (code)", references: null }] };
    expect(tableFolders(unnamed, [])[0].items[0]).toMatchObject({ key: "#0", label: null, detail: "code" });
  });

  it("lists the given triggers", () => {
    const trigger = { name: "orders_audit", table: "orders", timing: "AFTER UPDATE" };
    const folders = tableFolders(details, [trigger]);
    expect(folders[folders.length - 1]).toMatchObject({ kind: "triggers", items: [{ label: "orders_audit", detail: "AFTER UPDATE", trigger }] });
  });
});

describe("tableTriggers", () => {
  it("keeps the triggers on one table", () => {
    expect(tableTriggers(schema, "users").map((t) => t.name)).toEqual(["audit_users"]);
    expect(tableTriggers(schema, "audit_log")).toEqual([]);
    expect(tableTriggers(undefined, "users")).toEqual([]);
  });
});
