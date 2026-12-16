// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { detectFormat, fromJSON, madeByNewerVoltius } from "./formats";

describe("fromJSON", () => {
  it("rejects a collection that is there but is not a list", () => {
    expect(() => fromJSON(JSON.stringify({ version: 1, keys: "invalid value" }))).toThrow(/keys/);
  });

  it("rejects a list whose entries are not records", () => {
    expect(() => fromJSON(JSON.stringify({ version: 1, connections: ["web"] }))).toThrow(/connections/);
  });

  it("reads a missing collection as empty", () => {
    const bundle = fromJSON(JSON.stringify({ version: 1, exported_at: "2026-12-01T00:00:00Z", connections: [] }));
    expect(bundle.keys).toEqual([]);
    expect(bundle.exported_at).toBe("2026-12-01T00:00:00Z");
  });

  it("keeps the version of Voltius that wrote the file", () => {
    expect(fromJSON(JSON.stringify({ version: 1, app_version: "0.95.0" })).app_version).toBe("0.95.0");
  });

  it("imports a file from a newer schema as the current one and flags it", () => {
    const bundle = fromJSON(JSON.stringify({ version: 2, futureCollection: [{}], connections: [{ name: "web", future_field: 1 }] }));
    expect(bundle.version).toBe(1);
    expect(bundle.newer_schema).toBe(2);
    expect(bundle.connections).toEqual([{ name: "web", future_field: 1 }]);
    expect(fromJSON(JSON.stringify({ version: 1 })).newer_schema).toBeUndefined();
  });

  it("refuses a file only newer readers can read correctly", () => {
    expect(() => fromJSON(JSON.stringify({ version: 2, min_reader_version: 2 }))).toThrow(/newer version/);
    expect(fromJSON(JSON.stringify({ version: 2, min_reader_version: 1 })).newer_schema).toBe(2);
  });

  it("refuses a file without a usable schema version", () => {
    for (const version of [undefined, 0, 1.5, "1"]) {
      expect(() => fromJSON(JSON.stringify({ version }))).toThrow(/Not a Voltius export bundle/);
    }
    expect(() => fromJSON(JSON.stringify([{ version: 1 }]))).toThrow(/Not a Voltius export bundle/);
  });
});

describe("madeByNewerVoltius", () => {
  const made = (file: object, running: string | null) => madeByNewerVoltius(fromJSON(JSON.stringify({ version: 1, ...file })), running);

  it("flags a same-schema file written by a newer app", () => {
    expect(made({ app_version: "0.96.0" }, "0.95.0")).toBe(true);
    expect(made({ app_version: "0.95.0" }, "0.95.0")).toBe(false);
    expect(made({ app_version: "0.94.2" }, "0.95.0")).toBe(false);
  });

  it("flags a newer schema even when versions are unknown", () => {
    expect(made({ version: 2 }, null)).toBe(true);
    expect(made({}, "0.95.0")).toBe(false);
    expect(made({ app_version: "0.96.0" }, null)).toBe(false);
  });
});

describe("detectFormat", () => {
  it("finds an encrypted backup wherever its type sits in the object", () => {
    const file = JSON.stringify({ data: "x".repeat(200), salt: "s", nonce: "n", version: 2, type: "voltius-encrypted" });
    expect(detectFormat(file)).toBe("voltius-encrypted");
  });

  it("leaves a plain export as json", () => {
    expect(detectFormat(JSON.stringify({ version: 1, connections: [] }))).toBe("json");
  });
});
