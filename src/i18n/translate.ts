// Kept free of imports so tests that mock "@/i18n" still get these.

/** What a helper that only formats strings needs from `t`. Two signatures instead of one with
 *  optional options, because i18next's `t` is not assignable to that one (since i18next 27). */
export interface Translate {
  (key: string): string;
  (key: string, options: Record<string, unknown>): string;
}

/** `t(key, options)` for options that may be missing: i18next's `t` refuses `undefined` there. */
export function translateWith(t: Translate, key: string, options?: Record<string, unknown>): string {
  return options ? t(key, options) : t(key);
}

/**
 * Resolves a key whose `_one` form displays `{{name}}` while `_other` displays `{{count}}`.
 * Locales with only the CLDR `other` plural category (e.g. `zh`, `zh-TW`) never select `_one`
 * through `{ count: 1 }`, so a single item picks `${key}_one` directly.
 */
export function translateSingleOrCount(
  t: Translate,
  key: string,
  count: number,
  name: string | undefined,
): string {
  return count === 1
    ? t(`${key}_one`, { name })
    : t(key, { count, name });
}
