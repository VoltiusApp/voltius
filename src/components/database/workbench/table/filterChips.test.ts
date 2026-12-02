import { describe, expect, test } from "vitest";
import type { FilterCondition } from "@/lib/database/types";
import {
  EMPTY_FILTERS,
  browseOptions,
  cellToFilterText,
  cycleSort,
  effectiveFilters,
  filterForValue,
  flipSort,
  hasAnyFilter,
  isFilterComplete,
  operatorArity,
  queryKey,
  remapColumns,
  removeFilter,
  removeSort,
  sanitizeFilters,
  sanitizeSort,
  setConjunction,
  setWhere,
  toggleFilter,
  upsertFilter,
} from "./filterChips";

const chip = (patch: Partial<FilterCondition> = {}): FilterCondition => ({
  id: "a",
  column: 0,
  op: "=",
  value: "x",
  enabled: true,
  ...patch,
});

describe("filter state", () => {
  test("upsert appends new filters and replaces existing ones by id", () => {
    const one = upsertFilter(EMPTY_FILTERS, chip());
    const two = upsertFilter(one, chip({ id: "b", value: "y" }));
    const replaced = upsertFilter(two, chip({ value: "z" }));
    expect(two.filters.map((f) => f.id)).toEqual(["a", "b"]);
    expect(replaced.filters[0].value).toBe("z");
    expect(EMPTY_FILTERS.filters).toEqual([]);
  });

  test("remove, toggle, conjunction and where return new state", () => {
    const state = upsertFilter(EMPTY_FILTERS, chip());
    const toggled = toggleFilter(state, "a");
    expect(toggled.filters[0].enabled).toBe(false);
    expect(state.filters[0].enabled).toBe(true);
    expect(removeFilter(state, "a").filters).toEqual([]);
    expect(setConjunction(state, "or").conjunction).toBe("or");
    expect(hasAnyFilter(setWhere(EMPTY_FILTERS, " id > 1 "))).toBe(true);
    expect(hasAnyFilter(EMPTY_FILTERS)).toBe(false);
  });

  test("only enabled and complete filters take effect", () => {
    const state = {
      ...EMPTY_FILTERS,
      filters: [
        chip(),
        chip({ id: "b", enabled: false }),
        chip({ id: "c", op: "contains", value: " " }),
        chip({ id: "d", op: "between", value: "1", value2: "" }),
        chip({ id: "e", op: "is-null", value: "" }),
        chip({ id: "f", op: "=", value: "" }),
      ],
    };
    expect(effectiveFilters(state).map((f) => f.id)).toEqual(["a", "e", "f"]);
  });

  test("operator arity and completeness", () => {
    expect(operatorArity("is-not-null")).toBe(0);
    expect(operatorArity("between")).toBe(2);
    expect(operatorArity("in")).toBe(1);
    expect(isFilterComplete(chip({ op: "between", value: "1", value2: "5" }))).toBe(true);
    expect(isFilterComplete(chip({ op: "in", value: "" }))).toBe(false);
  });
});

describe("values from grid cells", () => {
  test("NULL becomes IS NULL / IS NOT NULL", () => {
    expect(filterForValue(2, null, "=")).toMatchObject({ column: 2, op: "is-null", value: "" });
    expect(filterForValue(2, null, "!=")).toMatchObject({ op: "is-not-null" });
  });

  test("other cells keep the operator and become text", () => {
    expect(filterForValue(1, 42n, ">")).toMatchObject({ column: 1, op: ">", value: "42", enabled: true });
    expect(cellToFilterText(new Uint8Array([1, 255]))).toBe("01ff");
    expect(cellToFilterText(true)).toBe("true");
  });

  test("each generated filter gets a unique id", () => {
    expect(filterForValue(0, 1, "=").id).not.toBe(filterForValue(0, 1, "=").id);
  });
});

describe("browse options", () => {
  test("builds paging options with trimmed raw WHERE", () => {
    const state = upsertFilter(setConjunction(EMPTY_FILTERS, "or"), chip());
    const options = browseOptions(state, [{ column: 1, descending: true }], "  id > 3 ", 200, 201);
    expect(options).toEqual({
      offset: 200,
      limit: 201,
      sort: [{ column: 1, descending: true }],
      filters: [chip()],
      conjunction: "or",
      where: "id > 3",
    });
    expect(browseOptions(EMPTY_FILTERS, [], "  ", 0, 10).where).toBeUndefined();
  });

  test("query key ignores disabled filters and ids but tracks sort and where", () => {
    const a = upsertFilter(EMPTY_FILTERS, chip());
    const b = upsertFilter(upsertFilter(EMPTY_FILTERS, chip({ id: "z" })), chip({ id: "off", enabled: false }));
    expect(queryKey(a, [], undefined)).toBe(queryKey(b, [], undefined));
    expect(queryKey(a, [{ column: 0, descending: false }], undefined)).not.toBe(queryKey(a, [], undefined));
    expect(queryKey(a, [], "x = 1")).not.toBe(queryKey(a, [], undefined));
  });

  test("remapColumns follows columns by name and drops removed ones", () => {
    const state = {
      ...EMPTY_FILTERS,
      filters: [chip({ id: "a", column: 0 }), chip({ id: "b", column: 2 })],
    };
    const result = remapColumns(
      state,
      [
        { column: 1, descending: true },
        { column: 2, descending: false },
      ],
      ["id", "status", "note"],
      ["note", "id"],
    );
    expect(result.state.filters.map((f) => [f.id, f.column])).toEqual([
      ["a", 1],
      ["b", 0],
    ]);
    expect(result.sort).toEqual([{ column: 0, descending: false }]);
  });

  test("sanitize drops out-of-range columns and duplicate sort keys", () => {
    expect(sanitizeFilters([chip({ column: 3 }), chip({ id: "b", column: 1 })], 2).map((f) => f.id)).toEqual(["b"]);
    expect(
      sanitizeSort(
        [
          { column: 0, descending: false },
          { column: 0, descending: true },
          { column: 9, descending: false },
        ],
        2,
      ),
    ).toEqual([{ column: 0, descending: false }]);
  });
});

describe("sorting", () => {
  test("cycles asc, desc, none for a single column", () => {
    const asc = cycleSort([], 1, false);
    const desc = cycleSort(asc, 1, false);
    expect(asc).toEqual([{ column: 1, descending: false }]);
    expect(desc).toEqual([{ column: 1, descending: true }]);
    expect(cycleSort(desc, 1, false)).toEqual([]);
  });

  test("plain click replaces other keys, additive keeps them in place", () => {
    const two = cycleSort(cycleSort([], 0, false), 2, true);
    expect(two).toEqual([
      { column: 0, descending: false },
      { column: 2, descending: false },
    ]);
    expect(cycleSort(two, 0, true)).toEqual([
      { column: 0, descending: true },
      { column: 2, descending: false },
    ]);
    expect(cycleSort(two, 1, false)).toEqual([{ column: 1, descending: false }]);
  });

  test("flip and remove", () => {
    const sort = [
      { column: 0, descending: false },
      { column: 2, descending: true },
    ];
    expect(flipSort(sort, 2)[1].descending).toBe(false);
    expect(removeSort(sort, 0)).toEqual([{ column: 2, descending: true }]);
  });
});
