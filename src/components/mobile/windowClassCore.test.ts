import { describe, expect, it } from "vitest";
import { EXPANDED_MIN, MEDIUM_MIN, windowClass } from "./windowClassCore";

describe("windowClass", () => {
  it("uses the Material 3 boundaries: compact < 600, medium < 840", () => {
    expect(windowClass(599)).toBe("compact");
    expect(windowClass(MEDIUM_MIN)).toBe("medium");
    expect(windowClass(839)).toBe("medium");
    expect(windowClass(EXPANDED_MIN)).toBe("expanded");
  });

  it("treats 0 and a huge width as compact and expanded", () => {
    expect(windowClass(0)).toBe("compact");
    expect(windowClass(100_000)).toBe("expanded");
  });
});
