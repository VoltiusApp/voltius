import { expect, test } from "vitest";
import { EPOCH, isAliveRow, mergeRows, newestRowTimestamp, parseRows, pruneTombstones, TOMBSTONE_TTL_MS, type RowClock } from "./syncedRows";

type Row = RowClock & { at?: { path: string; depth: number } };

const T1 = "2026-11-01T00:00:00.000Z";
const T2 = "2026-11-02T00:00:00.000Z";
const T3 = "2026-11-03T00:00:00.000Z";

test("rows only one side has are kept, and only a remote one counts as a change", () => {
  const merged = mergeRows<Row>({ a: { updatedAt: T1 } }, { b: { updatedAt: T1 } });
  expect(Object.keys(merged.value).sort()).toEqual(["a", "b"]);
  expect(merged.updated).toBe(true);
  expect(mergeRows<Row>({ a: { updatedAt: T1 } }, {}).updated).toBe(false);
});

test("the newer row wins whole, and equal clocks keep local", () => {
  const older: Row = { updatedAt: T1, at: { path: "/old", depth: 1 } };
  const newer: Row = { updatedAt: T2, at: { path: "/new", depth: 2 } };
  expect(mergeRows({ a: older }, { a: newer })).toEqual({ value: { a: newer }, updated: true });
  expect(mergeRows({ a: newer }, { a: older })).toEqual({ value: { a: newer }, updated: false });
  expect(mergeRows({ a: older }, { a: { ...newer, updatedAt: T1 } }).value.a).toEqual(older);
});

test("a nested value whose keys arrive in another order is not a change", () => {
  const local: Row = { updatedAt: T1, at: { path: "/srv", depth: 1 } };
  const remote: Row = { at: { depth: 1, path: "/srv" }, updatedAt: T1 };
  expect(mergeRows({ a: local }, { a: remote }).updated).toBe(false);
});

test("a deletion reaches the side that never saw it, and a later edit brings the row back", () => {
  const deleted = mergeRows<Row>({ a: { updatedAt: T1 } }, { a: { updatedAt: T1, deletedAt: T2 } }).value.a;
  expect(deleted.deletedAt).toBe(T2);
  expect(isAliveRow(deleted)).toBe(false);

  const revived = mergeRows<Row>({ a: { updatedAt: T1, deletedAt: T2 } }, { a: { updatedAt: T3, at: { path: "/x", depth: 0 } } }).value.a;
  expect(revived).toEqual({ updatedAt: T3, at: { path: "/x", depth: 0 }, deletedAt: T2 });
  expect(isAliveRow(revived)).toBe(true);
});

test("parsing keeps what the row parser accepts", () => {
  const onlyClocked = (r: Record<string, unknown>): Row | null => (typeof r.updatedAt === "string" ? { updatedAt: r.updatedAt } : null);
  expect(parseRows({ a: { updatedAt: T1, extra: 1 }, b: { name: "no clock" }, c: null, d: "text" }, onlyClocked)).toEqual({ a: { updatedAt: T1 } });
  expect(parseRows(undefined, onlyClocked)).toEqual({});
  expect(parseRows("text", onlyClocked)).toEqual({});
});

test("a tombstone is dropped once it is past its time to live, a revived row never", () => {
  const now = Date.parse(T3) + TOMBSTONE_TTL_MS + 1000;
  const rows: Record<string, Row> = {
    stale: { updatedAt: T1, deletedAt: T3 },
    revived: { updatedAt: T3, deletedAt: T1 },
    live: { updatedAt: T1 },
  };
  expect(Object.keys(pruneTombstones(rows, now)).sort()).toEqual(["live", "revived"]);
  expect(Object.keys(pruneTombstones(rows, Date.parse(T3))).sort()).toEqual(["live", "revived", "stale"]);
});

test("the newest timestamp counts deletions, and is the epoch with no rows", () => {
  expect(newestRowTimestamp({ a: { updatedAt: T1 }, b: { updatedAt: T1, deletedAt: T3 } })).toBe(T3);
  expect(newestRowTimestamp({})).toBe(EPOCH);
});
