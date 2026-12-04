import { describe, expect, it } from "vitest";
import { databaseChoices, databaseEntries } from "./databaseEntries";

const list = (def: string | null, names: string[], complete = true) => ({ default: def, names, complete });

describe("databaseEntries", () => {
  it("no level for sqlite or a single database", () => {
    expect(databaseEntries("sqlite", list("main", ["main", "other"]))).toBeNull();
    expect(databaseEntries("postgres", null)).toBeNull();
    expect(databaseEntries("postgres", list("shop", ["shop"]))).toBeNull();
    expect(databaseEntries("postgres", list("shop", ["shop", "a"], false))).toBeNull();
  });

  it("default first, marked, keyed null", () => {
    expect(databaseEntries("postgres", list("shop", ["a", "shop", "z"]))).toEqual([
      { database: null, name: "shop", isDefault: true },
      { database: "a", name: "a", isDefault: false },
      { database: "z", name: "z", isDefault: false },
    ]);
  });

  it("MySQL without a default lists every name keyed by name", () => {
    expect(databaseEntries("mysql", list(null, ["billing", "app"]))).toEqual([
      { database: "app", name: "app", isDefault: false },
      { database: "billing", name: "billing", isDefault: false },
    ]);
    expect(databaseEntries("mysql", list(null, ["app"]))).toEqual([{ database: "app", name: "app", isDefault: false }]);
    expect(databaseEntries("mysql", list(null, []))).toBeNull();
  });
});

describe("databaseChoices", () => {
  it("none on a single-database host while the tab is on it", () => {
    expect(databaseChoices("postgres", list("shop", ["shop"]), null)).toBeNull();
    expect(databaseChoices("sqlite", null, null)).toBeNull();
  });

  it("the host's own first, then the others", () => {
    expect(databaseChoices("postgres", list("shop", ["shop", "a"]), "a")).toEqual([
      { database: null, name: "shop", available: true },
      { database: "a", name: "a", available: true },
    ]);
    expect(databaseChoices("mysql", list(null, ["a", "b"]), null)?.map((c) => c.name)).toEqual([null, "a", "b"]);
  });

  it("keeps a tab's database that is no longer shown, marked unavailable only by a complete list", () => {
    expect(databaseChoices("postgres", list("shop", ["shop"]), "gone")).toEqual([
      { database: null, name: "shop", available: true },
      { database: "gone", name: "gone", available: false },
    ]);
    expect(databaseChoices("postgres", null, "billing")).toEqual([
      { database: null, name: null, available: true },
      { database: "billing", name: "billing", available: true },
    ]);
    expect(databaseChoices("postgres", list("shop", ["shop"], false), "billing")).toEqual([
      { database: null, name: "shop", available: true },
      { database: "billing", name: "billing", available: true },
    ]);
  });
});
