// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { detectFormat, fromJSON } from "./formats";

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
