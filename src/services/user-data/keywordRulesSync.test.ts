// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import { applyUserDataBundle, buildUserDataBundle, mergeUserDataBundle } from "./registry";
import { filterIncoming, filterOutgoing, restoreLocal } from "./syncFilter";
import type { UserDataBundle } from "./formats";
import { useAppSettingsTimestampStore } from "@/stores/appSettingsTimestampStore";
import { useSyncPrefsStore } from "@/stores/syncPrefsStore";
import { useTerminalSettingsStore } from "@/stores/terminalSettingsStore";
import { toggleRegex, type KeywordRule } from "@/utils/keywordMatcher";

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

test("a device upgraded from a version without clocks per setting claims nothing about regex rules", async () => {
  const { migrate } = useAppSettingsTimestampStore.persist.getOptions();
  const { clocks } = (await migrate!({ updatedAt: LATER }, 0)) as { clocks: Record<string, string> };
  expect(clocks["terminal.keywordRules"]).toBe(LATER);
  expect(clocks["terminal.keywordPatterns"]).toBeUndefined();
});

test("an edit moves the clock of the kind of rule it changed", () => {
  const moved = () => Object.keys(useAppSettingsTimestampStore.getState().clocks);
  setRules([WORD, LAST]);
  expect(moved()).toEqual(["terminal.keywordRules"]);
  resetDevice();
  setRules([WORD, REGEX]);
  expect(moved()).toEqual(["terminal.keywordPatterns"]);
  resetDevice();
  setRules([toggleRegex(WORD)]);
  expect(moved()).toEqual(["terminal.keywordRules", "terminal.keywordPatterns"]);
});

test("keyword rules end up in the same order on every device", async () => {
  const first = toggleRegex(WORD);
  setRules([first, LAST]);
  const before = upload();
  resetDevice();
  await pull(before);
  expect(rules()).toEqual([first, LAST]);

  useTerminalSettingsStore.setState({ keywordRules: [LAST, first] });
  const after = structuredClone(before);
  wire(after).terminal = { keywordRules: [WORD, LAST], keywordPatterns: [] };
  wire(after).clocks = { "terminal.keywordRules": LATER, "terminal.keywordPatterns": LATER };
  await pull(after);
  expect(rules()).toEqual([WORD, LAST]);
});

test("rules added on an older version leave room for the regex rules, here and on a new device", async () => {
  const many = (kind: KeywordRule, n: number) => Array.from({ length: n }, (_, i) => ({ ...kind, id: `${kind.id}${i}` }));
  setRules([...many(WORD, 15), ...many(REGEX, 5)]);
  await pull(olderVersion(upload(), (known) => [...known, ...many(LAST, 5)]));
  const ids = rules().map((rule) => rule.id).sort();
  expect(ids).toHaveLength(25);
  const full = upload();
  resetDevice();
  await pull(full);
  expect(rules().map((rule) => rule.id).sort()).toEqual(ids);
});

test("patterns kept aside survive an edit of another rule on an older version", async () => {
  setRules([toggleRegex(REGEX), LAST]);
  await pull(olderVersion(upload(), (known) => known.map((rule) => (rule.id === "last" ? { ...rule, words: ["fine"] } : rule))));
  expect(rules()[1].words).toEqual(["fine"]);
  expect(toggleRegex(rules()[0])).toEqual(REGEX);
});
