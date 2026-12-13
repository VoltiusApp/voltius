import { describe, expect, test } from "vitest";
import { derivedKey, effectiveKey, keyBetween, planReorder, type Orderable } from "@/utils/orderKeys";

const item = (id: string, day: number, sort_key?: string): Orderable => ({
  id,
  created_at: `2026-01-0${day}T00:00:00Z`,
  sort_key,
});

describe("keyBetween", () => {
  test("open ends produce usable keys", () => {
    expect(keyBetween(null, null).length).toBeGreaterThan(0);
    expect(keyBetween("a", null) > "a").toBe(true);
    expect(keyBetween(null, "1") < "1").toBe(true);
  });

  test("result is strictly between and never ends with the lowest digit", () => {
    for (const [a, b] of [["1", "2"], ["1", "1V"], ["1Z", "2"], ["0V", "0W"], ["abc", "abc1"], ["1", "10V"], [null, "0V"], ["1", "101"]]) {
      const k = keyBetween(a, b);
      expect((a === null || k > a) && k < b!).toBe(true);
      expect(k.endsWith("0")).toBe(false);
    }
  });

  test("throws when the bounds are not ascending", () => {
    expect(() => keyBetween("b", "a")).toThrow();
    expect(() => keyBetween("a", "a")).toThrow();
  });

  test("throws on bounds outside the alphabet or ending with the lowest digit", () => {
    expect(() => keyBetween("1", "10")).toThrow();
    expect(() => keyBetween("a", "a-")).toThrow();
  });

  test("throws on an empty bound instead of looping", () => {
    expect(() => keyBetween(null, "")).toThrow();
    expect(() => keyBetween("", null)).toThrow();
  });

  test("500 repeated inserts at the same spot stay bounded", () => {
    let k = "2";
    for (let i = 0; i < 500; i++) {
      const next = keyBetween("1", k);
      expect(next > "1" && next < k).toBe(true);
      expect(next.length).toBeLessThanOrEqual(256);
      k = next;
    }
  });

  test("500 appends stay bounded", () => {
    let k = "1";
    for (let i = 0; i < 500; i++) {
      const next = keyBetween(k, null);
      expect(next > k).toBe(true);
      expect(next.length).toBeLessThanOrEqual(256);
      k = next;
    }
  });
});

describe("derivedKey", () => {
  const t = "2026-01-01T00:00:00Z";

  test("orders by time then id", () => {
    expect(derivedKey("2026-01-01T00:00:00Z", "b") < derivedKey("2026-01-02T00:00:00Z", "a")).toBe(true);
    expect(derivedKey(t, "a") < derivedKey(t, "b")).toBe(true);
  });

  test("drops characters outside the alphabet", () => {
    expect(derivedKey(t, "a1b2-c3")).not.toContain("-");
  });

  test("missing or invalid dates sort first", () => {
    for (const d of [undefined, "garbage"]) {
      const k = derivedKey(d, "x");
      expect(k.startsWith("1")).toBe(true);
      expect(k < derivedKey(t, "a")).toBe(true);
    }
  });

  test("never ends with the lowest digit", () => {
    for (const k of [derivedKey(t, "a"), derivedKey(undefined, ""), derivedKey(t, "---")]) {
      expect(k.endsWith("0")).toBe(false);
    }
  });

  test("equivalent timestamp spellings agree", () => {
    expect(derivedKey("2026-01-01T00:00:00Z", "a")).toBe(derivedKey("2026-01-01T00:00:00.000+00:00", "a"));
  });
});

describe("effectiveKey", () => {
  test("a stored empty key falls back to the derived key", () => {
    const o = item("a", 1, "");
    expect(effectiveKey(o)).toBe(derivedKey(o.created_at, "a"));
  });
});

describe("planReorder", () => {
  const list = [item("A", 1), item("B", 2), item("C", 3), item("D", 4)];
  const key = (id: string) => effectiveKey(list.find((o) => o.id === id)!);

  test("moves one item before another", () => {
    const plan = planReorder(list, ["D"], "B", "before");
    expect(plan).toHaveLength(1);
    expect(plan[0].id).toBe("D");
    expect(plan[0].sort_key! > key("A") && plan[0].sort_key! < key("B")).toBe(true);
  });

  test("moves one item after the last", () => {
    const plan = planReorder(list, ["A"], "D", "after");
    expect(plan).toHaveLength(1);
    expect(plan[0].sort_key! > key("D")).toBe(true);
  });

  test("moves a selection in list order regardless of selection order", () => {
    const plan = planReorder(list, ["D", "B"], "A", "before");
    expect(plan.map((e) => e.id)).toEqual(["B", "D"]);
    expect(plan[0].sort_key! < plan[1].sort_key!).toBe(true);
    expect(plan[1].sort_key! < key("A")).toBe(true);
  });

  test("two devices moving different items into one gap get different keys", () => {
    const fromC = planReorder(list, ["C"], "B", "before")[0].sort_key!;
    const fromD = planReorder(list, ["D"], "B", "before")[0].sort_key!;
    expect(fromC).not.toBe(fromD);
    for (const k of [fromC, fromD]) expect(k > key("A") && k < key("B")).toBe(true);
  });

  test("returns nothing when the order would not change", () => {
    expect(planReorder(list, ["B"], "B", "before")).toEqual([]);
    expect(planReorder(list, ["B"], "A", "after")).toEqual([]);
    expect(planReorder(list, ["B", "C"], "B", "after")).toEqual([]);
  });

  test("returns nothing when the target is among the moving ids", () => {
    expect(planReorder(list, ["B", "C"], "C", "before")).toEqual([]);
  });

  test("finds a key between items sharing a created_at", () => {
    const same = Array.from({ length: 20 }, (_, i) => ({
      id: `id${String(i).padStart(2, "0")}`,
      created_at: "2026-01-01T00:00:00Z",
    }));
    const plan = planReorder(same, [same[19].id], same[1].id, "before");
    expect(plan).toHaveLength(1);
    expect(plan[0].sort_key! > effectiveKey(same[0])).toBe(true);
    expect(plan[0].sort_key! < effectiveKey(same[1])).toBe(true);
  });
});
