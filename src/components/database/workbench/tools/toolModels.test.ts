import { describe, expect, it } from "vitest";
import type { ColumnInfo, LockInfo, ProcessInfo, SchemaDiffEntry, TableDetails } from "@/lib/database/types";
import { copyProgress, draftsFrom, draftsProblem, identityMapping, mappingByName } from "./copy/copyModel";
import { columnSignature, commonColumns, groupSchemaDiff, rowDiffSummary, schemaDiffSummary, syncStatements } from "./diff/diffModel";
import {
  createChunkSink, formatBytes, groupState, optionsValid, orderedSelection, previewStatements,
  refKey, setSelected,
} from "./dump/dumpModel";
import {
  batchRanges, canAdvance, DEFAULT_IMPORT_OPTIONS, fileProblem, mappingProblem, nullToken, optionsProblem, previewData,
  setTarget, targetOf, wizardSteps,
} from "./import/importModel";
import { filterProcesses, formatDuration, processSortValue, statementPreview, summarize } from "./monitor/monitorModel";
import { filterPrincipals, maskChange, MASKED_PASSWORD, nameProblem, passwordProblem, revokeFor, roleCandidates } from "./users/usersModel";

const column = (name: string, over: Partial<ColumnInfo> = {}): ColumnInfo => ({
  name, type: "integer", nullable: true, defaultValue: null, comment: null, collation: null,
  primaryKeyOrdinal: 0, writable: true, autoIncrement: false, ...over,
});

const details = (name: string, columns: ColumnInfo[]): TableDetails => ({
  ref: { schema: "public", name, kind: "table" }, columns, primaryKey: columns.filter((c) => c.primaryKeyOrdinal).map((c) => c.name),
  indexes: [], foreignKeys: [], referencedBy: [], constraints: [], triggers: [], comment: null,
});

describe("monitor model", () => {
  const process = (over: Partial<ProcessInfo>): ProcessInfo => ({
    id: "1", user: "app", database: "shop", client: "10.0.0.1", state: "active", durationSeconds: 1,
    query: "SELECT 1", waiting: "", isCurrentSession: false, ...over,
  });
  const processes = [
    process({ id: "10", state: "idle", user: "batch" }),
    process({ id: "9", waiting: "Lock: relation" }),
    process({ id: "11", query: "UPDATE orders SET x = 1" }),
  ];

  it("filters on any field", () => {
    expect(filterProcesses(processes, "orders").map((p) => p.id)).toEqual(["11"]);
    expect(filterProcesses(processes, "BATCH idle").map((p) => p.id)).toEqual(["10"]);
  });

  it("sorts ids numerically", () => {
    expect(processSortValue(processes[0], "id")).toBe(10);
    expect(processSortValue(process({ id: "a-b" }), "id")).toBe("a-b");
    expect(processSortValue(process({ waiting: "" }), "waiting")).toBeNull();
  });

  it("formats durations compactly", () => {
    expect(formatDuration(null)).toBe("");
    expect(formatDuration(0.44)).toBe("0.4 s");
    expect(formatDuration(42)).toBe("42 s");
    expect(formatDuration(185)).toBe("3 m 05 s");
    expect(formatDuration(7860)).toBe("2 h 11 m");
  });

  it("inlines parameters for the confirmation preview", () => {
    expect(statementPreview({ sql: "SELECT pg_terminate_backend(CAST(? AS integer))", parameters: [42n] })).toBe("SELECT pg_terminate_backend(CAST(42 AS integer))");
    expect(statementPreview({ sql: "SELECT ?, ?", parameters: ["o'k"] })).toBe("SELECT 'o''k', ?");
    expect(statementPreview({ sql: "KILL 53", parameters: [] })).toBe("KILL 53");
  });

  it("summarizes activity and blocked locks", () => {
    const locks: LockInfo[] = [
      { processId: "9", objectName: "orders", mode: "RowExclusiveLock", granted: false },
      { processId: "11", objectName: "orders", mode: "RowExclusiveLock", granted: true },
    ];
    expect(summarize(processes, locks)).toEqual({ total: 3, active: 2, idle: 1, waiting: 1, blockedLocks: 1 });
  });
});

