import { describe, expect, it, vi } from "vitest";
import { appendHistory, searchHistory, withHistory, type DbHistoryEntry } from "./history";

const entry = (id: string, hostId: string, sql = `SELECT ${id}`, extra: Partial<DbHistoryEntry> = {}): DbHistoryEntry =>
  ({ id, hostId, sql, at: 0, durationMs: 1, rows: 1, ...extra });

describe("query history", () => {
  it("caps each host on its own, dropping that host's oldest entries", () => {
    let list: DbHistoryEntry[] = [entry("b1", "b")];
    for (const id of ["a1", "a2", "a3"]) list = appendHistory(list, entry(id, "a"), 2);
    expect(list.map((e) => e.id)).toEqual(["b1", "a2", "a3"]);
    expect(appendHistory(list, entry("b2", "b"), 2).map((e) => e.id)).toEqual(["b1", "a2", "a3", "b2"]);
  });

  it("searches one host's SQL and errors, newest first", () => {
    const list = [
      entry("1", "a", "SELECT * FROM orders"),
      entry("2", "b", "SELECT * FROM orders"),
      entry("3", "a", "DELETE FROM users", { error: "permission denied for orders" }),
      entry("4", "a", "SELECT now()"),
    ];
    expect(searchHistory(list, "a", "").map((e) => e.id)).toEqual(["4", "3", "1"]);
    expect(searchHistory(list, "a", "ORDERS").map((e) => e.id)).toEqual(["3", "1"]);
  });

  it("records a statement's outcome, and a failure before rethrowing it", async () => {
    const record = vi.fn();
    await withHistory(record, { hostId: "a", sql: "SELECT 1" }, async () => 7, (n) => ({ rows: n, elapsedMs: 5 }));
    expect(record).toHaveBeenLastCalledWith({ hostId: "a", sql: "SELECT 1", rows: 7, durationMs: 5 });
    await expect(withHistory(record, { hostId: "a", sql: "BAD", agent: true }, async () => { throw new Error("nope"); }, () => ({ rows: 0, elapsedMs: 0 })))
      .rejects.toThrow("nope");
    expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ sql: "BAD", agent: true, rows: null, error: "nope" }));
  });

  it("keeps a statement's outcome when recording it fails", async () => {
    const record = vi.fn(() => { throw new DOMException("full", "QuotaExceededError"); });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(withHistory(record, { hostId: "a", sql: "SELECT 1" }, async () => 7, (n) => ({ rows: n, elapsedMs: 5 }))).resolves.toBe(7);
    await expect(withHistory(record, { hostId: "a", sql: "BAD" }, async () => { throw new Error("nope"); }, () => ({ rows: 0, elapsedMs: 0 })))
      .rejects.toThrow("nope");
    expect(record).toHaveBeenCalledTimes(2);
  });
});
