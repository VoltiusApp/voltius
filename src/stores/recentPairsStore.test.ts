// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({ teamIds: new Set<string>(), scheduleSync: vi.fn() }));
vi.mock("@/services/teamConnectionIds", () => ({ isTeamConnection: (id: string) => h.teamIds.has(id) }));
vi.mock("@/services/sync", () => ({ scheduleSync: () => h.scheduleSync() }));

import type { PairEnds } from "@/services/sftpPairs";
import { MAX_KEPT, useRecentPairsStore } from "./recentPairsStore";

const KEY = "voltius-sftp-recent-pairs";
const end = (connectionId: string, path = "/") => ({ kind: "remote" as const, connectionId, path });
const ends = (left: string, right: string, path?: string): PairEnds => ({ left: end(left, path), right: end(right, path) });
const store = () => useRecentPairsStore.getState();
const onDisk = () => JSON.parse(localStorage.getItem(KEY)!).state.rows;

beforeEach(() => {
  h.teamIds = new Set();
  localStorage.clear();
  useRecentPairsStore.setState({ rows: [] });
});

test("the last pair opened comes first, with the last folders shown", () => {
  store().note(ends("a", "b", "/old"));
  store().note(ends("a", "c"));
  store().note(ends("a", "b", "/new"));

  expect(store().rows).toEqual([ends("a", "b", "/new"), ends("a", "c")]);
});

test("a couple of hosts is one entry, in the direction used last", () => {
  store().note(ends("a", "b"));
  store().note(ends("b", "a"));

  expect(store().rows).toEqual([ends("b", "a")]);
});

test("only the latest pairs are kept, and one can be removed whichever way round it is named", () => {
  for (let i = 0; i < MAX_KEPT + 3; i++) store().note(ends("a", `h${i}`));
  expect(store().rows).toHaveLength(MAX_KEPT);

  store().remove(ends(`h${MAX_KEPT + 2}`, "a"));
  expect(store().rows[0]).toEqual(ends("a", `h${MAX_KEPT + 1}`));
});

test("a pair with a team host stays in memory, even once access to the host is gone", () => {
  h.teamIds = new Set(["team"]);
  store().note(ends("a", "team", "/secret"));
  expect(store().rows).toHaveLength(1);
  expect(onDisk()).toEqual([]);

  h.teamIds = new Set();
  store().note(ends("a", "b"));
  store().note(ends("a", "team", "/secret/deeper"));

  expect(store().rows).toHaveLength(2);
  expect(onDisk()).toEqual([ends("a", "b")]);
});

test("recents come back from disk without anything that is not a pair", async () => {
  localStorage.setItem(KEY, JSON.stringify({ state: { rows: [ends("a", "b"), { left: end("a") }, null, "x"] }, version: 0 }));
  await useRecentPairsStore.persist.rehydrate();
  expect(store().rows).toEqual([ends("a", "b")]);
});

test("recents are never pushed to the account", async () => {
  store().note(ends("a", "b"));
  await Promise.resolve();
  expect(h.scheduleSync).not.toHaveBeenCalled();
});
