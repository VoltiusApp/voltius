import { afterEach, describe, expect, test } from "vitest";
import { TABLE_CHORDS, matches, subTabIndex } from "./tableKeys";
import { anyUnsaved, clearUnsaved, hasUnsavedChanges, setUnsaved, subscribeUnsaved } from "./unsavedRegistry";
import { suggestTypes } from "./designer/suggestTypes";

const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
  key: k,
  code: mods.code ?? "",
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("tableKeys", () => {
  test("plain, primary and alt chords match exactly", () => {
    expect(matches(key("F5"), TABLE_CHORDS.refresh)).toBe(true);
    expect(matches(key("F5", { ctrlKey: true }), TABLE_CHORDS.refresh)).toBe(false);
    expect(matches(key("s", { ctrlKey: true }), TABLE_CHORDS.apply)).toBe(true);
    expect(matches(key("S", { ctrlKey: true, shiftKey: true }), TABLE_CHORDS.apply)).toBe(false);
    expect(matches(key("F", { ctrlKey: true, shiftKey: true }), TABLE_CHORDS.addFilter)).toBe(true);
    expect(matches(key("Insert", { altKey: true }), TABLE_CHORDS.addColumn)).toBe(true);
  });

  test("Alt+digit selects a sub-tab", () => {
    expect(subTabIndex(key("2", { altKey: true, code: "Digit2" }))).toBe(1);
    expect(subTabIndex(key("2", { code: "Digit2" }))).toBeNull();
    expect(subTabIndex(key("2", { altKey: true, ctrlKey: true, code: "Digit2" }))).toBeNull();
  });
});

describe("unsavedRegistry", () => {
  afterEach(() => clearUnsaved("t1"));

  test("a tab stays unsaved while any source is", () => {
    const events: number[] = [];
    const off = subscribeUnsaved(() => events.push(1));
    setUnsaved("t1", true, "data");
    setUnsaved("t1", true, "design");
    setUnsaved("t1", false, "data");
    expect(hasUnsavedChanges("t1")).toBe(true);
    expect(anyUnsaved(["t0", "t1"])).toBe(true);
    setUnsaved("t1", false, "design");
    expect(hasUnsavedChanges("t1")).toBe(false);
    setUnsaved("t1", false, "design");
    off();
    expect(events).toHaveLength(4);
  });

  test("clearUnsaved forgets every source", () => {
    setUnsaved("t1", true, "data");
    setUnsaved("t1", true, "design");
    clearUnsaved("t1");
    expect(anyUnsaved(["t1"])).toBe(false);
  });
});

describe("suggestTypes", () => {
  const types = ["integer", "bigint", "varchar(255)", "text", "timestamp with time zone", "smallint"];
  test("prefix matches come before inner matches", () => {
    expect(suggestTypes(types, "int")).toEqual(["integer", "bigint", "smallint"]);
    expect(suggestTypes(types, "TIME")).toEqual(["timestamp with time zone"]);
  });
  test("empty input lists the engine's types in order", () => {
    expect(suggestTypes(types, " ")).toEqual(types);
  });
});
