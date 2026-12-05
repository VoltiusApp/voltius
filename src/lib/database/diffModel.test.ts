import { describe, expect, it } from "vitest";
import type { DbColumnNode, DbDataDiffSummary, DbDiffEntry, DbSchemaDiff, DbTableNode } from "@/services/database";
import {
  compareBlocker, dataScriptBlocker, defaultPicks, diffGroups, droppedData, endpointOptions, foldsNames, orient, scopeTables, sideSchema,
  tablePairs, withPicks, type DiffHost,
} from "./diffModel";
import { schemaNode, tableNode } from "./schemaTestFixtures";

const column = (name: string, primary = false): DbColumnNode =>
  ({ name, type_name: "int4", nullable: !primary, primary_key: primary, generated: false, comparable: true });
const table = (name: string, key: string[] = ["id"], kind: DbTableNode["kind"] = "table"): DbTableNode =>
  tableNode(name, { kind, columns: [...key.map((k) => column(k, true)), column("total")] });

const host = (over: Partial<DiffHost>): DiffHost => ({
  sessionId: "s1", host: "prod", engine: "postgres", entries: null, defaultName: "crm", ownSchema: true, ...over,
});

describe("endpointOptions", () => {
  it("lists every database of every session, the tab's own only where two of its schemas can be compared", () => {
    const options = endpointOptions({ sessionId: "s1", database: null }, [
      host({ entries: [{ database: null, name: "crm" }, { database: "archive", name: "archive" }] }),
      host({ sessionId: "s2", host: "staging", entries: null, defaultName: "crm" }),
      host({ sessionId: "s3", host: "bare mysql", engine: "mysql", entries: null, defaultName: null, ownSchema: false }),
    ]);
    expect(options.map((o) => [o.endpoint, o.name, o.host])).toEqual([
      [{ sessionId: "s1", database: null }, "crm", "prod"],
      [{ sessionId: "s1", database: "archive" }, "archive", "prod"],
      [{ sessionId: "s2", database: null }, "crm", "staging"],
    ]);
  });

  it("leaves the tab's own database out where it is a single schema", () => {
    const options = endpointOptions({ sessionId: "s1", database: "archive" }, [
      host({ engine: "mysql", entries: [{ database: null, name: "crm" }, { database: "archive", name: "archive" }] }),
    ]);
    expect(options.map((o) => o.endpoint)).toEqual([{ sessionId: "s1", database: null }]);
  });

  it("lists the tab's own single-schema database too when asked, as a copy's target", () => {
    const self = { sessionId: "s1", database: "archive" };
    const mysql = host({ engine: "mysql", entries: [{ database: null, name: "crm" }, { database: "archive", name: "archive" }] });
    expect(endpointOptions(self, [mysql], true).map((o) => o.endpoint)).toEqual([
      { sessionId: "s1", database: null },
      { sessionId: "s1", database: "archive" },
    ]);
    const sqlite = host({ sessionId: "s2", engine: "sqlite", entries: null, defaultName: "app.db" });
    expect(endpointOptions({ sessionId: "s2", database: null }, [sqlite], true).map((o) => [o.endpoint, o.name])).toEqual([
      [{ sessionId: "s2", database: null }, "app.db"],
    ]);
    expect(endpointOptions({ sessionId: "s2", database: null }, [sqlite])).toEqual([]);
  });
});

describe("orient", () => {
  it("makes the tab's database the source until swapped", () => {
    expect(orient(false, "tab", "other")).toEqual({ source: "tab", target: "other" });
    expect(orient(true, "tab", "other")).toEqual({ source: "other", target: "tab" });
  });
});

describe("tablePairs", () => {
  it("matches names exactly where both engines keep their case, as the comparison does", () => {
    expect([foldsNames("postgres", "postgres"), foldsNames("mysql", "mariadb"), foldsNames("mssql", "mssql")]).toEqual([false, false, true]);
    expect(foldsNames("postgres", "mysql")).toBe(true);
    const pairs = tablePairs([table("Lines")], [table("lines")], false);
    expect(pairs.map((p) => [p.name, p.reason])).toEqual([["Lines", "missing"], ["lines", "missing"]]);
  });

  it("pairs tables by name and gives the reason a pair can't be compared", () => {
    const pairs = tablePairs(
      [table("orders"), table("Lines", ["order_id", "n"]), table("log", []), table("only_here"), table("moved", ["code"])],
      [table("orders"), table("lines", ["n", "order_id"]), table("log"), table("moved", ["id"]), table("only_there")],
      true,
    );
    expect(pairs.map((p) => [p.name, p.reason])).toEqual([
      ["orders", null],
      ["Lines", null],
      ["log", "noKey"],
      ["only_here", "missing"],
      ["moved", "keyDiffers"],
      ["only_there", "missing"],
    ]);
    expect(pairs[5]).toMatchObject({ source: null, target: { name: "only_there" } });
  });
});

