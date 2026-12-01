import { describe, expect, it } from "vitest";
import { submittedSetting } from "./submittedSetting";

const complete = (s: { v: string }) => (s.v.length >= 3 ? { v: s.v.trim() } : undefined);

describe("submittedSetting", () => {
  const saved = { v: "old" };
  it("saves a complete edit", () => {
    expect(submittedSetting({ v: "new " }, saved, complete)).toEqual({ v: "new" });
  });
  it("keeps the saved setting while the edit is unfinished", () => {
    expect(submittedSetting({ v: "n" }, saved, complete)).toBe(saved);
    expect(submittedSetting({ v: "n" }, undefined, complete)).toBeUndefined();
  });
  it("clears it once turned off", () => {
    expect(submittedSetting(undefined, saved, complete)).toBeUndefined();
  });
});
