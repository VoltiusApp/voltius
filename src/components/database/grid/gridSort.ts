import type { SortKey } from "@/lib/database/types";

/**
 * Header-click sort cycle: ascending → descending → none. Without `additive`
 * the clicked column becomes the only key; with it (Shift-click) the column is
 * added to, cycled within or removed from a multi-column sort.
 */
export function nextSort(sort: readonly SortKey[], column: number, additive: boolean): SortKey[] {
  const existing = sort.find((key) => key.column === column);
  const cycled: SortKey | null = !existing
    ? { column, descending: false }
    : !existing.descending
      ? { column, descending: true }
      : null;
  if (!additive) return cycled ? [cycled] : [];
  if (!cycled) return sort.filter((key) => key.column !== column);
  return existing ? sort.map((key) => (key.column === column ? cycled : key)) : [...sort, cycled];
}

/** Sort direction and 1-based position of a column, or null when unsorted. */
export function sortOf(sort: readonly SortKey[] | undefined, column: number): { descending: boolean; position: number } | null {
  const index = sort?.findIndex((key) => key.column === column) ?? -1;
  return index < 0 || !sort ? null : { descending: sort[index].descending, position: index + 1 };
}
