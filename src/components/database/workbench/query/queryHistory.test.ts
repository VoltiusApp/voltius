import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  data: new Map<string, string>(),
  get: vi.fn(),
  set: vi.fn(),
}));
vi.mock("@/lib/database/client", () => ({
  storeGet: store.get,
  storeSet: store.set,
}));

import {
  HISTORY_LIMIT,
  MAX_STORED_CHARS,
  MAX_STORED_SQL,
  addHistory,
  parseHistory,
  searchHistory,
  serializeHistory,
  type HistoryEntry,
} from "./queryHistory";
import { createScopedList } from "./scopedList";

function entry(n: number, extra: Partial<HistoryEntry> = {}): HistoryEntry {
  return { id: "h" + n, sql: "SELECT " + n, at: n, database: "shop", elapsedMs: 3, rows: 1, ...extra };
}

beforeEach(() => {
  store.data.clear();
  store.get.mockReset();
  store.set.mockReset();
  store.get.mockImplementation(async (scope: string, kind: string) => store.data.get(scope + ":" + kind) ?? null);
  store.set.mockImplementation(async (scope: string, kind: string, value: string) => {
    store.data.set(scope + ":" + kind, value);
  });
});

describe("addHistory", () => {
  it("puts new entries first and trims to the limit", () => {
    const list = Array.from({ length: HISTORY_LIMIT }, (_, i) => entry(HISTORY_LIMIT - i));
    const next = addHistory(list, [entry(1000), entry(1001)]);
    expect(next).toHaveLength(HISTORY_LIMIT);
    expect(next[0].id).toBe("h1001");
    expect(next[1].id).toBe("h1000");
    expect(next[next.length - 1].id).toBe("h3");
    expect(list).toHaveLength(HISTORY_LIMIT);
  });

  it("replaces an immediate repeat instead of stacking it", () => {
    const next = addHistory([entry(1)], [entry(2, { sql: "SELECT 1" })]);
    expect(next.map((e) => e.id)).toEqual(["h2"]);
  });
});

describe("serialization", () => {
  it("round-trips and drops malformed entries", () => {
    const json = serializeHistory([entry(1, { error: "boom" }), entry(2)]);
    expect(parseHistory(json)).toEqual([entry(1, { error: "boom", profileId: undefined }), entry(2, { profileId: undefined, error: undefined })]);
    expect(parseHistory(JSON.stringify([{ id: 1 }, entry(3)]))).toHaveLength(1);
    expect(parseHistory(null)).toEqual([]);
  });

  it("rejects corrupt data so it is not overwritten", () => {
    expect(() => parseHistory("{broken")).toThrow();
    expect(() => parseHistory("{}")).toThrow();
  });

  it("keeps oversized statements out of the stored value and fits the store limit", () => {
    const huge = entry(1, { sql: "x".repeat(MAX_STORED_SQL + 1) });
    expect(parseHistory(serializeHistory([huge, entry(2)])).map((e) => e.id)).toEqual(["h2"]);
    const big = Array.from({ length: HISTORY_LIMIT }, (_, i) => entry(i, { sql: "y".repeat(5000) + i }));
    const json = serializeHistory(big);
    expect(json.length).toBeLessThanOrEqual(MAX_STORED_CHARS);
    expect(parseHistory(json)[0].id).toBe("h0");
  });
});

describe("searchHistory", () => {
  it("matches statement, database and error text", () => {
    const list = [entry(1, { sql: "SELECT * FROM orders" }), entry(2, { database: "analytics" }), entry(3, { error: "deadlock" })];
    expect(searchHistory(list, "ORDERS").map((e) => e.id)).toEqual(["h1"]);
    expect(searchHistory(list, "analytics").map((e) => e.id)).toEqual(["h2"]);
    expect(searchHistory(list, "dead").map((e) => e.id)).toEqual(["h3"]);
    expect(searchHistory(list, " ")).toHaveLength(3);
  });
});

describe("scoped list storage", () => {
  const codec = { parse: parseHistory, serialize: serializeHistory };

  it("persists per vault scope", async () => {
    const list = createScopedList("history", codec);
    await list.update("vault-a", (items) => addHistory(items, [entry(1)]));
    expect(store.set).toHaveBeenCalledWith("vault-a", "history", expect.any(String));
    const reloaded = createScopedList("history", codec);
    expect((await reloaded.load("vault-a")).map((e) => e.id)).toEqual(["h1"]);
    expect(await reloaded.load("vault-b")).toEqual([]);
  });

  it("keeps unsaved connections in memory only", async () => {
    const list = createScopedList("history", codec);
    await list.update(null, (items) => addHistory(items, [entry(1)]));
    expect(list.read(null).items).toHaveLength(1);
    expect(store.get).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
  });

  it("refuses to overwrite corrupt stored data", async () => {
    store.data.set("vault-a:history", "{broken");
    const list = createScopedList("history", codec);
    await expect(list.update("vault-a", () => [entry(1)])).rejects.toThrow();
    expect(list.read("vault-a").status).toBe("error");
    expect(store.set).not.toHaveBeenCalled();
  });
});
