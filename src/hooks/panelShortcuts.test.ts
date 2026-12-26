// @vitest-environment jsdom
import { describe, expect, test } from "vitest";
import { matchPanelShortcut } from "./panelShortcuts";

function key(k: string, mods: Partial<KeyboardEvent> = {}) {
  return new KeyboardEvent("keydown", { key: k, ctrlKey: true, shiftKey: true, ...mods });
}

describe("matchPanelShortcut", () => {
  test.each([
    ["h", "history"],
    ["s", "snippets"],
    ["t", "themes"],
    ["m", "notes"],
  ])("Ctrl+Shift+%s opens %s", (k, section) => {
    expect(matchPanelShortcut(key(k))).toBe(section);
  });

  test("returns null for unrelated chords", () => {
    expect(matchPanelShortcut(key("m", { shiftKey: false }))).toBeNull();
    expect(matchPanelShortcut(key("n"))).toBeNull();
    expect(matchPanelShortcut(key("q"))).toBeNull();
  });
});
