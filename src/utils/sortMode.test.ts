// @vitest-environment jsdom
import { describe, expect, test } from "vitest";
import { sortByMode } from "@/utils/sortMode";

const item = (id: string, name: string, day: number, sort_key?: string) => ({
  id,
  name,
  created_at: `2026-01-0${day}T00:00:00Z`,
  sort_key,
});

describe("sortByMode", () => {
  const items = [item("a", "Charlie", 2), item("b", "Alpha", 3), item("c", "Bravo", 1)];

  test("custom puts a keyed object before unkeyed ones, which stay oldest first", () => {
    const withKeyed = [...items, item("d", "Delta", 4, "0V")];
    expect(sortByMode(withKeyed, "custom").map((x) => x.id)).toEqual(["d", "c", "a", "b"]);
  });

  test("custom breaks equal effective keys by id", () => {
    const tied = [item("z", "Z", 1, "5"), item("m", "M", 2, "5"), item("p", "P", 3, "3")];
    expect(sortByMode(tied, "custom").map((x) => x.id)).toEqual(["p", "m", "z"]);
  });

  test("name-asc and newest are unchanged", () => {
    expect(sortByMode(items, "name-asc").map((x) => x.id)).toEqual(["b", "c", "a"]);
    expect(sortByMode(items, "newest").map((x) => x.id)).toEqual(["b", "a", "c"]);
  });
});
