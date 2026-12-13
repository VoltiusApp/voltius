import type { SortMode } from "@/components/shared/ToolbarViewControls";
import { compareStrings } from "@/utils/localeFormat";

interface Sortable {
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
    default:          return 0;
  }
}

export function sortByMode<T extends Sortable>(items: readonly T[], mode: SortMode, nameOf?: (x: T) => string): T[] {
  return [...items].sort((a, b) => compareByMode(a, b, mode, nameOf));
}
