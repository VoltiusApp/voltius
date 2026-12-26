import { expect, test } from "vitest";
import { chordKey } from "./primaryModifier";
import { matchShortcut } from "@/stores/shortcutStore";

test("a_keydown_without_a_key_matches_no_shortcut", () => {
  const autofill = new Event("keydown") as KeyboardEvent;
  expect(chordKey(autofill)).toBe("");
  expect(matchShortcut("undo", autofill)).toBe(false);
});
