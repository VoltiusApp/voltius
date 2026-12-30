import { describe, expect, it } from "vitest";
import { EXPANDED_MIN, MEDIUM_MIN, windowClass } from "./windowClassCore";

const TABLET = 1024;

describe("windowClass", () => {
  it("uses the Material 3 boundaries: compact < 600, medium < 840", () => {
    expect(windowClass(599, TABLET)).toBe("compact");
    expect(windowClass(MEDIUM_MIN, TABLET)).toBe("medium");
    expect(windowClass(839, TABLET)).toBe("medium");
    expect(windowClass(EXPANDED_MIN, TABLET)).toBe("expanded");
  });

  it("treats 0 and a huge width as compact and expanded", () => {
    expect(windowClass(0, TABLET)).toBe("compact");
    expect(windowClass(100_000, TABLET)).toBe("expanded");
  });

  it("keeps a phone compact in landscape and an 8-inch tablet wide", () => {
    expect(windowClass(932, 430)).toBe("compact");
    expect(windowClass(1133, 744)).toBe("expanded");
  });
});
