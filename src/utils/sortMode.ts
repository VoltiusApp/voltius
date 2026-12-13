import { compareStrings } from "@/utils/localeFormat";
import { effectiveKey } from "@/utils/orderKeys";

export type SortMode = "name-asc" | "name-desc" | "newest" | "oldest" | "role-asc" | "custom";

interface Sortable {
  id: string;
  sort_key?: string;
  name?: string;
  created_at?: string;
}

const createdAt = (x: Sortable) => Date.parse(x.created_at ?? "") || 0;
const ownName = (x: Sortable) => x.name ?? "";

export function compareByMode<T extends Sortable>(a: T, b: T, mode: SortMode, nameOf: (x: T) => string = ownName): number {
  switch (mode) {
    case "name-asc":  return compareStrings(nameOf(a), nameOf(b));
    case "name-desc": return compareStrings(nameOf(b), nameOf(a));
    case "newest":    return createdAt(b) - createdAt(a);
    case "oldest":    return createdAt(a) - createdAt(b);
    case "custom": {
      const ka = effectiveKey(a), kb = effectiveKey(b);
      if (ka !== kb) return ka < kb ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    }
    default:          return 0;
  }
}

export function sortByMode<T extends Sortable>(items: readonly T[], mode: SortMode, nameOf?: (x: T) => string): T[] {
  return [...items].sort((a, b) => compareByMode(a, b, mode, nameOf));
}
