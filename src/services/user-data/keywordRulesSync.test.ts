// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import { applyUserDataBundle, buildUserDataBundle, mergeUserDataBundle } from "./registry";
import { filterIncoming, filterOutgoing, restoreLocal } from "./syncFilter";
import type { UserDataBundle } from "./formats";
import { useAppSettingsTimestampStore } from "@/stores/appSettingsTimestampStore";
import { useSyncPrefsStore } from "@/stores/syncPrefsStore";
import { useTerminalSettingsStore } from "@/stores/terminalSettingsStore";
import type { KeywordRule } from "@/utils/keywordMatcher";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@/services/sync", () => ({ scheduleSync: vi.fn() }));

const KEY = "appSettings.terminal.keywordRules";
const LATER = "2099-01-01T00:00:00.000Z";
const WORD: KeywordRule = { id: "word", color: "red", words: ["error"], enabled: true };
const REGEX: KeywordRule = { id: "regex", color: "cyan", words: ["\\S+@\\S+"], enabled: true, regex: true };
const LAST: KeywordRule = { id: "last", color: "green", words: ["ok"], enabled: true };

interface Wire {
  terminal: Record<string, KeywordRule[]>;
  clocks: Record<string, string>;
}

const rules = () => useTerminalSettingsStore.getState().keywordRules;
const setRules = (next: KeywordRule[]) => useTerminalSettingsStore.getState().setKeywordRules(next);
const upload = () => filterOutgoing(buildUserDataBundle());
const wire = (bundle: UserDataBundle) => bundle.sections.appSettings.data as Wire;

async function pull(remote: UserDataBundle) {
  const { merged, updatedKeys } = mergeUserDataBundle(upload(), filterIncoming(remote));
  await applyUserDataBundle(restoreLocal(merged), updatedKeys, { remote: true });
}

function resetDevice() {
  useTerminalSettingsStore.setState({ keywordRules: [WORD] });
  useAppSettingsTimestampStore.setState({ updatedAt: new Date(0).toISOString(), clocks: {} });
}

/** What a version without regex rules uploads: only the settings and rule fields it knows. */
function olderVersion(received: UserDataBundle, edit: (rules: KeywordRule[]) => KeywordRule[]): UserDataBundle {
  const known = wire(received).terminal.keywordRules.map(({ id, color, words, enabled }) => ({
    id, color, enabled, words: words.map((word) => word.toLowerCase()),
  }));
  return {
    ...received,
    sections: { appSettings: { updated_at: LATER, data: { terminal: { keywordRules: edit(known) }, clocks: { "terminal.keywordRules": LATER } } } },
  };
}

beforeEach(() => {
  useSyncPrefsStore.setState({ syncSettingDomains: {}, settingSyncOverrides: {} });
  resetDevice();
});

test("an older version neither sees regex rules nor takes them away", async () => {
  setRules([WORD, REGEX, LAST]);
  const older = olderVersion(upload(), (known) => {
    expect(known.map((rule) => rule.id)).toEqual(["word", "last"]);
    return known.map((rule) => (rule.id === "word" ? { ...rule, words: ["error", "oops"] } : rule));
  });
  await pull(older);
  expect(rules()).toEqual([{ ...WORD, words: ["error", "oops"] }, REGEX, LAST]);
});

test("a rule an older version still has as keywords stays the regex rule it became", async () => {
  setRules([WORD]);
  const before = upload();
  setRules([{ ...WORD, words: ["\\D+"], regex: true }]);
  await pull(olderVersion(before, (known) => known));
  expect(rules()).toEqual([{ ...WORD, words: ["\\D+"], regex: true }]);
});

test("another device on this version gets the regex rules, and their removal", async () => {
  setRules([WORD, REGEX]);
  const first = upload();
  resetDevice();
  await pull(first);
  expect(rules()).toEqual([WORD, REGEX]);

  const removed = structuredClone(first);
  wire(removed).terminal = { keywordRules: [WORD], keywordPatterns: [] };
  wire(removed).clocks = { "terminal.keywordRules": LATER, "terminal.keywordPatterns": LATER };
  await pull(removed);
  expect(rules()).toEqual([WORD]);
});

test("rules held back on this device keep their regex rules here and take none", async () => {
  setRules([WORD, REGEX]);
  const remote = upload();
  wire(remote).terminal.keywordPatterns = [{ ...REGEX, words: ["\\d+"] }];
  wire(remote).clocks = { "terminal.keywordRules": LATER, "terminal.keywordPatterns": LATER, "terminal.cursorStyle": LATER };
  useSyncPrefsStore.setState({ settingSyncOverrides: { [KEY]: false } });
  expect(JSON.stringify(wire(upload()).terminal)).not.toContain("keyword");
  await pull(remote);
  expect(rules()).toEqual([WORD, REGEX]);
});

test("malformed rules from a peer do no harm", async () => {
  const remote = upload();
  wire(remote).terminal = { keywordRules: "x", keywordPatterns: [null, 3, { ...REGEX, color: "pink" }, REGEX] } as unknown as Wire["terminal"];
  wire(remote).clocks = { "terminal.keywordRules": LATER, "terminal.keywordPatterns": LATER };
  await pull(remote);
  expect(rules()).toEqual([WORD, REGEX]);
});
