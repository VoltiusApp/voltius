import { describe, expect, it } from "vitest";
import type { DbSchemaTree } from "@/services/database";
import { schemaNode, tableNode } from "./schemaTestFixtures";
import { chosenKeys, dumpBlocker, dumpEntries, dumpFileName, dumpKey, presetChoice, withKeys } from "./dumpModel";

const tree: DbSchemaTree = {
  schemas: [
    schemaNode({ tables: [tableNode("orders"), tableNode("totals", { kind: "view" })] }),
    schemaNode({ name: "audit", tables: [tableNode("log")] }),
  ],
};
const entries = dumpEntries(tree);
const ORDERS = dumpKey("public", "orders");
const TOTALS = dumpKey("public", "totals");
const LOG = dumpKey("audit", "log");

describe("dump model", () => {
  it("lists every table and view of the schema tree, views marked", () => {
    expect(entries.map((e) => [e.schema, e.name, e.view])).toEqual([["public", "orders", false], ["public", "totals", true], ["audit", "log", false]]);
  });

  it("opened on a table ticks only that table; otherwise everything", () => {
    expect([...chosenKeys(presetChoice({ schema: "public", table: "orders" }), entries)]).toEqual([ORDERS]);
    expect([...chosenKeys(presetChoice(null), entries)]).toEqual([ORDERS, TOTALS, LOG]);
  });

  it("ticks and unticks keys, and ticking everything is all again", () => {
    const some = withKeys("all", entries, [TOTALS, LOG], false);
    expect(some).toEqual([ORDERS]);
    expect(withKeys(some, entries, [LOG], true)).toEqual([ORDERS, LOG]);
    expect(withKeys(some, entries, [TOTALS, LOG], true)).toBe("all");
  });

  it("forgets chosen objects the schema no longer has", () => {
    expect([...chosenKeys([ORDERS, dumpKey("public", "gone")], entries)]).toEqual([ORDERS]);
  });

  it("greys Save out until there is something to dump", () => {
    const ready = { connected: true, noDatabase: false, busy: false, loading: false, objects: 1, structure: true, data: false };
    expect(dumpBlocker(ready)).toBeNull();
    expect(dumpBlocker({ ...ready, objects: 0 })).toBe("database.dump.blocked.noObjects");
    expect(dumpBlocker({ ...ready, structure: false })).toBe("database.dump.blocked.nothing");
    expect(dumpBlocker({ ...ready, connected: false })).toBe("database.dump.blocked.disconnected");
    expect(dumpBlocker({ ...ready, noDatabase: true, objects: 0 })).toBe("database.dump.blocked.noDatabase");
  });

  it("names the file after the database and the local date, without path characters", () => {
    expect(dumpFileName("crm", new Date(2026, 11, 4, 23, 30))).toBe("crm-2026-12-04.sql");
    expect(dumpFileName("C:/data/app.db", new Date(2026, 0, 9))).toBe("C__data_app.db-2026-01-09.sql");
  });
});
