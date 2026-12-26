import { describe, expect, it } from "vitest";
import { compilePattern, findRanges } from "./keywordPatterns";

const found = (source: string, text: string) => findRanges([source], [text])[0][0].map(([start, end]) => text.slice(start, end));

describe("compilePattern", () => {
  it("takes real regular expressions, lookarounds and Unicode classes included", () => {
    expect(compilePattern("(?<=port )\\d+(?!\\d)")).not.toBeNull();
    expect(compilePattern("\\p{Lu}+")?.flags).toContain("u");
  });

  it("accepts the needless escapes other tools allow", () => {
    expect(found("[0-9a-f]{2}\\:[0-9a-f]{2}\\-x", "0a:1b-x")).toEqual(["0a:1b-x"]);
  });

  it("refuses a Unicode class it could only read as plain letters", () => {
    expect(compilePattern("\\p{L}+\\:")).toBeNull();
    expect(compilePattern("\\u{1F600}\\:")).toBeNull();
  });

  it("returns null for something that is not a pattern", () => {
    expect(compilePattern("(")).toBeNull();
    expect(compilePattern("[z-a]")).toBeNull();
  });
});

describe("findRanges", () => {
  it("finds addresses, numbers and ports", () => {
    const line = "PJSIP/100 10.0.0.1:5060 00:1A:2b:3C:4d:5E fe80::1 rtt 12.5ms";
    expect(found("\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b", line)).toEqual(["10.0.0.1"]);
    expect(found("\\b(?:[0-9a-f]{2}:){5}[0-9a-f]{2}\\b", line)).toEqual(["00:1A:2b:3C:4d:5E"]);
    expect(found("(?<=\\d{1,3}(?:\\.\\d{1,3}){3}:)\\d{1,5}\\b", `${line} 10:11:12 aa:bb:cc:dd:55:66`)).toEqual(["5060"]);
    expect(found("\\b\\d+\\.\\d+(?=ms)", line)).toEqual(["12.5"]);
  });

  it("ignores case", () => {
    expect(found("error \\w+", "ERROR Disk")).toEqual(["ERROR Disk"]);
  });

  it("gets past empty matches", () => {
    expect(found("x*", "axxb𝒆x")).toEqual(["xx", "x"]);
  });

  it("joins matches of one pattern that touch", () => {
    expect(found(".", "abc")).toEqual(["abc"]);
  });

  it("answers per pattern and per text, with nothing for a broken pattern", () => {
    expect(findRanges(["a", "(", "b"], ["ab", "b"])).toEqual([[[[0, 1]], []], [[], []], [[[1, 2]], [[0, 1]]]]);
  });
});
