// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({ scheduleSync: vi.fn() }));
vi.mock("@/services/sync", () => ({ scheduleSync: () => h.scheduleSync() }));

import { savedPairs, type PairBody } from "@/services/sftpPairs";
import { isAliveRow, TOMBSTONE_TTL_MS } from "@/services/syncedRows";
import { withRemoteApply } from "./remoteApplyGuard";
import { useSftpPairsStore } from "./sftpPairsStore";

const pair: PairBody = {
  name: "dev to deploy",
  left: { kind: "remote", connectionId: "c-dev", path: "/srv/app" },
  right: { kind: "local", path: "/home/u/build" },
};
const store = () => useSftpPairsStore.getState();
const pushed = () => vi.waitFor(() => expect(h.scheduleSync).toHaveBeenCalled());

beforeEach(() => {
  h.scheduleSync.mockClear();
  useSftpPairsStore.setState({ rows: {} });
});

test("a saved pair is listed, stamped and pushed", async () => {
  const id = store().save(pair);

  expect(savedPairs(store().rows)).toEqual([{ id, ...pair }]);
  expect(Date.parse(store().rows[id].updatedAt)).toBeGreaterThan(0);
  await pushed();
});

test("renaming or repointing a pair moves its clock and keeps the rest", () => {
  const id = store().save(pair);
  useSftpPairsStore.setState((s) => ({ rows: { [id]: { ...s.rows[id], updatedAt: "2026-01-01T00:00:00.000Z" } } }));

  store().change(id, { name: "prod" });
  store().change(id, { right: { kind: "local", path: "/tmp" } });

  expect(savedPairs(store().rows)).toEqual([{ id, name: "prod", left: pair.left, right: { kind: "local", path: "/tmp" } }]);
  expect(store().rows[id].updatedAt > "2026-01-01T00:00:00.000Z").toBe(true);
});

test("a deleted pair leaves a tombstone without its hosts or folders", () => {
  const id = store().save(pair);
  store().remove(id);

  expect(savedPairs(store().rows)).toEqual([]);
  expect(isAliveRow(store().rows[id])).toBe(false);
  expect(Object.keys(store().rows[id]).sort()).toEqual(["deletedAt", "updatedAt"]);
  expect(JSON.stringify(store().rows)).not.toContain("/srv/app");
});

test("a pair stamped by a device whose clock runs ahead can still be deleted", () => {
  const id = store().save(pair);
  const ahead = new Date(Date.now() + 3600_000).toISOString();
  useSftpPairsStore.setState((s) => ({ rows: { [id]: { ...s.rows[id], updatedAt: ahead } } }));

  store().remove(id);

  expect(isAliveRow(store().rows[id])).toBe(false);
});

test("a deleted or unknown pair is left alone", () => {
  const id = store().save(pair);
  store().remove(id);
  const tombstone = store().rows[id];

  store().change(id, { name: "back" });
  store().remove(id);
  store().change("nope", { name: "x" });

  expect(store().rows).toEqual({ [id]: tombstone });
});

test("rows from another device are taken as they are, minus expired tombstones", () => {
  const stale = new Date(Date.now() - TOMBSTONE_TTL_MS - 1000).toISOString();
  const at = "2026-11-01T00:00:00.000Z";

  withRemoteApply(at, () => store().applySynced({ p1: { ...pair, updatedAt: at }, old: { updatedAt: stale, deletedAt: stale } }));

  expect(store().rows).toEqual({ p1: { ...pair, updatedAt: at } });
  expect(h.scheduleSync).not.toHaveBeenCalled();
});

test("only the rows are written to disk, and only pairs are read back", () => {
  const id = store().save(pair);
  const { partialize, merge } = useSftpPairsStore.persist.getOptions();
  const onDisk = partialize!(store());
  expect(onDisk).toEqual({ rows: { [id]: store().rows[id] } });

  expect(merge!({ rows: { ...onDisk.rows, junk: { name: "half a pair" } } }, store()).rows).toEqual(onDisk.rows);
  expect(merge!(undefined, store()).rows).toEqual({});
});
