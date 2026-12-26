/** Pure model of the mobile extra-keys row and keys drawer (no DOM): the keys, their Termux-style swipe-up
 *  alternates, and the touch verdicts. Node-testable; MobileExtraKeysRow renders it. */
import { applyLatchToChar, type SpecialKey } from "@/services/terminalKeyCore";
import { ALT, CTRL, SECURE_ATTENTION, SHIFT, SUPER, namedKey, type KeyCombo } from "@/components/desktop/input";
import type { KeysDrawerTab } from "@/stores/uiStore";
import type { LatchValue } from "@/stores/modifierLatchCore";

export type ChordId = "^A" | "^E" | "⌥B" | "⌥F" | "^R" | "^L" | "^W" | "⌥D" | "^U" | "^K" | "^C" | "^D";
export type KeyId = SpecialKey | ChordId | "Passwords";

export interface ExtraKey {
  key: KeyId;
  label?: string;
  icon?: string;
  /** Sent by a hold or swipe up on the key, previewed in a bubble above it while armed. */
  alt?: KeyId;
  altLabel?: string;
}

export interface ExtraKeyEntry {
  key: KeyId;
  alt?: KeyId;
}

/**
 * The default row, left to right (symbols before the arrow cluster, like Termux). Alternates keep the rarer
 * keys one swipe away instead of pushing the row past the screen edge.
 */
export const DEFAULT_EXTRA_KEYS: readonly ExtraKeyEntry[] = [
  { key: "Esc", alt: "~" },
  { key: "Tab", alt: "ShiftTab" },
  { key: "Passwords" },
  { key: "/", alt: "|" },
  { key: "Up", alt: "PgUp" },
  { key: "Down", alt: "PgDn" },
  { key: "Left", alt: "Home" },
  { key: "Right", alt: "End" },
];

/** The default up to 0.99, which older devices still sync. */
const OLD_DEFAULT_EXTRA_KEYS: readonly ExtraKeyEntry[] = DEFAULT_EXTRA_KEYS.map((e) =>
  e.key === "Passwords" ? { key: "-", alt: "|" } : e.key === "/" ? { key: "/", alt: "\\" } : e);

/** A finger that moved less than this is a tap. */
export const KEY_TAP_SLOP_PX = 10;
/** How far up (and more up than sideways) a finger must travel to send the alternate. */
export const KEY_ALT_SWIPE_PX = 16;
/** Holding a key this long arms its alternate (sent on release) or locks Ctrl/Alt. */
export const KEY_HOLD_MS = 450;
/** Two taps on Ctrl/Alt within this window lock the modifier (Termux / Gboard shift). */
export const MOD_DOUBLE_TAP_MS = 300;

export type KeyGesture = "tap" | "alt" | "none";

/** What a touch on a key means, from its total travel (dy < 0 = up) and whether it was held
 *  past KEY_HOLD_MS. A sideways drag is the row scrolling, so it sends nothing. */
export function keyGesture(dx: number, dy: number, held = false): KeyGesture {
  if (Math.hypot(dx, dy) < KEY_TAP_SLOP_PX) return held ? "alt" : "tap";
  if (-dy > Math.abs(dx) && (held || -dy >= KEY_ALT_SWIPE_PX)) return "alt";
  return "none";
}

/** The key a gesture sends: the alternate for a swipe up (the key itself when it has none). */
export function keyForGesture(k: Pick<ExtraKey, "key" | "alt">, g: KeyGesture): KeyId | null {
  if (g === "tap") return k.key;
  if (g === "alt") return k.alt ?? k.key;
  return null;
}

/** Ctrl/Alt tap: a second tap soon after the one that armed it locks it instead of clearing it. */
export function modTapAction(value: LatchValue, lastTapAt: number | null, now: number): "tap" | "lock" {
  return value === "armed" && lastTapAt !== null && now - lastTapAt <= MOD_DOUBLE_TAP_MS ? "lock" : "tap";
}

