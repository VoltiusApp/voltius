import { describe, expect, test } from "vitest";
import {
  DEFAULT_EXTRA_KEYS, DRAWER_KEYS, EXTRA_KEYS, PALETTE, PALETTE_GROUPS, keyForGesture, keyGesture, modTapAction, MOD_DOUBLE_TAP_MS,
  resolveExtraKeys, sameExtraKeys, sanitizeExtraKeys, upgradeExtraKeys, upgradeStoredExtraKeys, type ExtraKeyEntry, type KeyId,
} from "./extraKeysCore";
import { keyToBytes, type SpecialKey } from "@/services/terminalKeyCore";

const byKey = (k: string) => EXTRA_KEYS.find((x) => x.key === k)!;

describe("swipe-up alternates", () => {
  test("follow the documented Termux-style mapping", () => {
    const map = Object.fromEntries(EXTRA_KEYS.map((k) => [k.key, k.alt]));
    expect(map).toEqual({
      Esc: "~", Tab: "ShiftTab", Up: "PgUp", Down: "PgDn", Left: "Home", Right: "End", Passwords: undefined, "/": "|",
    });
  });

  test("every key but the passwords button shows its alternate, and keys are unique", () => {
    for (const k of EXTRA_KEYS) expect(!!k.altLabel).toBe(k.key !== "Passwords");
    expect(new Set(EXTRA_KEYS.map((k) => k.key)).size).toBe(EXTRA_KEYS.length);
  });

  test("the alternates reach the PTY as the right bytes", () => {
    const m = { ctrl: false, alt: false, appCursor: false };
    expect(keyToBytes(keyForGesture(byKey("/"), "alt") as SpecialKey, m)).toBe("|");
    expect(keyToBytes(keyForGesture(byKey("Up"), "alt") as SpecialKey, m)).toBe("\x1b[5~");
    expect(keyToBytes(keyForGesture(byKey("Left"), "alt") as SpecialKey, m)).toBe("\x1b[H");
    expect(keyToBytes(keyForGesture(byKey("Tab"), "alt") as SpecialKey, m)).toBe("\x1b[Z");
    expect(keyToBytes("\\", { ...m, ctrl: true })).toBe("\x1c");
  });

  test("a tap sends the key, a sideways drag sends nothing", () => {
    expect(keyForGesture(byKey("/"), "tap")).toBe("/");
    expect(keyForGesture(byKey("/"), "none")).toBeNull();
    expect(keyForGesture({ key: "Esc" }, "alt")).toBe("Esc");
  });
});

describe("keyGesture", () => {
  test("small travel is a tap", () => {
    expect(keyGesture(0, 0)).toBe("tap");
    expect(keyGesture(6, -6)).toBe("tap");
  });
  test("a mostly-upward swipe is the alternate", () => {
    expect(keyGesture(0, -20)).toBe("alt");
    expect(keyGesture(12, -30)).toBe("alt");
  });
  test("a hold without travel is the alternate", () => {
    expect(keyGesture(0, 0, true)).toBe("alt");
    expect(keyGesture(6, -6, true)).toBe("alt");
    expect(keyGesture(0, -20, true)).toBe("alt");
  });
  test("a hold then sideways or down drag cancels", () => {
    expect(keyGesture(40, -5, true)).toBe("none");
    expect(keyGesture(0, 30, true)).toBe("none");
  });
  test("sideways (row scroll), down, diagonal-sideways or too short is nothing", () => {
    expect(keyGesture(40, -5)).toBe("none");
    expect(keyGesture(0, 30)).toBe("none");
    expect(keyGesture(30, -20)).toBe("none");
    expect(keyGesture(0, -12)).toBe("none");
  });
});

describe("modTapAction", () => {
  test("a quick second tap on an armed modifier locks it", () => {
    expect(modTapAction("armed", 1000, 1000 + MOD_DOUBLE_TAP_MS)).toBe("lock");
  });
  test("a slow second tap, a first tap, or a tap on a locked one is a plain tap", () => {
    expect(modTapAction("armed", 1000, 1000 + MOD_DOUBLE_TAP_MS + 1)).toBe("tap");
    expect(modTapAction("off", null, 5)).toBe("tap");
    expect(modTapAction("off", 1000, 1100)).toBe("tap");
    expect(modTapAction("locked", 1000, 1100)).toBe("tap");
  });
});

describe("drawer keys", () => {
  test("every key tab fills two rows with unique labels", () => {
    for (const [tab, keys] of Object.entries(DRAWER_KEYS)) {
      expect(keys).toHaveLength(tab === "system" ? 6 : 12);
      expect(new Set(keys.map((k) => k.label)).size).toBe(keys.length);
    }
  });

  test("every system key is a fixed remote-desktop combo with a caption", () => {
    for (const k of DRAWER_KEYS.system) expect(k).toMatchObject({ kind: "combo", caption: expect.any(String) });
  });

  test("Nav shows every swipe-up alternate of the row as a visible key", () => {
    const nav = new Set<KeyId>(DRAWER_KEYS.nav.flatMap((k) => (k.kind === "key" ? [k.key] : [])));
    for (const k of EXTRA_KEYS) if (k.alt) expect(nav.has(k.alt)).toBe(true);
  });

  test("readline chords send their control or meta bytes", () => {
    const bytes = Object.fromEntries(DRAWER_KEYS.edit.flatMap((k) => (k.kind === "chord" ? [[k.label, k.bytes]] : [])));
    expect(bytes).toMatchObject({ "^A": "\x01", "^W": "\x17", "^C": "\x03", "⌥B": "\x1bb", "⌥D": "\x1bd" });
  });
});

