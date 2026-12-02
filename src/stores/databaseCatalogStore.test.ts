import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/database/metadata", () => ({
  allColumns: vi.fn(),
  describeTable: vi.fn(),
  listDatabases: vi.fn(),
  listObjects: vi.fn(),
  listSchemas: vi.fn(),
}));

import { catalogKeys, dropCatalog, invalidateCatalog, load } from "./databaseCatalogStore";

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

/** True when `key` is cached: a non-forced load then returns without fetching. */
async function cached(key: string): Promise<boolean> {
  const fetch = vi.fn(async () => "fresh");
  await load(key, fetch);
  return fetch.mock.calls.length === 0;
}

describe("databaseCatalogStore load epochs", () => {
  it("does not repopulate a dropped session with a load that was still running", async () => {
    const key = catalogKeys.schemas("closed");
    const slow = deferred<string>();
    const loading = load(key, () => slow.promise);
    dropCatalog("closed");
    slow.resolve("stale");
    // The caller still gets its value…
    await expect(loading).resolves.toBe("stale");
    // …but the cache stays empty.
    expect(await cached(key)).toBe(false);
  });

  it("starts a new load after invalidation and ignores the older one when it finishes last", async () => {
    const key = catalogKeys.databases("s-inv");
    const old = deferred<string>();
    const first = load(key, () => old.promise);
    invalidateCatalog("s-inv");
    const fetchNew = vi.fn(async () => "new");
    await expect(load(key, fetchNew)).resolves.toBe("new");
    expect(fetchNew).toHaveBeenCalledTimes(1);
    old.resolve("old");
    await first;
    await expect(load(key, async () => "unused")).resolves.toBe("new");
  });

  it("keeps in-flight loads of other schemas when one schema is invalidated", async () => {
    const keyA = catalogKeys.objects("s-part", "a", "table");
    const keyB = catalogKeys.objects("s-part", "b", "table");
    const a = deferred<string[]>();
    const b = deferred<string[]>();
    const loadA = load(keyA, () => a.promise);
    const loadB = load(keyB, () => b.promise);
    invalidateCatalog("s-part", "b");
    a.resolve(["t1"]);
    b.resolve(["t2"]);
    await Promise.all([loadA, loadB]);
    expect(await cached(keyA)).toBe(true);
    expect(await cached(keyB)).toBe(false);
  });

  it("does not let an invalidated failure overwrite the cache either", async () => {
    const key = catalogKeys.columns("s-err");
    let reject: (error: Error) => void = () => {};
    const loading = load(key, () => new Promise<never>((_, no) => (reject = no)));
    invalidateCatalog("s-err");
    const fresh = await load(key, async () => ({ "public.t": ["id"] }));
    reject(new Error("timeout"));
    await expect(loading).rejects.toThrow("timeout");
    await expect(load(key, async () => ({}))).resolves.toEqual(fresh);
  });
});
