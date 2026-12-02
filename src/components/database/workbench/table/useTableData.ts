// Loads table rows page by page (infinite scrolling) plus a lazy row count.
// The caller supplies the runner, so the hook stays free of session plumbing
// and can be tested with a fake. Stale responses (filters changed while a
// page was loading) are dropped by generation number.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { browseStatement, countStatement } from "@/lib/database/browse";
import type { TableInfo } from "@/lib/database/catalog";
import { MAX_ROWS_LIMIT, type ResultSet } from "@/lib/database/client";
import type { Cell, DatabaseEngine, SortKey, Statement } from "@/lib/database/types";
import { browseOptions, queryKey, type FilterState } from "./filterChips";

export const PAGE_SIZE = 200;
/** Infinite scrolling stops here; refine filters to see more. */
export const MAX_LOADED_ROWS = 50_000;
/** Above this estimate the exact COUNT(*) runs only on request. */
export const AUTO_COUNT_LIMIT = 1_000_000;

export type DataRequest = "page" | "count";
export type PageRunner = (kind: DataRequest, statement: Statement, maxRows: number) => Promise<ResultSet[]>;

export interface TableDataInput {
  engine: DatabaseEngine;
  table: TableInfo | null;
  filters: FilterState;
  sort: SortKey[];
  /** Raw WHERE that passed validation. */
  where: string | undefined;
  /** Statistics estimate of the unfiltered table. */
  estimate?: number;
  run: PageRunner;
}

export interface TableData {
  rows: Cell[][];
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  /** MAX_LOADED_ROWS reached while more rows exist. */
  capped: boolean;
  total: number | null;
  counting: boolean;
  countError: string | null;
  /** Count skipped because the table is huge; `count()` runs it. */
  countDeferred: boolean;
  /** Reloads the first page. `keepLoaded` re-reads as many rows as are loaded now (after saving edits). */
  reload: (options?: { keepLoaded?: boolean }) => void;
  loadMore: () => void;
  count: () => void;
}

interface State {
  rows: Cell[][];
  status: TableData["status"];
  error: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  total: number | null;
  counting: boolean;
  countError: string | null;
  countDeferred: boolean;
}

const INITIAL: State = {
  rows: [],
  status: "idle",
  error: null,
  hasMore: false,
  loadingMore: false,
  total: null,
  counting: false,
  countError: null,
  countDeferred: false,
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function countOf(sets: ResultSet[]): number {
  const value = sets[0]?.rows[0]?.[0];
  const n = typeof value === "bigint" ? Number(value) : Number(value ?? NaN);
  if (!Number.isFinite(n)) throw new Error("COUNT returned no number");
  return n;
}

export function useTableData(input: TableDataInput): TableData {
  const { engine, table, filters, sort, where } = input;
  const [state, setState] = useState<State>(INITIAL);
  const generation = useRef(0);
  const latest = useRef({ input, state });
  // Synced before the passive load effect below runs, so callbacks read this render's input.
  useLayoutEffect(() => {
    latest.current = { input, state };
  });
  // Column names, not just their count: a renamed column changes the SELECT list.
  const key = table
    ? JSON.stringify([table.schema, table.name, table.columns.map((c) => c.name), queryKey(filters, sort, where)])
    : null;

  const fetchPage = useCallback(
    async (offset: number, limit: number): Promise<{ rows: Cell[][]; hasMore: boolean }> => {
      const current = latest.current.input;
      if (!current.table) return { rows: [], hasMore: false };
      const options = browseOptions(current.filters, current.sort, current.where, offset, limit + 1);
      const sets = await current.run("page", browseStatement(current.engine, current.table, options), limit + 1);
      const rows = sets[0]?.rows ?? [];
      return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
    },
    [],
  );

  const runCount = useCallback(async (gen: number) => {
    const current = latest.current.input;
    if (!current.table) return;
    setState((s) => ({ ...s, counting: true, countError: null, countDeferred: false }));
    try {
      const statement = countStatement(current.engine, current.table, {
        filters: browseOptions(current.filters, current.sort, current.where, 0, 0).filters,
        conjunction: current.filters.conjunction,
        where: current.where?.trim() || undefined,
      });
      const total = countOf(await current.run("count", statement, 1));
      if (gen === generation.current) setState((s) => ({ ...s, total, counting: false }));
    } catch (error) {
      if (gen === generation.current) setState((s) => ({ ...s, counting: false, countError: message(error) }));
    }
  }, []);

  const load = useCallback(
    async (limit: number) => {
      generation.current += 1;
      const gen = generation.current;
      setState((s) => ({ ...s, status: "loading", error: null, loadingMore: false, counting: false, countError: null }));
      try {
        const page = await fetchPage(0, limit);
        if (gen !== generation.current) return;
        const complete = !page.hasMore;
        const est = latest.current.input.estimate;
        const deferred = !complete && est !== undefined && est > AUTO_COUNT_LIMIT;
        setState({
          ...INITIAL,
          rows: page.rows,
          status: "ready",
          hasMore: page.hasMore,
          total: complete ? page.rows.length : null,
          countDeferred: deferred,
        });
        if (!complete && !deferred) void runCount(gen);
      } catch (error) {
        if (gen === generation.current) setState((s) => ({ ...s, status: "error", error: message(error), hasMore: false }));
      }
    },
    [fetchPage, runCount],
  );

  useEffect(() => {
    if (key === null) {
      generation.current += 1;
      setState(INITIAL);
      return;
    }
    void load(PAGE_SIZE);
  }, [key, engine, load]);

  const loadMore = useCallback(() => {
    const { rows, hasMore, loadingMore, status } = latest.current.state;
    if (!hasMore || loadingMore || status !== "ready" || rows.length >= MAX_LOADED_ROWS) return;
    const gen = generation.current;
    setState((s) => ({ ...s, loadingMore: true }));
    fetchPage(rows.length, PAGE_SIZE).then(
      (page) => {
        if (gen !== generation.current) return;
        setState((s) => ({ ...s, rows: [...s.rows, ...page.rows], hasMore: page.hasMore, loadingMore: false }));
      },
      (error: unknown) => {
        if (gen !== generation.current) return;
        // Stop infinite scrolling so the grid does not re-issue a failing query; Retry reloads.
        setState((s) => ({ ...s, loadingMore: false, hasMore: false, error: message(error) }));
      },
    );
  }, [fetchPage]);

  const reload = useCallback(
    (options: { keepLoaded?: boolean } = {}) => {
      const loaded = latest.current.state.rows.length;
      const limit = options.keepLoaded ? Math.min(Math.max(loaded, PAGE_SIZE), MAX_ROWS_LIMIT - 1) : PAGE_SIZE;
      void load(limit);
    },
    [load],
  );

  const count = useCallback(() => void runCount(generation.current), [runCount]);

  return {
    ...state,
    capped: state.hasMore && state.rows.length >= MAX_LOADED_ROWS,
    reload,
    loadMore,
    count,
  };
}