describe("the passwords key in rows from 0.99 and before", () => {
  const old: ExtraKeyEntry[] = [
    { key: "Esc", alt: "~" }, { key: "Tab", alt: "ShiftTab" }, { key: "-", alt: "|" }, { key: "/", alt: "\\" },
    { key: "Up", alt: "PgUp" }, { key: "Down", alt: "PgDn" }, { key: "Left", alt: "Home" }, { key: "Right", alt: "End" },
  ];
  const stripped = DEFAULT_EXTRA_KEYS.filter((e) => e.key !== "Passwords");
  const arranged: ExtraKeyEntry[] = [...old.slice(1), { key: "Esc" }];

  test("the untouched old row becomes the new one, an arranged row stays", () => {
    for (const upgrade of [upgradeExtraKeys, upgradeStoredExtraKeys]) {
      expect(upgrade(old)).toEqual(DEFAULT_EXTRA_KEYS);
      expect(upgrade(arranged)).toEqual(arranged);
    }
  });

  test("a row without the passwords key is completed only when an old version saved it", () => {
    expect(upgradeStoredExtraKeys(stripped)).toEqual(DEFAULT_EXTRA_KEYS);
    expect(upgradeExtraKeys(stripped)).toEqual(stripped);
  });
});

describe("palette and saved layout", () => {
  test("the default layout", () => {
    expect(resolveExtraKeys(DEFAULT_EXTRA_KEYS)).toEqual([
      { key: "Esc", label: "Esc", alt: "~", altLabel: "~" },
      { key: "Tab", label: "Tab", alt: "ShiftTab", altLabel: "⇧Tab" },
      { key: "Passwords", icon: "lucide:key-round" },
      { key: "/", label: "/", alt: "|", altLabel: "|" },
      { key: "Up", icon: "lucide:arrow-up", alt: "PgUp", altLabel: "PgUp" },
      { key: "Down", icon: "lucide:arrow-down", alt: "PgDn", altLabel: "PgDn" },
      { key: "Left", icon: "lucide:arrow-left", alt: "Home", altLabel: "Home" },
      { key: "Right", icon: "lucide:arrow-right", alt: "End", altLabel: "End" },
    ]);
    expect(EXTRA_KEYS).toEqual(resolveExtraKeys(DEFAULT_EXTRA_KEYS));
  });

  test("every palette entry is keyed by its own id and sits in a known group", () => {
    for (const [id, p] of Object.entries(PALETTE)) {
      expect(p.id).toBe(id);
      expect(PALETTE_GROUPS).toContain(p.group);
    }
    expect(PALETTE.Backspace).toMatchObject({ kind: "key", key: "Backspace", icon: "lucide:delete" });
    expect(PALETTE["^W"]).toMatchObject({ kind: "chord", bytes: "\x17", group: "chords" });
  });

  test("unknown keys are dropped and the rest kept", () => {
    expect(sanitizeExtraKeys([{ key: "Nope" }, { key: "Backspace", alt: "Delete" }])).toEqual([{ key: "Backspace", alt: "Delete" }]);
  });

  test("an empty, missing or unreadable layout falls back to a fresh default", () => {
    for (const v of [[], null, undefined, "x", [{ key: "Nope" }], [null]]) {
      const out = sanitizeExtraKeys(v);
      expect(out).toEqual(DEFAULT_EXTRA_KEYS);
      expect(out).not.toBe(DEFAULT_EXTRA_KEYS);
    }
  });

  test("self alternates, unknown alternates and repeated keys are cleaned", () => {
    expect(sanitizeExtraKeys([{ key: "Esc", alt: "Esc" }, { key: "Esc", alt: "~" }, { key: "Tab", alt: "Bogus" }]))
      .toEqual([{ key: "Esc" }, { key: "Tab" }]);
  });

  test("chords can be row keys and alternates", () => {
    expect(sanitizeExtraKeys([{ key: "^W", alt: "^U" }])).toEqual([{ key: "^W", alt: "^U" }]);
    expect(keyForGesture({ key: "^W", alt: "^U" }, "alt")).toBe("^U");
  });

  test("sameExtraKeys compares keys, order and alternates", () => {
    const a: { key: KeyId; alt?: KeyId }[] = [{ key: "Esc", alt: "~" }, { key: "Tab" }];
    expect(sameExtraKeys(a, [{ key: "Esc", alt: "~" }, { key: "Tab" }])).toBe(true);
    expect(sameExtraKeys(a, [{ key: "Tab" }, { key: "Esc", alt: "~" }])).toBe(false);
    expect(sameExtraKeys(a, [{ key: "Esc" }, { key: "Tab" }])).toBe(false);
    expect(sameExtraKeys(a, [{ key: "Esc", alt: "~" }])).toBe(false);
  });
});
