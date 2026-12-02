import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { TableInfo } from "@/lib/database/catalog";
import type { ResultSet } from "@/lib/database/client";
import type { BrowseOptions, SortKey, Statement } from "@/lib/database/types";
import { EMPTY_FILTERS, upsertFilter, type FilterState } from "./filterChips";

vi.mock("@/lib/database/browse", () => ({
  browseStatement: (_engine: string, _table: unknown, options: BrowseOptions): Statement => ({
    sql: "page",
    parameters: [options.offset, options.limit, JSON.stringify(options.filters.map((f) => f.value))],
  }),
  countStatement: (): Statement => ({ sql: "count", parameters: [] }),
}));

import { AUTO_COUNT_LIMIT, PAGE_SIZE, useTableData, type PageRunner } from "./useTableData";

afterEach(cleanup);

const table: TableInfo = {
  schema: "public",
  name: "orders",
  columns: [{ name: "id", type: "integer", writable: true }],
  primaryKey: [0],
};

const set = (rows: unknown[][]): ResultSet[] => [{ columns: ["id"], rows: rows as ResultSet["rows"], affected: null, truncated: false }];

/** Fake table of `total` rows; pages honour offset/limit, COUNT returns the total. */
function fakeRunner(total: number) {
  return vi.fn<PageRunner>(async (kind, statement) => {
    if (kind === "count") return set([[BigInt(total)]]);
    const [offset, limit] = statement.parameters as [number, number];
    const end = Math.min(total, offset + limit);
    return set(Array.from({ length: Math.max(0, end - offset) }, (_, i) => [offset + i]));
  });
}

interface Props {
  filters: FilterState;
  sort: SortKey[];
  estimate: number | undefined;
  run: PageRunner;
}

function setup(run: PageRunner, estimate?: number) {
  return renderHook((props: Props) =>
    useTableData({ engine: "postgresql", table, where: undefined, ...props }),
    { initialProps: { filters: EMPTY_FILTERS, sort: [], estimate, run } },
  );
}

describe("useTableData", () => {
  test("loads the first page with one extra row to detect more pages, then counts", async () => {
    const run = fakeRunner(450);
    const { result } = setup(run);
    await waitFor(() => expect(result.current.total).toBe(450));
    expect(result.current.rows).toHaveLength(PAGE_SIZE);
    expect(result.current.hasMore).toBe(true);
    expect(run.mock.calls[0][0]).toBe("page");
    expect(run.mock.calls[0][1].parameters.slice(0, 2)).toEqual([0, PAGE_SIZE + 1]);
    expect(run.mock.calls[0][2]).toBe(PAGE_SIZE + 1);
    expect(run.mock.calls.filter((c) => c[0] === "count")).toHaveLength(1);
  });

  test("appends pages on loadMore until the end", async () => {
    const run = fakeRunner(450);
    const { result } = setup(run);
    await waitFor(() => expect(result.current.status).toBe("ready"));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.rows).toHaveLength(400));
    expect(result.current.rows[200]).toEqual([200]);
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.rows).toHaveLength(450));
    expect(result.current.hasMore).toBe(false);
    const pages = run.mock.calls.filter((c) => c[0] === "page").map((c) => c[1].parameters[0]);
    expect(pages).toEqual([0, 200, 400]);
  });

  test("a short first page is the exact total without a COUNT", async () => {
    const run = fakeRunner(12);
    const { result } = setup(run);
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.total).toBe(12);
    expect(run.mock.calls.some((c) => c[0] === "count")).toBe(false);
  });

  test("huge tables count only on request", async () => {
    const run = fakeRunner(5000);
    const { result } = setup(run, AUTO_COUNT_LIMIT + 1);
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.countDeferred).toBe(true);
    expect(result.current.total).toBeNull();
    act(() => result.current.count());
    await waitFor(() => expect(result.current.total).toBe(5000));
  });

  test("changing filters reloads from offset 0 and drops stale pages", async () => {
    let release: (value: ResultSet[]) => void = () => undefined;
    const run = vi.fn<PageRunner>(async (kind, statement) => {
      if (kind === "count") return set([[1n]]);
      const filters = JSON.parse(String(statement.parameters[2])) as string[];
      if (!filters.length) return new Promise<ResultSet[]>((resolve) => (release = resolve));
      return set([["filtered"]]);
    });
    const { result, rerender } = setup(run);
    const filtered = upsertFilter(EMPTY_FILTERS, { id: "a", column: 0, op: "=", value: "7", enabled: true });
    rerender({ filters: filtered, sort: [], estimate: undefined, run });
    await waitFor(() => expect(result.current.rows).toEqual([["filtered"]]));
    act(() => release(set([["stale"]])));
    await Promise.resolve();
    expect(result.current.rows).toEqual([["filtered"]]);
  });

  test("reload keeping loaded rows re-reads them in one request", async () => {
    const run = fakeRunner(1000);
    const { result } = setup(run);
    await waitFor(() => expect(result.current.status).toBe("ready"));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.rows).toHaveLength(400));
    run.mockClear();
    act(() => result.current.reload({ keepLoaded: true }));
    await waitFor(() => expect(run).toHaveBeenCalled());
    expect(run.mock.calls[0][1].parameters.slice(0, 2)).toEqual([0, 401]);
    await waitFor(() => expect(result.current.rows).toHaveLength(400));
  });

  test("errors are reported, not thrown", async () => {
    const run = vi.fn<PageRunner>(async () => {
      throw new Error("relation does not exist");
    });
    const { result } = setup(run);
    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.error).toBe("relation does not exist");
  });
});
