// Client-side sorting and filtering for the small result tables inside tools
// (processes, locks, grants, diff rows). Pure, so it is unit tested.

export interface SortState {
  key: string;
  descending: boolean;
}

export type SortValue = string | number | bigint | boolean | null | undefined;

function compareValues(a: SortValue, b: SortValue): number {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull || bNull) return aNull === bNull ? 0 : aNull ? 1 : -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "bigint" && typeof b === "bigint") return a < b ? -1 : a > b ? 1 : 0;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

/**
 * Stable sort by one column. NULLs always sort last, whatever the direction,
 * so the interesting rows stay on top.
 */
export function sortRows<T>(
  rows: readonly T[],
  sort: SortState | null,
  valueOf: (row: T, key: string) => SortValue,
): T[] {
  if (!sort) return [...rows];
  const indexed = rows.map((row, index) => ({ row, index, value: valueOf(row, sort.key) }));
  indexed.sort((a, b) => {
    const aNull = a.value === null || a.value === undefined;
    const bNull = b.value === null || b.value === undefined;
    if (aNull !== bNull) return aNull ? 1 : -1;
    const order = compareValues(a.value, b.value);
    return (sort.descending ? -order : order) || a.index - b.index;
  });
  return indexed.map((entry) => entry.row);
}

/** Header click cycle: ascending → descending → unsorted. */
export function nextSort(current: SortState | null, key: string): SortState | null {
  if (!current || current.key !== key) return { key, descending: false };
  if (!current.descending) return { key, descending: true };
  return null;
}

/**
 * Case-insensitive match of every whitespace-separated term against the
 * concatenated fields, so "postgres idle" finds idle postgres sessions.
 */
export function matchesFilter(fields: readonly (string | null | undefined)[], filter: string): boolean {
  const terms = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const haystack = fields.filter(Boolean).join("\u0000").toLowerCase();
  return terms.every((term) => haystack.includes(term));
}
