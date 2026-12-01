import { describe, expect, it } from "vitest";
import { changesOf, hashFields, hashValues, importLinkKey, readLinkDoc, type PmLink } from "./links";

const link = (over: Partial<PmLink> = {}): PmLink => ({
  manager: "bitwarden",
  itemId: "l1",
  objects: [{ kind: "connection", id: "c1" }],
  fields: { password: "h-old", username: "h-user" },
  here: { password: "h-old", username: "h-user" },
  declined: {},
  ...over,
});

describe("changesOf", () => {
  it("reports nothing for an unchanged entry", () => {
    expect(changesOf(link(), { password: "h-old", username: "h-user" }, { password: "h-old", username: "h-user" })).toEqual([]);
  });

  it("reports a field changed in the password manager", () => {
    expect(changesOf(link(), { password: "h-new", username: "h-user" }, { password: "h-old", username: "h-user" })).toEqual([
      { field: "password", there: "changed", hereChanged: false },
    ]);
  });

  it("does not report a declined version again, but a newer one", () => {
    const declined = link({ declined: { password: "h-new" } });
    expect(changesOf(declined, { password: "h-new", username: "h-user" }, { password: "h-old", username: "h-user" })).toEqual([]);
    expect(changesOf(declined, { password: "h-newer", username: "h-user" }, { password: "h-old", username: "h-user" })).toHaveLength(1);
  });

  it("marks a field changed on both sides as a conflict", () => {
    expect(changesOf(link(), { password: "h-new", username: "h-user" }, { password: "h-mine", username: "h-user" })).toEqual([
      { field: "password", there: "changed", hereChanged: true },
    ]);
  });

  it("reports a removed entry as removed", () => {
    expect(changesOf(link(), null, {})).toEqual([{ field: "*", there: "removed", hereChanged: false }]);
  });

  it("reports a field the manager dropped", () => {
    expect(changesOf(link(), { username: "h-user" }, { password: "h-old", username: "h-user" })).toEqual([
      { field: "password", there: "changed", hereChanged: false },
    ]);
  });
});

describe("hashFields", () => {
  it("hashes each present field and never keeps the value", async () => {
    const h = await hashFields({ username: "root", password: "pw", privateKey: null, publicKey: null, totp: null, host: null, port: null }, await importLinkKey(new Uint8Array(32)));
    expect(Object.keys(h).sort()).toEqual(["password", "username"]);
    expect(h.password).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(h)).not.toContain("pw\"");
  });
});

describe("readLinkDoc", () => {
  it("keeps only well-formed links", () => {
    const doc = readLinkDoc({ version: 1, links: [link(), { manager: "evil" }, null] });
    expect(doc.links).toHaveLength(1);
    expect(readLinkDoc("garbage")).toEqual({ version: 1, links: [] });
  });

  it("keeps links of every supported manager", () => {
    const managers = ["onepassword", "bitwarden", "protonpass"] as const;
    const doc = readLinkDoc({ version: 1, links: managers.map((manager) => ({ ...link(), manager })) });
    expect(doc.links.map((l) => l.manager)).toEqual([...managers]);
  });
});

describe("keyed checksums", () => {
  it("are not the plain SHA-256 of a value, and depend on the device key", async () => {
    const a = await hashValues({ password: "hunter2" }, await importLinkKey(new Uint8Array(32).fill(1)));
    const b = await hashValues({ password: "hunter2" }, await importLinkKey(new Uint8Array(32).fill(2)));
    const plain = "f52fbd32b2b3b86ff88ef6c490628285f482af15ddcb29541f94bcf526a3f6c7";
    expect(a.password).not.toBe(plain);
    expect(a.password).not.toBe(b.password);
  });
});
