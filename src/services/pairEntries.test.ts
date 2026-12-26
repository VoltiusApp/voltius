import { expect, test } from "vitest";
import type { Connection } from "@/types";
import { MAX_RECENT, pairEntries } from "./pairEntries";
import type { PairEnds, SavedPair } from "./sftpPairs";

const connection = (id: string) => ({ id, name: id }) as Connection;
const ends = (left: string, right: string): PairEnds => ({
  left: { kind: "remote", connectionId: left, path: "/l" },
  right: { kind: "remote", connectionId: right, path: "/r" },
});
const saved = (id: string, pair: PairEnds): SavedPair => ({ id, name: id, ...pair });
const sources = (...ids: string[]) => ({ connections: ids.map(connection), devices: [], wslDistros: [], os: "linux" });
const list = (savedPairs: SavedPair[], recents: PairEnds[], ...ids: string[]) =>
  pairEntries(savedPairs, recents, sources(...ids), () => "named").map(({ pair, saved: kept, hosts }) => [pair.name, kept, typeof hosts === "string" ? hosts : "open"]);

test("saved pairs come first, then the recent ones", () => {
  expect(list([saved("mine", ends("a", "b"))], [ends("a", "c")], "a", "b", "c")).toEqual([["mine", true, "open"], ["named", false, "open"]]);
});

test("a recent pair is hidden behind a saved one on the same hosts, either way round", () => {
  expect(list([saved("mine", ends("a", "b"))], [ends("b", "a")], "a", "b")).toEqual([["mine", true, "open"]]);
});

test("without its host a saved pair stays, unavailable, and a recent one goes", () => {
  expect(list([saved("mine", ends("a", "gone"))], [ends("b", "gone")], "a", "b")).toEqual([["mine", true, "hostUnavailable"]]);
});

test("hidden recents leave their place to the next ones", () => {
  const recents = [ends("a", "gone"), ...Array.from({ length: MAX_RECENT + 1 }, (_, i) => ends("a", `h${i}`))];
  expect(list([], recents, "a", ...recents.map((_, i) => `h${i}`))).toHaveLength(MAX_RECENT);
});
