import { compilePattern } from "./keywordPatterns";

export const ANSI_SLOTS = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow",
  "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;
export type AnsiSlot = (typeof ANSI_SLOTS)[number];

export interface KeywordRule {
  id: string;
  color: AnsiSlot;
  words: string[];
  enabled: boolean;
  /** `words` are regular expressions. */
  regex?: boolean;
  /** With `regex` off: the patterns `words` was made from, for switching it on again. */
  patterns?: string[];
}

export interface KeywordMatch {
  start: number;
  end: number;
  color: AnsiSlot;
}

export interface KeywordPattern {
  source: string;
  color: AnsiSlot;
}

export type KeywordMatcher = (text: string) => KeywordMatch[];

export const MAX_KEYWORD_RULES = 20;
export const MAX_KEYWORD_WORDS = 50;
export const MAX_KEYWORD_LENGTH = 64;
export const MAX_PATTERN_LENGTH = 256;

export const DEFAULT_KEYWORD_RULES: KeywordRule[] = [
  {
    id: "error",
    color: "red",
    enabled: true,
    words: ["error", "errors", "failed", "failure", "fail", "fatal", "denied", "refused", "panic", "exception", "critical"],
  },
  { id: "warning", color: "yellow", enabled: true, words: ["warning", "warnings", "warn", "deprecated"] },
  { id: "success", color: "green", enabled: true, words: ["success", "successful", "succeeded", "ok", "done", "passed"] },
];

const sameWords = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((word, i) => word === b[i]);

export function sameKeywordRules(a: KeywordRule[], b: KeywordRule[]): boolean {
  return a.length === b.length && a.every((rule, i) => {
    const other = b[i];
    return rule.id === other.id && rule.color === other.color && rule.enabled === other.enabled && !!rule.regex === !!other.regex
      && sameWords(rule.words, other.words) && sameWords(rule.patterns, other.patterns);
  });
}

const normalizeKeyword = (word: string, regex: boolean) =>
  regex ? word.trim().slice(0, MAX_PATTERN_LENGTH) : word.trim().toLowerCase().slice(0, MAX_KEYWORD_LENGTH).trim();

function normalizeKeywords(words: unknown, regex: boolean): string[] {
  if (!Array.isArray(words)) return [];
  const clean = new Set<string>();
  for (const word of words) {
    if (typeof word !== "string") continue;
    const text = normalizeKeyword(word, regex);
    if (text) clean.add(text);
  }
  return [...clean].slice(0, MAX_KEYWORD_WORDS);
}

/** Keywords are stored short and in lower case, which would turn `\S` into `\s`: the rule keeps its patterns aside. */
export function toggleRegex({ patterns = [], ...rule }: KeywordRule): KeywordRule {
  const asKeyword = (pattern: string) => normalizeKeyword(pattern, false);
  if (rule.regex) {
    const changes = rule.words.some((pattern) => asKeyword(pattern) !== pattern);
    return { ...rule, regex: false, ...(changes && { patterns: rule.words }) };
  }
  const kept = patterns.filter((pattern) => rule.words.includes(asKeyword(pattern)));
  const added = rule.words.filter((word) => !patterns.some((pattern) => asKeyword(pattern) === word));
  return { ...rule, regex: true, words: [...kept, ...added] };
}

export function sanitizeKeywordRules(value: unknown): KeywordRule[] {
  if (!Array.isArray(value)) return DEFAULT_KEYWORD_RULES;
  const ids = new Set<string>();
  const rules: KeywordRule[] = [];
  // Per kind: an older version fills up its keyword rules without seeing the regex rules.
  const room = { keyword: MAX_KEYWORD_RULES, regex: MAX_KEYWORD_RULES };
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const { id, color, words, enabled, regex: rawRegex, patterns: rawPatterns } = raw as Record<string, unknown>;
    if (typeof id !== "string" || !id || id.length > MAX_KEYWORD_LENGTH || ids.has(id)) continue;
    if (!ANSI_SLOTS.includes(color as AnsiSlot)) continue;
    const regex = rawRegex === true;
    if (room[regex ? "regex" : "keyword"]-- <= 0) continue;
    const patterns = regex ? [] : normalizeKeywords(rawPatterns, true);
    ids.add(id);
    rules.push({
      id,
      color: color as AnsiSlot,
      words: normalizeKeywords(words, regex),
      enabled: enabled !== false,
      ...(regex && { regex }),
      ...(patterns.length > 0 && { patterns }),
    });
  }
  return rules;
}