/** A drawer key: a SpecialKey (takes the latched modifiers), a fixed readline chord, a fixed remote-desktop key combo
 *  or the button that opens the saved passwords. */
export type DrawerKey =
  | { kind: "key"; key: SpecialKey; label: string; icon?: string }
  | { kind: "chord"; label: string; caption: string; bytes: string }
  | { kind: "combo"; label: string; caption?: string; keys: KeyCombo }
  | { kind: "passwords"; label: string; icon: string };

const chord = (label: string, caption: string, ch: string, mod: "ctrl" | "alt"): DrawerKey => ({
  kind: "chord", label, caption, bytes: applyLatchToChar(ch, { ctrl: mod === "ctrl", alt: mod === "alt" }) ?? ch,
});
const key = (k: SpecialKey, label: string = k, icon?: string): DrawerKey => ({ kind: "key", key: k, label, icon });
const combo = (label: string, keys: KeyCombo, caption?: string): DrawerKey => ({ kind: "combo", label, caption, keys });

export const WIN_KEY = combo("Win", SUPER);

export type PaletteGroup = "keys" | "symbols" | "fn" | "chords";
export const PALETTE_GROUPS: readonly PaletteGroup[] = ["keys", "symbols", "fn", "chords"];
export type PaletteKey = Extract<DrawerKey, { kind: "key" | "chord" | "passwords" }> & { id: KeyId; group: PaletteGroup };

const CHORDS = [
  chord("^A", "lineStart", "a", "ctrl"), chord("^E", "lineEnd", "e", "ctrl"),
  chord("⌥B", "wordLeft", "b", "alt"), chord("⌥F", "wordRight", "f", "alt"),
  chord("^R", "search", "r", "ctrl"), chord("^L", "clear", "l", "ctrl"),
  chord("^W", "deleteWordLeft", "w", "ctrl"), chord("⌥D", "deleteWordRight", "d", "alt"),
  chord("^U", "deleteToStart", "u", "ctrl"), chord("^K", "deleteToEnd", "k", "ctrl"),
  chord("^C", "interrupt", "c", "ctrl"), chord("^D", "endInput", "d", "ctrl"),
] as const;

const FUNCTION_KEYS = (["F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12"] as const).map((f) => key(f));

const PALETTE_KEYS: Record<Exclude<PaletteGroup, "chords">, readonly DrawerKey[]> = {
  keys: [
    key("Esc"), key("Tab"), key("ShiftTab", "⇧Tab"), key("Enter", "Enter", "lucide:corner-down-left"),
    key("Backspace", "⌫", "lucide:delete"), key("Delete", "Del"), key("Insert", "Ins"),
    key("Up", "Up", "lucide:arrow-up"), key("Down", "Down", "lucide:arrow-down"),
    key("Left", "Left", "lucide:arrow-left"), key("Right", "Right", "lucide:arrow-right"),
    key("Home"), key("End"), key("PgUp"), key("PgDn"),
  ],
  symbols: [key("-"), key("/"), key("|"), key("~"), key("\\"), key("`")],
  fn: FUNCTION_KEYS,
};

export const PALETTE: Readonly<Record<KeyId, PaletteKey>> = Object.fromEntries([
  ...Object.entries(PALETTE_KEYS).flatMap(([group, keys]) =>
    keys.flatMap((k) => (k.kind === "key" ? [[k.key, { ...k, id: k.key, group }]] : []))),
  ...CHORDS.map((k) => [k.label, { ...k, id: k.label as ChordId, group: "chords" }]),
  ["Passwords", { kind: "passwords", label: "•••", icon: "lucide:key-round", id: "Passwords", group: "keys" }],
]) as Record<KeyId, PaletteKey>;

const isKeyId = (v: unknown): v is KeyId => typeof v === "string" && Object.prototype.hasOwnProperty.call(PALETTE, v);

