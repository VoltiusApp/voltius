import type { DesktopInput } from "@/services/remoteDesktop";
import type { SpecialKey } from "@/services/terminalKeyCore";

type KeyInput = Extract<DesktopInput, { t: "key" }>;
type LocksInput = Extract<DesktopInput, { t: "locks" }>;

export type KeyCombo = readonly (readonly [code: string, key: string])[];
interface Mods { ctrl: boolean; alt: boolean; shift: boolean }

export const NO_MODS: Mods = { ctrl: false, alt: false, shift: false };

const keyInput = (code: string, key: string, down: boolean): KeyInput => ({ t: "key", code, key, down });

/** DOM `buttons` (1 left, 2 right, 4 middle) to RFB (1 left, 2 middle, 4 right). */
export const rfbButtons = (dom: number): number => (dom & 1) | ((dom & 4) >> 1) | ((dom & 2) << 1);

export function keyChord(keys: KeyCombo): KeyInput[] {
  return [...keys.map(([code, key]) => keyInput(code, key, true)), ...[...keys].reverse().map(([code, key]) => keyInput(code, key, false))];
}

export const namedKey = (name: string) => [name, name] as const;
export const CTRL = ["ControlLeft", "Control"] as const;
export const ALT = ["AltLeft", "Alt"] as const;
export const SHIFT = ["ShiftLeft", "Shift"] as const;
export const SUPER: KeyCombo = [["MetaLeft", "Meta"]];
export const SECURE_ATTENTION: KeyCombo = [CTRL, ALT, namedKey("Delete")];

export const CTRL_ALT_DEL = keyChord(SECURE_ATTENTION);
export const SUPER_TAP = keyChord(SUPER);

const MOD_KEYS = [["ctrl", CTRL], ["alt", ALT], ["shift", SHIFT]] as const;

function withMods(combo: KeyCombo, mods: Mods): KeyCombo {
  const held = MOD_KEYS.filter(([mod, [code]]) => mods[mod] && !combo.some(([c]) => c === code)).map(([, k]) => k);
  return [...held, ...combo];
}

const SPECIAL_COMBOS: Partial<Record<SpecialKey, KeyCombo>> = {
  Esc: [namedKey("Escape")],
  ShiftTab: [SHIFT, namedKey("Tab")],
  Up: [namedKey("ArrowUp")],
  Down: [namedKey("ArrowDown")],
  Left: [namedKey("ArrowLeft")],
  Right: [namedKey("ArrowRight")],
  PgUp: [namedKey("PageUp")],
  PgDn: [namedKey("PageDown")],
  "-": [["Minus", "-"]],
  "/": [["Slash", "/"]],
  "\\": [["Backslash", "\\"]],
  "`": [["Backquote", "`"]],
  "|": [SHIFT, ["Backslash", "|"]],
  "~": [SHIFT, ["Backquote", "~"]],
};

export const specialKeyInputs = (key: SpecialKey, mods: Mods): KeyInput[] =>
  keyChord(withMods(SPECIAL_COMBOS[key] ?? [namedKey(key)], mods));

/** iOS soft keyboards report named keys without a code; RDP needs one to send a scancode. */
export const eventCode = (code: string, key: string): string => code || (key.length > 1 && key !== "Unidentified" ? key : "");

export function typedBySoftKeyboard(e: Pick<KeyboardEvent, "key" | "keyCode" | "isComposing" | "ctrlKey" | "altKey" | "metaKey">): boolean {
  if (e.isComposing || e.keyCode === 229 || e.key === "Unidentified" || e.key === "Process") return true;
  return [...e.key].length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey;
}

export const SOFT_KEYBOARD_SENTINEL = "  ";

interface TextDiff { erase: number; text: string }

export function textDiff(prev: string, next: string): TextDiff {
  const a = [...prev], b = [...next];
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return { erase: a.length - i, text: b.slice(i).join("") };
}

const PUNCTUATION_CODES: Record<string, string> = {
  " ": "Space", "-": "Minus", "=": "Equal", "[": "BracketLeft", "]": "BracketRight", "\\": "Backslash",
  ";": "Semicolon", "'": "Quote", "`": "Backquote", ",": "Comma", ".": "Period", "/": "Slash",
};

const hasMods = (mods: Mods) => mods.ctrl || mods.alt || mods.shift;

// RDP sends a code-less key as a Unicode event, which Windows never matches against shortcuts.
function physicalCode(ch: string): string {
  if (/^[a-z]$/i.test(ch)) return `Key${ch.toUpperCase()}`;
  if (/^[0-9]$/.test(ch)) return `Digit${ch}`;
  return PUNCTUATION_CODES[ch] ?? "";
}

function typedChar(ch: string, mods: Mods): KeyInput[] {
  if (ch === "\n") return specialKeyInputs("Enter", mods);
  if (!hasMods(mods)) return keyChord([["", ch]]);
  const upper = ch.toUpperCase();
  return keyChord(withMods([[physicalCode(ch), mods.shift && [...upper].length === 1 ? upper : ch]], mods));
}

export const latchedKey = (code: string, key: string, mods: Mods): KeyInput[] | null =>
  hasMods(mods) ? keyChord(withMods([[code, key]], mods)) : null;

