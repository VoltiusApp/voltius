import { runPatterns, type RunPatterns } from "@/services/patterns/patternRunner";
import type { KeywordMatch, KeywordPattern } from "@/utils/keywordMatcher";

const MAX_REMEMBERED_LINES = 1000;

export interface PatternScan {
  /** The line's pattern matches, or null while they are being looked up; `onResults` follows. */
  matches(text: string): KeywordMatch[] | null;
  dispose(): void;
}

export function createPatternScan(patterns: KeywordPattern[], onResults: () => void, run: RunPatterns = runPatterns): PatternScan {
  const sources = patterns.map((pattern) => pattern.source);
  const known = new Map<string, KeywordMatch[]>();
  const wanted = new Set<string>();
  let busy = false;
  let disposed = false;

  const look = async () => {
    const texts = [...wanted];
    const found = await run(sources, texts);
    busy = false;
    // Lines asked for meanwhile may have scrolled away: the repaint asks again for those on screen.
    wanted.clear();
    // Without an answer nothing is remembered, and the next paint asks again.
    if (disposed || !found) return;
    if (known.size + texts.length > MAX_REMEMBERED_LINES) known.clear();
    texts.forEach((text, t) =>
      known.set(text, patterns.flatMap(({ color }, p) => found[p][t].map(([start, end]) => ({ start, end, color })))));
    onResults();
  };

  return {
    matches(text) {
      const hit = known.get(text);
      if (hit) return hit;
      wanted.add(text);
      if (!busy) {
        busy = true;
        queueMicrotask(() => void look());
      }
      return null;
    },
    dispose() {
      disposed = true;
    },
  };
}
