// @vitest-environment jsdom
import { expect, test } from "vitest";
import type { TFunction } from "i18next";
import { savedObject, savedObjectText } from "./savedObjects";
import { tableObjectKey, type DbObjectKey } from "./schemaObjects";
import { dbSession, loaded, schemaNode, tableNode } from "./schemaTestFixtures";

const shop = loaded({
  schemas: [schemaNode({ tables: [tableNode("orders")], routines: [{ name: "f", kind: "procedure", arguments: null, returns: null }] })],
});
const orders = (database: string | null) => tableObjectKey({ schema: "public", table: "orders" }, "table", database);
const routine: DbObjectKey = { database: null, schema: "public", kind: "routine", name: "f", arguments: null, table: null };

test("a saved object resolves to its loaded node", () => {
  const s = dbSession({ schemas: { "": shop } });
  expect(savedObject(s, orders(null))).toMatchObject({ state: "found", object: { kind: "table", node: { name: "orders" } } });
  expect(savedObject(s, routine).object).toMatchObject({ kind: "routine", node: { kind: "procedure" } });
});

test("names-only trees resolve saved objects too", () => {
  expect(savedObject(dbSession({ objectNames: { billing: shop } }), orders("billing")).state).toBe("found");
});

test("a dropped object is missing once its database's objects are loaded, and unloaded before", () => {
  const gone = tableObjectKey({ schema: "public", table: "dropped" }, "table", null);
  expect(savedObject(dbSession({ schemas: { "": shop } }), gone)).toMatchObject({ state: "missing", object: { node: { name: "dropped" } } });
  expect(savedObject(dbSession(), gone).state).toBe("unloaded");
  expect(savedObject(undefined, gone).state).toBe("unloaded");
});

test("an object in a database the host no longer lists is missing, even with its old objects loaded", () => {
  const s = dbSession({ objectNames: { old: shop } });
  expect(savedObject(s, orders("old")).state).toBe("missing");
  expect(savedObject({ ...s, databases: { default: "shop", names: ["shop"], complete: false } }, orders("old")).state).toBe("found");
});

test("while its database's objects load it is loading; a failed names load carries its error", () => {
  const error = new Error("permission denied");
  expect(savedObject(dbSession({ objectNames: { billing: { tree: null, loading: true, error: null } } }), orders("billing")).state).toBe("loading");
  expect(savedObject(dbSession({ schemas: { billing: { tree: null, loading: true, error: null } } }), orders("billing")).state).toBe("loading");
  expect(savedObject(dbSession({ objectNames: { billing: { tree: null, loading: false, error } } }), orders("billing")))
    .toMatchObject({ state: "failed", error });
});

test("a saved object's line is where it sits, then why it can't open or else its detail", () => {
  const t = ((k: string) => k) as unknown as TFunction;
  const s = dbSession({
    schemas: { "": loaded({ schemas: [schemaNode({ routines: [{ name: "f", kind: "function", arguments: null, returns: "integer" }] })] }) },
    objectNames: { billing: { tree: null, loading: false, error: new Error("permission denied") } },
  });
  const text = (key: DbObjectKey) => savedObjectText(s, savedObject(s, key), t);
  expect(text(routine)).toEqual({ note: null, place: "shop · public", line: "shop · public · integer" });
  expect(text(orders(null))).toEqual({
    note: "database.workspace.explorer.notFound", place: "shop · public", line: "shop · public · database.workspace.explorer.notFound",
  });
  expect(text(orders("billing"))).toEqual({ note: "permission denied", place: "billing · public", line: "billing · public · permission denied" });
});