describe("import model", () => {
  it("maps NULL modes to tokens", () => {
    expect(nullToken({ nullMode: "none", customNull: "" })).toBeNull();
    expect(nullToken({ nullMode: "empty", customNull: "" })).toBe("");
    expect(nullToken({ nullMode: "backslash-n", customNull: "" })).toBe("\\N");
    expect(nullToken({ nullMode: "null-word", customNull: "" })).toBe("NULL");
    expect(nullToken({ nullMode: "custom", customNull: "<null>" })).toBe("<null>");
  });

  it("validates options and files", () => {
    expect(optionsProblem(DEFAULT_IMPORT_OPTIONS)).toBeNull();
    expect(optionsProblem({ ...DEFAULT_IMPORT_OPTIONS, nullMode: "custom", customNull: "" })).toBe("customNullRequired");
    expect(optionsProblem({ ...DEFAULT_IMPORT_OPTIONS, batchSize: 0 })).toBe("batchSizeInvalid");
    expect(fileProblem("data.CSV", 10)).toBeNull();
    expect(fileProblem("rows.jsonl", 10)).toBeNull();
    expect(fileProblem("data.xlsx", 10)).toBe("unsupportedFile");
    expect(fileProblem("data.csv", 51 * 1024 * 1024)).toBe("fileTooLarge");
    expect(fileProblem("data.csv", 0)).toBe("fileEmpty");
  });

  it("keeps one source per target column", () => {
    let mapping = setTarget([], 0, 2);
    mapping = setTarget(mapping, 1, 3);
    mapping = setTarget(mapping, 2, 2);
    expect(mapping).toEqual([{ source: 1, target: 3 }, { source: 2, target: 2 }]);
    expect(targetOf(mapping, 0)).toBe(-1);
    expect(setTarget(mapping, 1, -1)).toEqual([{ source: 2, target: 2 }]);
    expect(mappingProblem([])).toBe("noColumnsMapped");
  });

  it("splits rows into batches and previews the first rows", () => {
    expect(batchRanges(5, 2)).toEqual([{ start: 0, end: 2 }, { start: 2, end: 4 }, { start: 4, end: 5 }]);
    expect(batchRanges(0, 100)).toEqual([]);
    const data = { header: ["a"], rows: Array.from({ length: 80 }, (_, i) => [String(i)]) };
    expect(previewData(data).rows).toHaveLength(50);
  });

  it("gates the steps", () => {
    expect(wizardSteps(true)[0]).toBe("file");
    expect(wizardSteps(false)[0]).toBe("table");
    const state = { tableReady: true, data: { header: ["a"], rows: [["1"]] }, mapping: [{ source: 0, target: 0 }], options: DEFAULT_IMPORT_OPTIONS, previewError: null };
    expect(canAdvance("file", state)).toBe(true);
    expect(canAdvance("file", { ...state, data: { header: ["a"], rows: [] } })).toBe(false);
    expect(canAdvance("mapping", { ...state, mapping: [] })).toBe(false);
    expect(canAdvance("preview", { ...state, previewError: "bad date" })).toBe(false);
    expect(canAdvance("run", state)).toBe(false);
  });
});

