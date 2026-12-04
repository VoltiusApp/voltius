// @vitest-environment jsdom
import { describe, test, expect } from "vitest";
import { lastWriteWins } from "./handler";
import { USER_DATA_HANDLERS } from "./registry";

describe("lastWriteWins", () => {
  test("takes remote when local is missing", () => {
    expect(lastWriteWins(null, { a: 1 }, "2026-01-01", "2025-01-01")).toEqual({ value: { a: 1 }, updated: true });
  });

  test("keeps local when remote is missing", () => {
    expect(lastWriteWins({ a: 1 }, null, "2025-01-01", "2026-01-01")).toEqual({ value: { a: 1 }, updated: false });
  });

  test("newer remote wins", () => {
    expect(lastWriteWins({ a: 1 }, { a: 2 }, "2025-01-01", "2026-01-01")).toEqual({ value: { a: 2 }, updated: true });
  });

  test("equal timestamps keep local", () => {
    expect(lastWriteWins({ a: 1 }, { a: 2 }, "2026-01-01", "2026-01-01")).toEqual({ value: { a: 1 }, updated: false });
  });
});

describe("registered handlers", () => {
  // These merge row by row and `appSettings` setting by setting; every other section is taken whole.
  const ROW_MERGED = ["vaults", "sftpPairs"];
  const CUSTOM_MERGE = [...ROW_MERGED, "appSettings"];

  test("every handler merges last-write-wins, bar the documented exceptions", () => {
    expect(USER_DATA_HANDLERS.length).toBeGreaterThan(0);
    for (const h of USER_DATA_HANDLERS) {
      if (CUSTOM_MERGE.includes(h.key)) expect(h.merge, h.key).not.toBe(lastWriteWins);
      else expect(h.merge, h.key).toBe(lastWriteWins);
    }
  });

  test("every handler exposes touch()", () => {
    for (const h of USER_DATA_HANDLERS) {
      expect(typeof h.touch, h.key).toBe("function");
    }
  });

  test("touch advances the timestamp of every section taken whole", () => {
    // A row-merged section derives its timestamp from row clocks, and its rows
    // merge whatever that timestamp says, so it has nothing to advance.
    for (const h of USER_DATA_HANDLERS.filter((x) => !ROW_MERGED.includes(x.key))) {
      const before = h.getTimestamp();
      h.touch();
      expect(h.getTimestamp() > before, h.key).toBe(true);
    }
  });
});
