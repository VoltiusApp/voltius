import { expect, test, vi } from "vitest";
import { versionCache } from "./versionCache";

const loaded = (id: string) => ({ payload: { files: {}, secrets: {} }, capturedAt: id });

test("keeps_the_selected_version_and_the_five_most_recent_others", async () => {
  const load = vi.fn(async (id: string) => loaded(id));
  const cache = versionCache(load);
  cache.select("selected");
  await cache.get("selected");
  for (const id of ["a", "b", "c", "d", "e", "f"]) await cache.get(id);
  expect(load).toHaveBeenCalledTimes(7);

  await cache.get("selected");
  for (const id of ["b", "c", "d", "e", "f"]) await cache.get(id);
  expect(load).toHaveBeenCalledTimes(7);

  await cache.get("a");
  expect(load).toHaveBeenCalledTimes(8);
  await cache.get("selected");
  expect(load).toHaveBeenCalledTimes(8);
});

test("a_reused_version_moves_to_the_back_of_the_eviction_order", async () => {
  const load = vi.fn(async (id: string) => loaded(id));
  const cache = versionCache(load);
  for (const id of ["a", "b", "c", "d", "e"]) await cache.get(id);
  await cache.get("a");
  await cache.get("f");
  await cache.get("a");
  expect(load).toHaveBeenCalledTimes(6);
  await cache.get("b");
  expect(load).toHaveBeenCalledTimes(7);
});

test("a_failed_load_is_retried_and_concurrent_loads_are_shared", async () => {
  const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockImplementation(async (id: string) => loaded(id));
  const cache = versionCache(load);
  await expect(cache.get("a")).rejects.toThrow("offline");
  const [x, y] = [cache.get("a"), cache.get("a")];
  expect(x).toBe(y);
  await x;
  expect(load).toHaveBeenCalledTimes(2);
});