describe("diff model", () => {
  const entries: SchemaDiffEntry[] = [
    { kind: "column-added", table: "orders", column: column("note", { type: "text" }) },
    { kind: "table-added", table: "invoices" },
    { kind: "column-added", table: "invoices", column: column("id") },
    { kind: "table-removed", table: "legacy" },
    { kind: "view-changed", view: "report" },
  ];

  it("groups by object with creates first and merges parts into whole-table changes", () => {
    const groups = groupSchemaDiff(entries);
    expect(groups.map((g) => [g.name, g.change, g.entries.length])).toEqual([
      ["invoices", "create", 2],
      ["orders", "alter", 1],
      ["report", "alter", 1],
      ["legacy", "drop", 1],
    ]);
    expect(schemaDiffSummary(groups)).toEqual({ create: 1, alter: 2, drop: 1 });
  });

  it("describes column signatures", () => {
    expect(columnSignature(column("a", { type: "varchar(10)", nullable: false, defaultValue: "'x'" }))).toBe("varchar(10) NOT NULL DEFAULT 'x'");
  });

  it("writes sync statements that make the target match the source", () => {
    const sql = syncStatements("postgresql", { schema: "public", name: "t" }, ["id", "name"], [0], [
      { kind: "added", key: "1", row: [1n, "a'b"] },
      { kind: "removed", key: "2", row: [2n, null] },
      { kind: "changed", key: "3", before: [3n, "old"], after: [3n, "new"], columns: [1] },
    ]);
    expect(sql).toEqual([
      `INSERT INTO "public"."t" ("id", "name") VALUES (1, 'a''b')`,
      `DELETE FROM "public"."t" WHERE "id" = 2`,
      `UPDATE "public"."t" SET "name" = 'new' WHERE "id" = 3`,
    ]);
    expect(() => syncStatements("sqlite", { schema: "", name: "t" }, ["a"], [], [])).toThrow();
  });

  it("counts row differences and finds common columns", () => {
    expect(rowDiffSummary([{ kind: "added", key: "1", row: [] }, { kind: "added", key: "2", row: [] }])).toEqual({ added: 2, removed: 0, changed: 0 });
    expect(commonColumns(["id", "name", "x"], ["name", "id"])).toEqual([0, 1]);
  });
});

describe("dump model", () => {
  it("coalesces chunks into appends and truncates only with the first", async () => {
    const writes: [string, boolean][] = [];
    const sink = createChunkSink(async (content, first) => {
      writes.push([content, first]);
    }, 6);
    await sink.push("abc");
    await sink.push("äö");
    await sink.push("x");
    await sink.push("yz");
    await sink.flush();
    await sink.flush();
    expect(sink.bytes()).toBe(10);
    expect(writes).toEqual([["abcäö", true], ["xyz", false]]);
  });

  it("creates an empty file when nothing was dumped", async () => {
    const writes: [string, boolean][] = [];
    const sink = createChunkSink(async (content, first) => {
      writes.push([content, first]);
    });
    await sink.flush();
    expect(writes).toEqual([["", true]]);
  });

  it("selects, groups and orders objects", () => {
    const a = { schema: "s", name: "b", kind: "view" as const };
    const b = { schema: "s", name: "a", kind: "table" as const };
    const selection = setSelected(new Map(), [a, b], true);
    expect(groupState(selection, [a, b])).toBe(true);
    const less = setSelected(selection, [a], false);
    expect(groupState(less, [a, b])).toBe("mixed");
    expect(groupState(new Map(), [a])).toBe(false);
    expect(selection.has(refKey(a))).toBe(true);
    expect(orderedSelection(selection).map((r) => r.name)).toEqual(["a", "b"]);
  });

  it("validates options and previews statements", () => {
    expect(optionsValid({ structure: false, data: false, dropExisting: false, batchSize: 100 })).toBe(false);
    expect(optionsValid({ structure: true, data: false, dropExisting: true, batchSize: 100 })).toBe(true);
    const text = previewStatements([{ from: 0, to: 1, text: "SELECT 1" }, { from: 2, to: 3, text: "x".repeat(700) }], 5, 600);
    expect(text.startsWith("SELECT 1;\n\n")).toBe(true);
    expect(text.endsWith(" …")).toBe(true);
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KiB");
  });
});