/** Latched modifiers apply to the first key sent only, an erase or a character. */
export function softKeyInputs({ erase, text }: TextDiff, mods: Mods): KeyInput[] {
  const erases = Array.from({ length: erase }, (_, i) => specialKeyInputs("Backspace", i ? NO_MODS : mods));
  return [...erases.flat(), ...[...text].flatMap((ch, i) => typedChar(ch, erase || i ? NO_MODS : mods))];
}

const MODIFIER_CODES = new Set([
  "ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight",
]);

export class KeyTracker {
  private held = new Map<string, string>();

  down(code: string, key: string): KeyInput[] {
    this.held.set(code || key, key);
    return [keyInput(code, key, true)];
  }

  up(code: string, key: string): KeyInput[] {
    const out: KeyInput[] = [];
    // macOS sends no keyup for keys released while Cmd is held.
    if (code.startsWith("Meta")) {
      for (const [held, heldKey] of this.held) {
        if (MODIFIER_CODES.has(held)) continue;
        out.push(keyInput(held, heldKey, false));
        this.held.delete(held);
      }
    }
    this.held.delete(code || key);
    out.push(keyInput(code, key, false));
    return out;
  }

  releaseAll(): KeyInput[] {
    const out = [...this.held].map(([code, key]) => keyInput(code, key, false));
    this.held.clear();
    return out;
  }
}

const LOCK_CODES = new Set(["CapsLock", "NumLock", "ScrollLock"]);

export class LockSync {
  private armed = false;

  arm() {
    this.armed = true;
  }

  // A lock key's own event already reports the toggled state, which the key then toggles again remotely.
  take(e: Pick<MouseEvent, "getModifierState"> & { code?: string }): LocksInput[] {
    if (!this.armed || LOCK_CODES.has(e.code ?? "")) return [];
    this.armed = false;
    return [{ t: "locks", caps: e.getModifierState("CapsLock"), num: e.getModifierState("NumLock"), scroll: e.getModifierState("ScrollLock") }];
  }
}

const WHEEL_STEP_PX = 50;
const LINE_PX = 40;
const PAGE_PX = 800;

/** Positive `dy` scrolls down, as in the DOM. */
export class WheelAccumulator {
  private x = 0;
  private y = 0;

  add(dx: number, dy: number, deltaMode = 0): { dx: number; dy: number } | null {
    const scale = deltaMode === 1 ? LINE_PX : deltaMode === 2 ? PAGE_PX : 1;
    this.x += dx * scale;
    this.y += dy * scale;
    const nx = Math.trunc(this.x / WHEEL_STEP_PX);
    const ny = Math.trunc(this.y / WHEEL_STEP_PX);
    this.x -= nx * WHEEL_STEP_PX;
    this.y -= ny * WHEEL_STEP_PX;
    return nx || ny ? { dx: nx || 0, dy: ny || 0 } : null;
  }
}

export class InputBatcher {
  private queue: DesktopInput[] = [];
  private scheduled = false;
  private buttons = 0;
  private lastMove: DesktopInput | undefined;

  constructor(
    private readonly send: (events: DesktopInput[]) => void,
    private readonly schedule: (flush: () => void) => void,
  ) {}

  push(...events: DesktopInput[]) {
    for (const event of events) this.add(event);
    if (this.scheduled || !this.queue.length) return;
    this.scheduled = true;
    this.schedule(() => this.flush());
  }

  flush() {
    this.scheduled = false;
    if (!this.queue.length) return;
    const batch = this.queue;
    this.queue = [];
    this.send(batch);
  }

  private add(event: DesktopInput) {
    const last = this.queue.length - 1;
    const prev = this.queue[last];
    if (event.t === "pointer") {
      const move = event.buttons === this.buttons;
      this.buttons = event.buttons;
      if (move && prev !== undefined && prev === this.lastMove) this.queue[last] = event;
      else this.queue.push(event);
      this.lastMove = move ? event : undefined;
    } else if (prev?.t === "wheel" && event.t === "wheel") {
      this.queue[last] = { t: "wheel", dx: prev.dx + event.dx, dy: prev.dy + event.dy };
    } else {
      this.queue.push(event);
    }
  }
}

export interface Box { left: number; top: number; width: number; height: number }

export function fitted(box: Box, width: number, height: number) {
  const scale = Math.min(box.width / width, box.height / height);
  if (!(scale > 0) || !Number.isFinite(scale)) return null;
  return { scale, left: box.left + (box.width - width * scale) / 2, top: box.top + (box.height - height * scale) / 2 };
}

/** A client point to remote pixels, for a canvas drawn with `object-fit: contain` inside `box`. */
export function toRemotePoint(clientX: number, clientY: number, box: Box, width: number, height: number): { x: number; y: number } {
  const image = fitted(box, width, height);
  if (!image) return { x: 0, y: 0 };
  const { scale, left, top } = image;
  const clamp = (v: number, max: number) => Math.min(Math.max(Math.floor(v), 0), max - 1);
  return { x: clamp((clientX - left) / scale, width), y: clamp((clientY - top) / scale, height) };
}

/** Like `toRemotePoint`, but null for a point in the letterbox or outside the canvas. */
export function pointOnRemote(clientX: number, clientY: number, box: Box, width: number, height: number): { x: number; y: number } | null {
  const image = fitted(box, width, height);
  if (!image) return null;
  const inside = (v: number, from: number, size: number) => v >= from && v < from + size * image.scale;
  return inside(clientX, image.left, width) && inside(clientY, image.top, height) ? toRemotePoint(clientX, clientY, box, width, height) : null;
}
