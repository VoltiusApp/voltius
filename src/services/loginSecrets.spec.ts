import { describe, expect, it } from "vitest";
import type { LoginScript } from "@/types";
import { decodeLoginSecrets, encodeLoginSecrets } from "./loginSecrets";

const secretStep = (id: string): LoginScript => ({ id, expect: "assword:", send: "", source: "secret" });

describe("login secrets", () => {
  it("come back by the id of their answer", () => {
    const secrets = new Map([["a", "first"], ["b", "second"]]);
    expect(decodeLoginSecrets(encodeLoginSecrets([secretStep("a"), secretStep("b")], secrets))).toEqual(secrets);
  });

  it("are dropped for answers that are gone or send something else now", () => {
    const secrets = new Map([["a", "first"], ["b", "second"], ["c", "third"]]);
    const stored = encodeLoginSecrets([secretStep("a"), { ...secretStep("b"), source: "password" }], secrets);
    expect(decodeLoginSecrets(stored)).toEqual(new Map([["a", "first"]]));
    expect(encodeLoginSecrets([], secrets)).toBe("");
    expect(encodeLoginSecrets([secretStep("a")], new Map([["a", ""]]))).toBe("");
  });

  it.each([null, undefined, "", '{"v":1,"values":{}}', '{"v":1,"values":{"a":1}}'])("reads %s as none", (stored) => {
    expect(decodeLoginSecrets(stored)?.size).toBe(0);
  });

  it.each(["not json", "null", "[]", '{"v":2,"values":{"a":"x"}}', '{"v":1}'])("says that it can't read %s", (stored) => {
    expect(decodeLoginSecrets(stored)).toBeNull();
  });
});