export function sanitizeExtraKeys(v: unknown): ExtraKeyEntry[] {
  const seen = new Set<KeyId>();
  const out: ExtraKeyEntry[] = [];
  for (const raw of Array.isArray(v) ? v : []) {
    const k = (raw as Partial<ExtraKeyEntry> | null)?.key;
    if (!isKeyId(k) || seen.has(k)) continue;
    seen.add(k);
    const alt = (raw as Partial<ExtraKeyEntry>).alt;
    out.push(isKeyId(alt) && alt !== k ? { key: k, alt } : { key: k });
  }
  return out.length ? out : DEFAULT_EXTRA_KEYS.map((e) => ({ ...e }));
}

export const sameExtraKeys = (a: readonly ExtraKeyEntry[], b: readonly ExtraKeyEntry[]): boolean =>
  a.length === b.length && a.every((e, i) => e.key === b[i].key && e.alt === b[i].alt);

/** A row equal to the old default becomes the new one; anything else was arranged by hand. */
export const upgradeExtraKeys = (keys: ExtraKeyEntry[]): ExtraKeyEntry[] =>
  sameExtraKeys(keys, OLD_DEFAULT_EXTRA_KEYS) ? sanitizeExtraKeys(DEFAULT_EXTRA_KEYS) : keys;

/** A row saved up to 0.99: there, a new default synced from another device lost its unknown passwords key. */
export function upgradeStoredExtraKeys(keys: ExtraKeyEntry[]): ExtraKeyEntry[] {
  const stripped = DEFAULT_EXTRA_KEYS.filter((e) => e.key !== "Passwords");
  return upgradeExtraKeys(sameExtraKeys(keys, stripped) ? [...OLD_DEFAULT_EXTRA_KEYS] : keys);
}

/** What a key shows: its icon, else its label. */
export function keyFace(id: KeyId): Pick<ExtraKey, "label" | "icon"> {
  const p = PALETTE[id];
  return p.kind !== "chord" && p.icon ? { icon: p.icon } : { label: p.label };
}

export function resolveExtraKeys(entries: readonly ExtraKeyEntry[]): ExtraKey[] {
  return entries.map(({ key, alt }) => ({ key, ...keyFace(key), ...(alt && { alt, altLabel: PALETTE[alt].label }) }));
}

export const EXTRA_KEYS: readonly ExtraKey[] = resolveExtraKeys(DEFAULT_EXTRA_KEYS);

/** Two rows per tab. Nav surfaces the row's swipe-up alternates; Edit holds readline chords. */
export const DRAWER_KEYS: Record<Exclude<KeysDrawerTab, "panels">, readonly DrawerKey[]> = {
  nav: (["Home", "End", "PgUp", "PgDn", "Insert", "Delete", "ShiftTab", "Enter", "~", "|", "\\", "`"] as const).map((k) => PALETTE[k]),
  edit: CHORDS,
  fn: FUNCTION_KEYS,
  system: [
    combo("Win", SUPER, "startMenu"), combo("Ctrl+Alt+Del", SECURE_ATTENTION, "security"),
    combo("Ctrl+Shift+Esc", [CTRL, SHIFT, namedKey("Escape")], "taskManager"),
    combo("Alt+Tab", [ALT, namedKey("Tab")], "switchWindow"), combo("Alt+F4", [ALT, namedKey("F4")], "closeWindow"),
    combo("PrtSc", [namedKey("PrintScreen")], "screenshot"),
  ],
};

export const DRAWER_TABS: readonly KeysDrawerTab[] = ["nav", "edit", "fn", "panels"];

export const DESKTOP_DRAWER_TABS: readonly KeysDrawerTab[] = ["nav", "fn", "system"];

/** "/" is on every soft keyboard; dropping it leaves room for Shift and Win at 412 dp. Passwords go to terminals only. */
export const DESKTOP_EXTRA_KEYS: readonly ExtraKey[] = EXTRA_KEYS.filter((k) => k.key !== "Passwords" && k.key !== "/");