/** A regex rule as it syncs: `at` is its place among all the rules. */
export type SyncedPatternRule = KeywordRule & { at?: number };

/** The rules as they sync: regex rules apart, because an older version would turn them into keywords. */
export function splitKeywordRules(rules: KeywordRule[]): { keywordRules: KeywordRule[]; keywordPatterns: SyncedPatternRule[] } {
  return {
    keywordRules: rules.filter((rule) => !rule.regex),
    keywordPatterns: rules.flatMap((rule, at) => (rule.regex ? [{ ...rule, at }] : [])),
  };
}

/** One list again from the two that sync. `current` has what an older version may have left out. */
export function joinKeywordRules(current: KeywordRule[], keywords: unknown, patterns: SyncedPatternRule[]): KeywordRule[] {
  const withPatterns = (rule: KeywordRule) => {
    const known = current.find(({ id }) => id === rule.id);
    const lost = !rule.regex && !rule.patterns && known?.patterns && sameWords(known.words, rule.words);
    return lost ? { ...rule, patterns: known.patterns } : rule;
  };
  const regexIds = new Set(patterns.map((rule) => rule?.id));
  const joined = (Array.isArray(keywords) ? sanitizeKeywordRules(keywords).map(withPatterns) : splitKeywordRules(current).keywordRules)
    .filter((rule) => !regexIds.has(rule.id));
  for (const rule of patterns) joined.splice(rule?.at ?? joined.length, 0, rule);
  return joined;
}

const WORD_CHAR = "[\\p{L}\\p{N}_]";
const UNSPACED = "\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}\\p{sc=Thai}";
const startsBounded = new RegExp(`^(?![${UNSPACED}])${WORD_CHAR}`, "u");
const endsBounded = new RegExp(`(?![${UNSPACED}])${WORD_CHAR}$`, "u");
const endsInWordChar = new RegExp(`${WORD_CHAR}$`, "u");

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function compileKeywordRules(rules: KeywordRule[]): KeywordMatcher | null {
  const colors = new Map<string, AnsiSlot>();
  for (const rule of rules) {
    if (!rule.enabled || rule.regex) continue;
    for (const word of rule.words) if (!colors.has(word)) colors.set(word, rule.color);
  }
  if (colors.size === 0) return null;

  const alternatives = [...colors.keys()]
    .sort((a, b) => b.length - a.length)
    .map((word) => escapeRegExp(word) + (endsBounded.test(word) ? `(?!${WORD_CHAR})` : ""));
  const pattern = new RegExp(alternatives.join("|"), "giu");

  return (text) => {
    const matches: KeywordMatch[] = [];
    pattern.lastIndex = 0;
    for (let found = pattern.exec(text); found; found = pattern.exec(text)) {
      const { index } = found;
      const color = colors.get(found[0].toLowerCase());
      const insideWord = startsBounded.test(found[0]) && endsInWordChar.test(text.slice(Math.max(0, index - 2), index));
      if (!color || insideWord) {
        // A /u regex steps back onto a lead surrogate, so advance by a whole code point.
        pattern.lastIndex = index + ((text.codePointAt(index) ?? 0) > 0xffff ? 2 : 1);
        continue;
      }
      matches.push({ start: index, end: index + found[0].length, color });
    }
    return matches;
  };
}

/** The patterns of the enabled regex rules. One listed twice has the colour of the first rule. */
export function enabledPatterns(rules: KeywordRule[]): KeywordPattern[] {
  const colors = new Map<string, AnsiSlot>();
  for (const rule of rules) {
    if (!rule.enabled || !rule.regex) continue;
    for (const source of rule.words) if (!colors.has(source) && compilePattern(source)) colors.set(source, rule.color);
  }
  return [...colors].map(([source, color]) => ({ source, color }));
}

/** `matches` plus what `patterns` add around them: every character keeps the colour it got first. */
export function fillGaps(matches: KeywordMatch[], patterns: KeywordMatch[]): KeywordMatch[] {
  const all = [...matches];
  const taken = new Set<number>();
  const take = ({ start, end }: KeywordMatch) => {
    for (let i = start; i < end; i++) taken.add(i);
  };
  matches.forEach(take);
  for (const pattern of patterns) {
    let start = pattern.start;
    for (let i = pattern.start; i <= pattern.end; i++) {
      if (i < pattern.end && !taken.has(i)) continue;
      if (i > start) all.push({ start, end: i, color: pattern.color });
      start = i + 1;
    }
    take(pattern);
  }
  return all;
}
