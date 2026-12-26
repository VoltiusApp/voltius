import { create } from "zustand";
import { persist } from "zustand/middleware";
import { touchAppSetting, writeAndTouch, writeAndTouchUnlessLocked } from "./appSettingsTimestampStore";
import { clampScrollbackLines, DEFAULT_SCROLLBACK_LINES } from "./terminalSettingsUtils";
import { storeSetting } from "@/services/policy/effectiveCore";
import { DEFAULT_KEYWORD_RULES, sameKeywordRules, sanitizeKeywordRules, splitKeywordRules, type KeywordRule } from "@/utils/keywordMatcher";
import { DEFAULT_EXTRA_KEYS, sanitizeExtraKeys, upgradeStoredExtraKeys, type ExtraKeyEntry } from "@/components/mobile/extraKeysCore";

export const CURSOR_STYLES = ["bar", "block", "underline"] as const;
export type TerminalCursorStyle = (typeof CURSOR_STYLES)[number];
export const DEFAULT_CURSOR_STYLE: TerminalCursorStyle = "bar";

interface TerminalSettingsStore {
  preferredShell: string | null;
  scrollbackLines: number;
  cursorStyle: TerminalCursorStyle;
  keywordRules: KeywordRule[];
  extraKeys: ExtraKeyEntry[];
  setPreferredShell: (shell: string | null) => void;
  setScrollbackLines: (lines: number) => void;
  setCursorStyle: (style: TerminalCursorStyle) => void;
  setKeywordRules: (rules: KeywordRule[]) => void;
  setExtraKeys: (keys: ExtraKeyEntry[]) => void;
}

// Every setter reports its leaf; the settings registry decides whether it syncs.
const terminalKey = (key: keyof TerminalSettingsStore) => `appSettings.terminal.${key}`;
const unlessLocked = (key: keyof TerminalSettingsStore, write: () => void) => writeAndTouchUnlessLocked(terminalKey(key), write);

/** Where the two kinds of keyword rules sync, of those that differ. */
function changedRuleLeaves(before: KeywordRule[], after: KeywordRule[]): string[] {
  const [a, b] = [splitKeywordRules(before), splitKeywordRules(after)];
  return (["keywordRules", "keywordPatterns"] as const).filter((kind) => !sameKeywordRules(a[kind], b[kind])).map((kind) => `terminal.${kind}`);
}

const OLD_DEFAULT_SCROLLBACK_LINES = 50_000;

// v0: a saved 50,000 is indistinguishable from the old default, so it follows the new one.
export function migrateTerminalSettings(persisted: unknown, version: number): Partial<TerminalSettingsStore> {
  const state = { ...(persisted as Partial<TerminalSettingsStore>) };
  if (version < 1 && state.scrollbackLines === OLD_DEFAULT_SCROLLBACK_LINES) state.scrollbackLines = DEFAULT_SCROLLBACK_LINES;
  if (version < 2 && Array.isArray(state.extraKeys)) state.extraKeys = upgradeStoredExtraKeys(state.extraKeys);
  return state;
}

export const useTerminalSettingsStore = create<TerminalSettingsStore>()(
  persist(
    (set, get) => ({
      preferredShell: null,
      scrollbackLines: DEFAULT_SCROLLBACK_LINES,
      cursorStyle: DEFAULT_CURSOR_STYLE,
      keywordRules: DEFAULT_KEYWORD_RULES,
      extraKeys: sanitizeExtraKeys(DEFAULT_EXTRA_KEYS),
      setPreferredShell: (shell) => unlessLocked("preferredShell", () => set({ preferredShell: shell })),
      setScrollbackLines: (lines) => unlessLocked("scrollbackLines", () => set({ scrollbackLines: clampScrollbackLines(lines) })),
      setCursorStyle: (style) => unlessLocked("cursorStyle", () => set({ cursorStyle: style })),
      setKeywordRules: (rules) => {
        const before = get().keywordRules;
        const keywordRules = sanitizeKeywordRules(rules);
        set({ keywordRules });
        touchAppSetting(terminalKey("keywordRules"), changedRuleLeaves(before, keywordRules));
      },
      setExtraKeys: (keys) => writeAndTouch(terminalKey("extraKeys"), () => set({ extraKeys: sanitizeExtraKeys(keys) })),
    }),
    {
      name: "voltius-terminal-settings",
      version: 2,
      migrate: (persisted, version) => migrateTerminalSettings(persisted, version) as TerminalSettingsStore,
      merge: (persisted, current) => {
        const state = { ...current, ...(persisted as Partial<TerminalSettingsStore>) };
        state.scrollbackLines = clampScrollbackLines(state.scrollbackLines);
        if (!CURSOR_STYLES.includes(state.cursorStyle)) state.cursorStyle = DEFAULT_CURSOR_STYLE;
        state.keywordRules = sanitizeKeywordRules(state.keywordRules);
        state.extraKeys = sanitizeExtraKeys(state.extraKeys);
        return state;
      },
    },
  ),
);

export const cursorStyleSetting = storeSetting(useTerminalSettingsStore, "cursorStyle", terminalKey("cursorStyle"));
export const preferredShellSetting = storeSetting(useTerminalSettingsStore, "preferredShell", terminalKey("preferredShell"));
export const keywordRulesSetting = storeSetting(useTerminalSettingsStore, "keywordRules", terminalKey("keywordRules"));
export const extraKeysSetting = storeSetting(useTerminalSettingsStore, "extraKeys", terminalKey("extraKeys"));