describe("users model", () => {
  const principals = [
    { name: "app", kind: "user" as const, canLogin: true, superuser: false, memberOf: ["readers"] },
    { name: "readers", kind: "role" as const, canLogin: false, superuser: false, memberOf: [] },
    { name: "writers", kind: "role" as const, canLogin: false, superuser: false, memberOf: [] },
  ];

  it("masks passwords in previews", () => {
    expect(maskChange({ kind: "password", name: "app", password: "s3cret" })).toEqual({ kind: "password", name: "app", password: MASKED_PASSWORD });
    expect(maskChange({ kind: "create", name: "x", canLogin: true, role: false, password: "pw" })).toMatchObject({ password: MASKED_PASSWORD });
    expect(maskChange({ kind: "drop", name: "x" })).toEqual({ kind: "drop", name: "x" });
  });

  it("validates names and passwords", () => {
    expect(nameProblem("", principals)).toBe("nameRequired");
    expect(nameProblem("bad'name", principals)).toBe("nameInvalid");
    expect(nameProblem(" padded", principals)).toBe("nameInvalid");
    expect(nameProblem("APP", principals)).toBe("nameTaken");
    expect(nameProblem("reporting", principals)).toBeNull();
    expect(passwordProblem("", "", false)).toBeNull();
    expect(passwordProblem("", "", true)).toBe("passwordRequired");
    expect(passwordProblem("a", "b", true)).toBe("passwordMismatch");
  });

  it("offers roles not joined yet and filters", () => {
    expect(roleCandidates(principals, principals[0]).map((p) => p.name)).toEqual(["writers"]);
    expect(filterPrincipals(principals, "role writ").map((p) => p.name)).toEqual(["writers"]);
  });

  it("builds a revoke from a listed grant", () => {
    expect(revokeFor({ principal: "app", privilege: "SELECT", objectName: "public.orders", grantable: false })).toEqual({
      kind: "revoke", name: "app", privileges: ["SELECT"], object: { schema: "public", name: "orders" },
    });
    expect(revokeFor({ principal: "app", privilege: "CONNECT", objectName: "", grantable: false })).toMatchObject({ object: null });
    expect(revokeFor({ principal: "app", privilege: "USAGE", objectName: "sales.*", grantable: false })).toMatchObject({ object: { schema: "sales", name: "*" } });
    expect(revokeFor({ principal: "app", privilege: "DENY SELECT", objectName: "dbo.t", grantable: false })).toBeNull();
    expect(revokeFor({ principal: "app", privilege: "EXECUTE", objectName: "public.f(integer)", grantable: false })).toBeNull();
    expect(revokeFor({ principal: "sa", privilege: "VIEW SERVER STATE", objectName: "SERVER", grantable: false })).toBeNull();
  });
});

describe("copy model", () => {
  const source = details("orders", [
    column("id", { primaryKeyOrdinal: 1, nullable: false, defaultValue: "nextval('s')" }),
    column("Total", { type: "numeric(10,2)" }),
  ]);

  it("drafts new columns, dropping engine-specific defaults across engines", () => {
    expect(draftsFrom(source.columns, true)[0]).toMatchObject({ name: "id", primaryKey: true, defaultValue: "nextval('s')" });
    expect(draftsFrom(source.columns, false)[0].defaultValue).toBeNull();
  });

  it("validates the new table", () => {
    const drafts = draftsFrom(source.columns, true);
    expect(draftsProblem("", drafts, [])).toBe("nameRequired");
    expect(draftsProblem("Orders", drafts, ["orders"])).toBe("nameTaken");
    expect(draftsProblem("copy", [{ ...drafts[0], type: " " }], [])).toBe("typeRequired");
    expect(draftsProblem("copy", drafts, ["orders"])).toBeNull();
  });

  it("maps by name and reports progress against the estimate", () => {
    const target = details("orders", [column("total"), column("ID")]);
    expect(mappingByName(source, target)).toEqual([{ source: 0, target: 1 }, { source: 1, target: 0 }]);
    expect(identityMapping(2)).toEqual([{ source: 0, target: 0 }, { source: 1, target: 1 }]);
    expect(copyProgress(50, 200)).toBe(0.25);
    expect(copyProgress(500, 200)).toBe(1);
    expect(copyProgress(5, undefined)).toBeNull();
  });
});