describe("scopeTables", () => {
  const tree = { schemas: [schemaNode({ tables: [table("orders"), table("totals", ["id"], "view")] }), schemaNode({ name: "audit", tables: [table("log")] })] };

  it("takes the picked schema's tables where the engine has schemas, the default otherwise", () => {
    expect(scopeTables(tree, "postgres", null)).toMatchObject({ schema: "public", tables: [{ name: "orders" }] });
    expect(scopeTables(tree, "postgres", "audit")).toMatchObject({ schema: "audit", tables: [{ name: "log" }] });
    expect(scopeTables(tree, "postgres", "gone")).toEqual({ schema: "gone", tables: [] });
  });

  it("reads the first schema when the default one is missing, and none when there is none", () => {
    const audit = { schemas: [schemaNode({ name: "audit", tables: [table("log")] })] };
    expect(sideSchema(audit, "postgres", null)).toBe("audit");
    expect(scopeTables(audit, "postgres", null)).toMatchObject({ schema: "audit", tables: [{ name: "log" }] });
    expect(sideSchema({ schemas: [] }, "postgres", null)).toBeNull();
    expect(sideSchema(null, "postgres", null)).toBe("public");
    expect(sideSchema(audit, "postgres", "sales")).toBe("sales");
  });

  it("takes the database's own tables on MySQL, and waits for the tree", () => {
    expect(scopeTables({ schemas: [schemaNode({ name: "crm", tables: [table("orders")] })] }, "mysql", null)).toMatchObject({ schema: "crm" });
    expect(scopeTables(null, "postgres", null)).toBeNull();
  });
});

const entry = (kind: DbDiffEntry["kind"], statements = 1): DbDiffEntry => ({
  kind,
  object: { schema: "public", table: kind, qualify: true },
  view: false,
  changes: [],
  notes: [],
  statements: Array.from({ length: statements }, () => ({ phase: "columns" as const, rank: 0, sql: "--", shared: false })),
});
const diff: DbSchemaDiff = {
  sourceEngine: "postgres", targetEngine: "postgres", sqlAvailable: true, reason: null,
  entries: [entry("drop"), entry("create"), entry("alter"), entry("alter", 0)],
};

describe("schema diff picks", () => {
  it("ticks everything with SQL but the drops", () => {
    expect(defaultPicks(diff)).toEqual([1, 2]);
    expect(defaultPicks({ ...diff, sqlAvailable: false })).toEqual([]);
  });

  it("leaves a change that drops a column unticked, and counts the data the ticked SQL drops", () => {
    const dropping = { ...entry("alter"), notes: [{ kind: "dropsColumnData" as const, column: "a" }, { kind: "dropsColumnData" as const, column: "b" }] };
    const view = { ...entry("drop"), view: true };
    const withDrops = { ...diff, entries: [...diff.entries, dropping, view] };
    expect(defaultPicks(withDrops)).toEqual([1, 2]);
    expect(droppedData(withDrops, [1, 2])).toEqual({ tables: 0, columns: 0 });
    expect(droppedData(withDrops, [0, 2, 3, 4, 5])).toEqual({ tables: 1, columns: 2 });
  });

  it("adds only entries with SQL, and nothing without SQL at all", () => {
    expect(withPicks(diff, [1], [0, 3], true)).toEqual([0, 1]);
    expect(withPicks(diff, [0, 1], [0], false)).toEqual([1]);
    expect(withPicks({ ...diff, sqlAvailable: false }, [], [1], true)).toEqual([]);
  });

  it("groups creates, changes and drops in that order, empty groups left out", () => {
    expect(diffGroups({ ...diff, entries: [entry("drop"), entry("alter")] }).map((g) => [g.kind, g.entries.map((e) => e.index)])).toEqual([
      ["alter", [1]],
      ["drop", [0]],
    ]);
  });
});

describe("blockers", () => {
  const ready = { connected: true, noDatabase: false, noOther: false, noSchema: false, sameSchema: false, busy: false, otherBusy: false };

  it("names the first reason a comparison can't start", () => {
    expect(compareBlocker(ready)).toBeNull();
    expect(compareBlocker({ ...ready, noOther: true, busy: true })).toBe("database.diff.blocked.noOther");
    expect(compareBlocker({ ...ready, otherBusy: true })).toBe("database.diff.blocked.otherBusy");
    expect(compareBlocker({ ...ready, noTable: true })).toBe("database.diff.blocked.noTable");
    expect(compareBlocker({ ...ready, sameSchema: true, busy: true })).toBe("database.diff.blocked.sameSchema");
    expect(compareBlocker({ ...ready, noSchema: true })).toBe("database.diff.blocked.noSchema");
  });

  it("greys opening the data SQL over 1 MB, but never saving it", () => {
    const summary = { inserts: 1, updates: 0, deletes: 0, sqlAvailable: true, scriptBytes: 2 * 1024 * 1024 } as DbDataDiffSummary;
    expect(dataScriptBlocker(summary, true)).toBe("database.diff.blocked.tooLarge");
    expect(dataScriptBlocker(summary, false)).toBeNull();
    expect(dataScriptBlocker({ ...summary, inserts: 0 }, false)).toBe("database.diff.blocked.nothing");
  });

  it("greys both actions when the SQL grew past its cap, and counts no deletes it left out", () => {
    const summary = { inserts: 1, updates: 0, deletes: 2, sqlAvailable: true, scriptBytes: null, scriptTooLarge: true } as DbDataDiffSummary;
    expect(dataScriptBlocker(summary, false)).toBe("database.diff.blocked.scriptTooLarge");
    const skipped = { ...summary, inserts: 0, scriptTooLarge: false, scriptBytes: 0, deletesSkipped: true };
    expect(dataScriptBlocker(skipped, false)).toBe("database.diff.blocked.nothing");
  });
});
