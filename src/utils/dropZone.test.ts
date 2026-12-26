import { describe, expect, it } from "vitest";
import { dropZone } from "./dropZone";

const rect = { left: 0, top: 0, width: 100, height: 40 };

describe("dropZone", () => {
  it("splits a plain card into halves along the axis", () => {
    expect(dropZone(rect, 10, 20, "x", false)).toBe("before");
    expect(dropZone(rect, 90, 20, "x", false)).toBe("after");
  });

  it("keeps the middle half of a nestable card for dropping into it", () => {
    expect(dropZone(rect, 10, 20, "x", true)).toBe("before");
    expect(dropZone(rect, 50, 20, "x", true)).toBe("into");
    expect(dropZone(rect, 90, 20, "x", true)).toBe("after");
  });

  it("reads y on the y axis", () => {
    expect(dropZone(rect, 90, 5, "y", false)).toBe("before");
    expect(dropZone(rect, 10, 35, "y", false)).toBe("after");
    expect(dropZone(rect, 90, 20, "y", true)).toBe("into");
  });
});
