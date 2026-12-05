import { describe, expect, it } from "vitest";
import type { DbColumnNode } from "@/services/database";
import { autoMap, importBlocker, importValueProblem, setTarget, unmappedRequired, type ImportReadiness } from "./importModel";

const column = (name: string, change: Partial<DbColumnNode> = {}): DbColumnNode =>
  ({ name, type_name: "text", nullable: true, primary_key: false, generated: false, comparable: true, ...change });
const id = column("id", { type_name: "int4", nullable: false, primary_key: true });
const name = column("name");
const created = column("created", { generated: true });

describe("autoMap", () => {
  it("maps header names trimmed and case-insensitive, never to a generated column", () => {
    expect(autoMap(["ID", " Name ", "extra"], [id, name, created], true)).toEqual([{ source: 0, target: "id" }, { source: 1, target: "name" }]);
  });

  it("gives a target to the first matching source only", () => {
    expect(autoMap(["name", "NAME"], [id, name], true)).toEqual([{ source: 0, target: "name" }]);
  });

  it("maps by position without a header when the counts match", () => {
    expect(autoMap(["Column 1", "Column 2"], [id, name, created], false)).toEqual([{ source: 0, target: "id" }, { source: 1, target: "name" }]);
    expect(autoMap(["Column 1"], [id, name], false)).toEqual([]);
  });
});

describe("setTarget", () => {
  const mapping = [{ source: 0, target: "id" }, { source: 1, target: "name" }];

  it("moves a target to its new source and unmaps the old one", () => {
    expect(setTarget(mapping, 2, "name")).toEqual([{ source: 0, target: "id" }, { source: 2, target: "name" }]);
  });

  it("replaces a source's target, or skips it", () => {
    expect(setTarget(mapping, 0, "other")).toEqual([{ source: 0, target: "other" }, { source: 1, target: "name" }]);
    expect(setTarget(mapping, 1, null)).toEqual([{ source: 0, target: "id" }]);
  });
});

describe("importValueProblem", () => {
  it("names a value that can't fit its column", () => {
    expect(importValueProblem("postgres", "integer", "1.5")).toBe("database.filter.problem.wholeNumber");
    expect(importValueProblem("postgres", "numeric", "x")).toBe("database.filter.problem.number");
    expect(importValueProblem("postgres", "boolean", "maybe")).toBe("database.import.problem.boolean");
    expect(importValueProblem("postgres", "uuid", "x")).toBe("database.import.problem.uuid");
    expect(importValueProblem("postgres", "jsonb", "{")).toBe("database.import.problem.json");
  });

  it("accepts what fits, NULL and text", () => {
    expect(importValueProblem("postgres", "integer", null)).toBeNull();
    expect(importValueProblem("postgres", "boolean", "Yes")).toBeNull();
    expect(importValueProblem("postgres", "uuid", "0b6e4c39-3f0c-4c55-9d3a-5f6f1c1a2b3c")).toBeNull();
    expect(importValueProblem("postgres", "jsonb", "{\"a\":1}")).toBeNull();
    expect(importValueProblem("postgres", "xml", "<a/>")).toBeNull();
    expect(importValueProblem("postgres", "text", "anything")).toBeNull();
  });
});

describe("unmappedRequired", () => {
  it("lists NOT NULL columns the file doesn't fill, leaving generated ones out", () => {
    const required = column("code", { nullable: false });
    const computed = column("total", { nullable: false, generated: true });
    expect(unmappedRequired([{ source: 0, target: "id" }], [id, name, required, computed])).toEqual(["code"]);
  });
});

describe("importBlocker", () => {
  const ready: ImportReadiness = { table: true, file: true, mapped: 2, readOnly: false, connected: true, busy: false, inspecting: false };

  it("is null when the import can run", () => {
    expect(importBlocker(ready)).toBeNull();
  });

  it("names the first thing missing", () => {
    expect(importBlocker({ ...ready, file: false, readOnly: true })).toBe("database.import.blocked.readOnly");
    expect(importBlocker({ ...ready, connected: false })).toBe("database.import.blocked.disconnected");
    expect(importBlocker({ ...ready, busy: true })).toBe("database.import.blocked.busy");
    expect(importBlocker({ ...ready, table: false })).toBe("database.import.blocked.noTable");
    expect(importBlocker({ ...ready, file: false })).toBe("database.import.blocked.noFile");
    expect(importBlocker({ ...ready, file: false, inspecting: true })).toBe("database.import.blocked.inspecting");
    expect(importBlocker({ ...ready, mapped: 0 })).toBe("database.import.blocked.noColumns");
  });
});
