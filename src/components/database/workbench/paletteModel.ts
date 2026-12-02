// Pure filtering and ranking for the workbench command palette.
import { normalizeForSearch } from "@/utils/search";

export type PaletteGroup = "tabs" | "recent" | "objects" | "saved" | "actions";

/** Display order of the result groups. */
export const PALETTE_GROUPS: readonly PaletteGroup[] = [
  "tabs",
  "recent",
  "objects",
  "saved",
  "actions",
];

export interface PaletteItem {
  id: string;
  group: PaletteGroup;
  label: string;
  /** Dim secondary text, e.g. "public · table". Also searched. */
  detail?: string;
  icon: string;
  keywords?: readonly string[];
  shortcut?: string;
  /** Already matched elsewhere (server-side catalog search): never filtered out. */
  prefiltered?: boolean;
  run: () => void;
}

const WORD_START = /[\s._\-/:]/;

function tokenScore(item: PaletteItem, token: string): number {
  const label = normalizeForSearch(item.label);
  if (label.startsWith(token)) return 4;
  const at = label.indexOf(token);
  if (at > 0 && WORD_START.test(label[at - 1])) return 3;
  if (at >= 0) return 2;
  if (item.detail && normalizeForSearch(item.detail).includes(token)) return 1.5;
  if (item.keywords?.some((k) => normalizeForSearch(k).includes(token))) return 1;
  return 0;
}

/** Relevance of `item` for `query`; 0 means no match. Every word of the query must match. */
export function paletteScore(item: PaletteItem, query: string): number {
  const tokens = normalizeForSearch(query).split(/\s+/).filter(Boolean);
  if (!tokens.length || item.prefiltered) return 1;
  let total = 0;
  for (const token of tokens) {
    const score = tokenScore(item, token);
    if (!score) return 0;
    total += score;
  }
  return total;
}

/**
 * Matching items grouped in PALETTE_GROUPS order, best match first inside a
 * group (stable for equal scores), at most `perGroup` per group.
 */
export function rankPalette(
  items: readonly PaletteItem[],
  query: string,
  perGroup = 50,
): PaletteItem[] {
  const scored = items
    .map((item, order) => ({ item, order, score: paletteScore(item, query) }))
    .filter((entry) => entry.score > 0);
  return PALETTE_GROUPS.flatMap((group) =>
    scored
      .filter((entry) => entry.item.group === group)
      .sort((a, b) => b.score - a.score || a.order - b.order)
      .slice(0, perGroup)
      .map((entry) => entry.item),
  );
}
