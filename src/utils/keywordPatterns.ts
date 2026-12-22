/** Start and end of each match, in UTF-16 units. */
export type Range = [start: number, end: number];

/**
 * A user's regular expression, ignoring case like the keywords do. Unicode mode
 * refuses escapes other tools allow (`\-`, `\:`), so those compile without it,
 * unless `\p{…}` or `\u{…}` would then silently mean plain letters.
 */
export function compilePattern(source: string): RegExp | null {
  for (const flags of /\\(?:[pP]|u)\{/.test(source) ? ["giu"] : ["giu", "gi"]) {
    try {
      return new RegExp(source, flags);
    } catch {
      // Try the next mode.
    }
  }
  return null;
}

function rangesOf(pattern: RegExp, text: string): Range[] {
  const ranges: Range[] = [];
  for (const { index, 0: found } of text.matchAll(pattern)) {
    if (!found) continue;
    const last = ranges[ranges.length - 1];
    if (last?.[1] === index) last[1] = index + found.length;
    else ranges.push([index, index + found.length]);
  }
  return ranges;
}

/** Matches per pattern, then per text. Backtracking can take forever: only the pattern worker calls this. */
export function findRanges(sources: string[], texts: string[]): Range[][][] {
  return sources.map((source) => {
    const pattern = compilePattern(source);
    return texts.map((text) => (pattern ? rangesOf(pattern, text) : []));
  });
}
