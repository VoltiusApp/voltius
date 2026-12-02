// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { matches, modKey } from "./keys";
import { matchesFilter, nextSort, sortRows } from "./tableSort";
import { paramObject, paramObjects, paramSchema } from "./toolParams";
import { fileStamp, safeFileName } from "./toolActions";

describe("sortRows", () => {
  const rows = [
    { id: "b", n: 2 },
    { id: "a", n: null },
    { id: "c", n: 10 },
    { id: "d", n: 2 },
  ];
  const value = (row: (typeof rows)[number], key: string) => (key === "n" ? row.n : row.id);

  it("sorts numbers ascending with NULLs last and keeps ties stable", () => {
    expect(sortRows(rows, { key: "n", descending: false }, value).map((r) => r.id)).toEqual(["b", "d", "c", "a"]);
  });

  it("keeps NULLs last when descending", () => {
    expect(sortRows(rows, { key: "n", descending: true }, value).map((r) => r.id)).toEqual(["c", "b", "d", "a"]);
  });

  it("compares text naturally and returns a copy when unsorted", () => {
    const names = [{ id: "t10" }, { id: "t9" }, { id: "T1" }];
    expect(sortRows(names, { key: "id", descending: false }, (r) => r.id).map((r) => r.id)).toEqual(["T1", "t9", "t10"]);
    const copy = sortRows(names, null, (r) => r.id);
    expect(copy).toEqual(names);
    expect(copy).not.toBe(names);
  });
});

describe("nextSort", () => {
  it("cycles ascending → descending → off and restarts on another column", () => {
    const asc = nextSort(null, "a");
    expect(asc).toEqual({ key: "a", descending: false });
    const desc = nextSort(asc, "a");
    expect(desc).toEqual({ key: "a", descending: true });
    expect(nextSort(desc, "a")).toBeNull();
    expect(nextSort(desc, "b")).toEqual({ key: "b", descending: false });
  });
});

describe("matchesFilter", () => {
  it("requires every term somewhere in the fields, case-insensitively", () => {
    expect(matchesFilter(["postgres", "idle", "SELECT 1"], "POSTGRES idle")).toBe(true);
    expect(matchesFilter(["postgres", "active"], "postgres idle")).toBe(false);
    expect(matchesFilter([null, undefined], "  ")).toBe(true);
  });
});

describe("tool params", () => {
  it("validates object refs and defaults the kind to table", () => {
    expect(paramObject({ object: { schema: "public", name: "orders" } })).toEqual({ schema: "public", name: "orders", kind: "table" });
    expect(paramObject({ object: { schema: "public", name: "v", kind: "view" } })?.kind).toBe("view");
    expect(paramObject({ object: { schema: 1, name: "x" } })).toBeNull();
    expect(paramObject({ object: { schema: "s", name: "" } })).toBeNull();
    expect(paramObject(undefined)).toBeNull();
  });

  it("merges objects and object without duplicates", () => {
    const params = {
      objects: [{ schema: "s", name: "a" }, { schema: "s", name: "a" }, "junk", { schema: "s", name: "b", kind: "view" }],
      object: { schema: "s", name: "b", kind: "view" },
    };
    expect(paramObjects(params)).toEqual([
      { schema: "s", name: "a", kind: "table" },
      { schema: "s", name: "b", kind: "view" },
    ]);
  });

  it("reads the schema from params.schema or the object", () => {
    expect(paramSchema({ schema: "sales" })).toBe("sales");
    expect(paramSchema({ object: { schema: "hr", name: "people" } })).toBe("hr");
    expect(paramSchema({})).toBeNull();
  });
});

describe("keys", () => {
  const event = (key: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({
    key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods,
  });

  it("uses the primary modifier and requires exact modifiers", () => {
    expect(matches(event("s", { ctrlKey: true }), { key: "s", mod: true })).toBe(true);
    expect(matches(event("S", { ctrlKey: true, metaKey: true }), { key: "s", mod: true })).toBe(false);
    expect(matches(event("s", { ctrlKey: true, shiftKey: true }), { key: "s", mod: true })).toBe(false);
    expect(matches(event("F5"), { key: "F5" })).toBe(true);
    expect(matches(event("F5", { ctrlKey: true }), { key: "F5" })).toBe(false);
    expect(modKey("o", true)).toBe("Ctrl+Shift+O");
  });
});

describe("file names", () => {
  it("builds a sortable timestamp and strips unsafe characters", () => {
    expect(fileStamp(new Date(2026, 11, 1, 9, 5))).toBe("2026-12-01_0905");
    expect(safeFileName("shop/prod: public")).toBe("shop_prod_public");
    expect(safeFileName("///")).toBe("database");
  });
});
