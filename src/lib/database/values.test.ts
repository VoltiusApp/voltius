import { describe, expect, it } from "vitest";
import type { DbValue } from "@/services/database";
import { cellText, isPreview } from "./values";
import { jsonValue, sqlLiteral } from "./export";

const preview: DbValue = { t: "text_preview", v: { len: 5000, text: "ab" } };

describe("text previews", () => {
  it("show their text with an ellipsis", () => {
    expect(cellText(preview)).toBe("ab…");
  });

  it("count as previews, like clipped bytes", () => {
    expect(isPreview(preview)).toBe(true);
    expect(isPreview({ t: "bytes", v: { len: 100, hex: "00".repeat(64) } })).toBe(true);
    expect(isPreview({ t: "bytes", v: { len: 2, hex: "0000" } })).toBe(false);
    expect(isPreview({ t: "text", v: "ab" })).toBe(false);
  });

  it("export their loaded text", () => {
    expect(jsonValue(preview)).toBe("ab");
    expect(sqlLiteral("postgres", preview)).toBe("'ab'");
  });
});
