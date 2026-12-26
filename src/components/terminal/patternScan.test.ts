import { describe, expect, it, vi } from "vitest";
import { createPatternScan } from "./patternScan";
import { findRanges } from "@/utils/keywordPatterns";

const PATTERNS = [
  { source: "\\d+", color: "blue" as const },
  { source: "b", color: "red" as const },
];
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe("createPatternScan", () => {
  it("answers null first, then the coloured matches from memory", async () => {
    const run = vi.fn(async (sources: string[], texts: string[]) => findRanges(sources, texts));
    const onResults = vi.fn();
    const scan = createPatternScan(PATTERNS, onResults, run);
    expect(scan.matches("a1b")).toBeNull();
    expect(scan.matches("22")).toBeNull();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(["\\d+", "b"], ["a1b", "22"]);
    expect(onResults).toHaveBeenCalledTimes(1);
    expect(scan.matches("a1b")).toEqual([{ start: 1, end: 2, color: "blue" }, { start: 2, end: 3, color: "red" }]);
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("asks again for a line that got no answer, once something repaints", async () => {
    const run = vi.fn(async (sources: string[], texts: string[]) => (run.mock.calls.length > 1 ? findRanges(sources, texts) : null));
    const onResults = vi.fn();
    const scan = createPatternScan(PATTERNS, onResults, run);
    scan.matches("1");
    await settle();
    expect(onResults).not.toHaveBeenCalled();
    expect(scan.matches("1")).toBeNull();
    await settle();
    expect(scan.matches("1")).toEqual([{ start: 0, end: 1, color: "blue" }]);
  });

  it("asks for one batch at a time and forgets lines asked for meanwhile", async () => {
    const pending: (() => void)[] = [];
    const run = vi.fn((sources: string[], texts: string[]) =>
      new Promise<ReturnType<typeof findRanges>>((resolve) => pending.push(() => resolve(findRanges(sources, texts)))));
    const scan = createPatternScan(PATTERNS, () => {}, run);
    scan.matches("one");
    await settle();
    scan.matches("scrolled away");
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    pending[0]();
    await settle();
    scan.matches("still there");
    await settle();
    expect(run.mock.calls[1][1]).toEqual(["still there"]);
  });

  it("stays silent once disposed", async () => {
    const onResults = vi.fn();
    const scan = createPatternScan(PATTERNS, onResults, async (sources, texts) => findRanges(sources, texts));
    scan.matches("1");
    scan.dispose();
    await settle();
    expect(onResults).not.toHaveBeenCalled();
  });
});
