import type { TFunction } from "i18next";

export function findCounter(t: TFunction, { query, invalid, index, count }: { query: string; invalid: boolean; index: number; count: number }): string {
  if (!query) return "";
  if (invalid) return t("terminal.search.invalid");
  if (count === 0) return t("terminal.search.noResults");
  if (index < 0) return String(count);
  return t("terminal.search.resultCounter", { index: index + 1, count });
}
