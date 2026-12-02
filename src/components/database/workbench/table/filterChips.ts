// Pure state helpers for the data view's filter bar: filter chips, AND/OR,
// raw WHERE text and sort keys. The DataView owns one FilterState and one
// SortKey[]; these functions return new values and never mutate.
import type {
  BrowseOptions,
  Cell,
  FilterCondition,
  FilterOperator,
  SortKey,
} from "@/lib/database/types";

export interface FilterState {
  filters: FilterCondition[];
  conjunction: "and" | "or";
  /** Raw SQL condition, combined with AND. Applied only when valid. */
  where: string;
}

export const EMPTY_FILTERS: FilterState = { filters: [], conjunction: "and", where: "" };

let idCounter = 0;
export function newFilterId(): string {
  idCounter += 1;
  return "f-" + Date.now().toString(36) + "-" + idCounter;
}

/** Number of value inputs an operator takes. */
export function operatorArity(op: FilterOperator): 0 | 1 | 2 {
  if (op === "is-null" || op === "is-not-null") return 0;
  return op === "between" ? 2 : 1;
}

/** Equality may compare against the empty string; every other operator needs text. */
export function isFilterComplete(filter: FilterCondition): boolean {
  const arity = operatorArity(filter.op);
  if (arity === 0) return true;
  if (arity === 2) return filter.value.trim() !== "" && (filter.value2 ?? "").trim() !== "";
  if (filter.op === "=" || filter.op === "!=") return true;
  return filter.value.trim() !== "";
}

/** Replaces the filter with the same id, or appends it. */
export function upsertFilter(state: FilterState, filter: FilterCondition): FilterState {
  const exists = state.filters.some((f) => f.id === filter.id);
  return {
    ...state,
    filters: exists
      ? state.filters.map((f) => (f.id === filter.id ? filter : f))
      : [...state.filters, filter],
  };
}

export function removeFilter(state: FilterState, id: string): FilterState {
  return { ...state, filters: state.filters.filter((f) => f.id !== id) };
}

export function toggleFilter(state: FilterState, id: string): FilterState {
  return {
    ...state,
    filters: state.filters.map((f) => (f.id === id ? { ...f, enabled: !f.enabled } : f)),
  };
}

export function setConjunction(state: FilterState, conjunction: "and" | "or"): FilterState {
  return { ...state, conjunction };
}

export function setWhere(state: FilterState, where: string): FilterState {
  return { ...state, where };
}

export function hasAnyFilter(state: FilterState): boolean {
  return state.filters.length > 0 || state.where.trim() !== "";
}

/** Filters that take part in the query: enabled and complete. */
export function effectiveFilters(state: FilterState): FilterCondition[] {
  return state.filters.filter((f) => f.enabled && isFilterComplete(f));
}

/** Text a grid cell turns into inside a filter value. */
export function cellToFilterText(value: Cell): string {
  if (value === null) return "";
  if (value instanceof Uint8Array)
    return Array.from(value, (b) => b.toString(16).padStart(2, "0")).join("");
  return String(value);
}

/** Filter chip for "filter by this value" and FK navigation. NULL maps to IS [NOT] NULL. */
export function filterForValue(column: number, value: Cell, op: FilterOperator): FilterCondition {
  const nullOp: FilterOperator | null =
    value === null ? (op === "!=" || op === "is-not-null" ? "is-not-null" : "is-null") : null;
  return {
    id: newFilterId(),
    column,
    op: nullOp ?? op,
    value: nullOp ? "" : cellToFilterText(value),
    enabled: true,
  };
}

/** Drops filters and sort keys that point past the table's columns (stale navigation input). */
export function sanitizeFilters(filters: readonly FilterCondition[], columnCount: number): FilterCondition[] {
  return filters.filter((f) => Number.isInteger(f.column) && f.column >= 0 && f.column < columnCount);
}

export function sanitizeSort(sort: readonly SortKey[], columnCount: number): SortKey[] {
  const seen = new Set<number>();
  return sort.filter((s) => {
    const ok = Number.isInteger(s.column) && s.column >= 0 && s.column < columnCount && !seen.has(s.column);
    seen.add(s.column);
    return ok;
  });
}

/**
 * Follows a structure change: filters and sort keys move with their column
 * (matched by name); those whose column is gone are dropped.
 */
export function remapColumns(
  state: FilterState,
  sort: readonly SortKey[],
  before: readonly string[],
  after: readonly string[],
): { state: FilterState; sort: SortKey[] } {
  const positions = new Map(after.map((name, i) => [name, i]));
  const target = (column: number) => {
    const name = before[column];
    return name === undefined ? undefined : positions.get(name);
  };
  return {
    state: {
      ...state,
      filters: state.filters.flatMap((f) => {
        const column = target(f.column);
        return column === undefined ? [] : [{ ...f, column }];
      }),
    },
    sort: sort.flatMap((s) => {
      const column = target(s.column);
      return column === undefined ? [] : [{ ...s, column }];
    }),
  };
}

/** Browse options for one page. `validWhere` is the raw WHERE only when it passed validation. */
export function browseOptions(
  state: FilterState,
  sort: SortKey[],
  validWhere: string | undefined,
  offset: number,
  limit: number,
): BrowseOptions {
  return {
    offset,
    limit,
    sort,
    filters: effectiveFilters(state),
    conjunction: state.conjunction,
    where: validWhere?.trim() ? validWhere.trim() : undefined,
  };
}

/** Stable identity of everything that changes the result rows (not the paging). */
export function queryKey(state: FilterState, sort: SortKey[], validWhere: string | undefined): string {
  const filters = effectiveFilters(state).map((f) => [f.column, f.op, f.value, f.value2 ?? ""]);
  return JSON.stringify([filters, state.conjunction, validWhere?.trim() ?? "", sort.map((s) => [s.column, s.descending])]);
}

// ---------------------------------------------------------------------------
// Sorting

/** Header-click semantics: asc → desc → none. `additive` keeps the other keys (shift-click). */
export function cycleSort(sort: readonly SortKey[], column: number, additive: boolean): SortKey[] {
  const current = sort.find((s) => s.column === column);
  const others = additive ? sort.filter((s) => s.column !== column) : [];
  if (!current) return [...others, { column, descending: false }];
  if (!current.descending) {
    const flipped = { column, descending: true };
    return additive ? sort.map((s) => (s.column === column ? flipped : s)) : [flipped];
  }
  return others;
}

export function flipSort(sort: readonly SortKey[], column: number): SortKey[] {
  return sort.map((s) => (s.column === column ? { ...s, descending: !s.descending } : s));
}

export function removeSort(sort: readonly SortKey[], column: number): SortKey[] {
  return sort.filter((s) => s.column !== column);
}
