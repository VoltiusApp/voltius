import { describe, expect, it, vi } from "vitest";
import type { DesktopInput } from "@/services/remoteDesktop";
import {
  CTRL_ALT_DEL, InputBatcher, KeyTracker, LockSync, NO_MODS, SUPER_TAP, WheelAccumulator, eventCode, rfbButtons, softKeyInputs,
  specialKeyInputs, textDiff, toRemotePoint, pointOnRemote, typedBySoftKeyboard,
} from "./input";

const key = (code: string, k: string, down: boolean): DesktopInput => ({ t: "key", code, key: k, down });

describe("rfbButtons", () => {
  it("swaps the DOM's right and middle bits into RFB order", () => {
    expect(rfbButtons(0)).toBe(0);
    expect(rfbButtons(1)).toBe(1);
    expect(rfbButtons(2)).toBe(4);
    expect(rfbButtons(4)).toBe(2);
    expect(rfbButtons(3)).toBe(5);
    expect(rfbButtons(7)).toBe(7);
  });

  it("drops the back and forward buttons", () => {
    expect(rfbButtons(8)).toBe(0);
    expect(rfbButtons(16 | 1)).toBe(1);
  });
});

describe("key chords", () => {
  it("presses Control, Alt, Delete and releases them in reverse", () => {
    expect(CTRL_ALT_DEL).toEqual([
      key("ControlLeft", "Control", true),
      key("AltLeft", "Alt", true),
      key("Delete", "Delete", true),
      key("Delete", "Delete", false),
      key("AltLeft", "Alt", false),
      key("ControlLeft", "Control", false),
    ]);
  });

  it("taps the Super key", () => {
    expect(SUPER_TAP).toEqual([key("MetaLeft", "Meta", true), key("MetaLeft", "Meta", false)]);
  });
});

describe("KeyTracker", () => {
  it("releases every held key once", () => {
    const keys = new KeyTracker();
    keys.down("ShiftLeft", "Shift");
    keys.down("KeyA", "A");
    keys.up("KeyA", "A");
    expect(keys.releaseAll()).toEqual([key("ShiftLeft", "Shift", false)]);
    expect(keys.releaseAll()).toEqual([]);
  });

  it("sends auto-repeat as more presses", () => {
    const keys = new KeyTracker();
    expect([...keys.down("KeyA", "a"), ...keys.down("KeyA", "a")]).toEqual([key("KeyA", "a", true), key("KeyA", "a", true)]);
    expect(keys.releaseAll()).toEqual([key("KeyA", "a", false)]);
  });

  it("releases keys pressed under Cmd when Cmd goes up, keeping other modifiers", () => {
    const keys = new KeyTracker();
    keys.down("ShiftLeft", "Shift");
    keys.down("MetaLeft", "Meta");
    keys.down("KeyC", "c");
    expect(keys.up("MetaLeft", "Meta")).toEqual([key("KeyC", "c", false), key("MetaLeft", "Meta", false)]);
    expect(keys.releaseAll()).toEqual([key("ShiftLeft", "Shift", false)]);
  });
});

describe("LockSync", () => {
  const event = (on: string[], code?: string) => ({ code, getModifierState: (k: string) => on.includes(k) });

  it("sends nothing before the view gains focus", () => {
    expect(new LockSync().take(event(["CapsLock"]))).toEqual([]);
  });

  it("sends the lock states once per focus, from the first event after it", () => {
    const locks = new LockSync();
    locks.arm();
    expect(locks.take(event(["CapsLock", "ScrollLock"], "KeyA"))).toEqual([{ t: "locks", caps: true, num: false, scroll: true }]);
    expect(locks.take(event(["NumLock"], "KeyB"))).toEqual([]);
    locks.arm();
    expect(locks.take(event(["NumLock"]))).toEqual([{ t: "locks", caps: false, num: true, scroll: false }]);
  });

  it("waits past a lock key's own event, which reports the state it is toggling to", () => {
    const locks = new LockSync();
    locks.arm();
    expect(locks.take(event(["CapsLock"], "CapsLock"))).toEqual([]);
    expect(locks.take(event([], "KeyA"))).toEqual([{ t: "locks", caps: false, num: false, scroll: false }]);
  });
});

describe("WheelAccumulator", () => {
  it("emits whole notches and carries the remainder", () => {
    const wheel = new WheelAccumulator();
    expect(wheel.add(0, 30)).toBeNull();
    expect(wheel.add(0, 30)).toEqual({ dx: 0, dy: 1 });
    expect(wheel.add(0, 100)).toEqual({ dx: 0, dy: 2 });
    expect(wheel.add(-120, 0)).toEqual({ dx: -2, dy: 0 });
  });

  it("scales line and page deltas", () => {
    expect(new WheelAccumulator().add(0, 3, 1)).toEqual({ dx: 0, dy: 2 });
    expect(new WheelAccumulator().add(0, -1, 2)).toEqual({ dx: 0, dy: -16 });
  });
});

describe("InputBatcher", () => {
  const setup = () => {
    const sent: DesktopInput[][] = [];
    const pending: (() => void)[] = [];
    const batcher = new InputBatcher((events) => sent.push(events), (flush) => pending.push(flush));
    return { sent, pending, batcher };
  };

  it("sends everything queued before the frame in one call", () => {
    const { sent, pending, batcher } = setup();
    batcher.push(key("KeyA", "a", true));
    batcher.push(key("KeyA", "a", false));
    expect(pending).toHaveLength(1);
    expect(sent).toEqual([]);
    pending[0]();
    expect(sent).toEqual([[key("KeyA", "a", true), key("KeyA", "a", false)]]);
  });

  it("keeps only the last of consecutive moves with the same buttons", () => {
    const { sent, pending, batcher } = setup();
    batcher.push({ t: "pointer", x: 1, y: 1, buttons: 0 });
    batcher.push({ t: "pointer", x: 2, y: 2, buttons: 0 });
    batcher.push({ t: "pointer", x: 3, y: 3, buttons: 0 });
    pending[0]();
    expect(sent).toEqual([[{ t: "pointer", x: 3, y: 3, buttons: 0 }]]);
  });

  it("keeps every button change and the moves around it", () => {
    const { sent, pending, batcher } = setup();
    batcher.push({ t: "pointer", x: 1, y: 1, buttons: 0 });
    batcher.push({ t: "pointer", x: 1, y: 1, buttons: 1 });
    batcher.push({ t: "pointer", x: 2, y: 2, buttons: 1 });
    batcher.push({ t: "pointer", x: 2, y: 2, buttons: 0 });
    pending[0]();
    expect(sent).toEqual([[
      { t: "pointer", x: 1, y: 1, buttons: 0 },
      { t: "pointer", x: 1, y: 1, buttons: 1 },
      { t: "pointer", x: 2, y: 2, buttons: 1 },
      { t: "pointer", x: 2, y: 2, buttons: 0 },
    ]]);
  });

  it("keeps where a press landed and merges only the moves after it", () => {
    const { sent, pending, batcher } = setup();
    batcher.push({ t: "pointer", x: 5, y: 5, buttons: 1 });
    batcher.push({ t: "pointer", x: 6, y: 6, buttons: 1 });
    batcher.push({ t: "pointer", x: 7, y: 7, buttons: 1 });
    pending[0]();
    batcher.push({ t: "pointer", x: 8, y: 8, buttons: 1 });
    batcher.push({ t: "pointer", x: 9, y: 9, buttons: 0 });
    batcher.push({ t: "pointer", x: 10, y: 10, buttons: 0 });
    pending[1]();
    expect(sent).toEqual([
      [{ t: "pointer", x: 5, y: 5, buttons: 1 }, { t: "pointer", x: 7, y: 7, buttons: 1 }],
      [{ t: "pointer", x: 8, y: 8, buttons: 1 }, { t: "pointer", x: 9, y: 9, buttons: 0 }, { t: "pointer", x: 10, y: 10, buttons: 0 }],
    ]);
  });

  it("does not merge moves across a key event", () => {
    const { sent, pending, batcher } = setup();
    batcher.push({ t: "pointer", x: 1, y: 1, buttons: 0 });
    batcher.push(key("KeyA", "a", true));
    batcher.push({ t: "pointer", x: 2, y: 2, buttons: 0 });
    pending[0]();
    expect(sent[0]).toHaveLength(3);
  });

  it("sums consecutive wheel notches", () => {
    const { sent, pending, batcher } = setup();
    batcher.push({ t: "wheel", dx: 0, dy: 1 }, { t: "wheel", dx: 1, dy: 2 });
    pending[0]();
    expect(sent).toEqual([[{ t: "wheel", dx: 1, dy: 3 }]]);
  });

  it("schedules again after a flush and never sends an empty batch", () => {
    const { sent, pending, batcher } = setup();
    batcher.push(key("KeyA", "a", true));
    pending[0]();
    batcher.flush();
    batcher.push(key("KeyA", "a", false));
    expect(pending).toHaveLength(2);
    pending[1]();
    expect(sent).toEqual([[key("KeyA", "a", true)], [key("KeyA", "a", false)]]);
  });

  it("flushes at once when asked, and the scheduled flush then has nothing to send", () => {
    const send = vi.fn();
    const pending: (() => void)[] = [];
    const batcher = new InputBatcher(send, (flush) => pending.push(flush));
    batcher.push(key("KeyA", "a", false));
    batcher.flush();
    pending[0]();
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("toRemotePoint", () => {
  it("maps through a letterboxed fit", () => {
    const box = { left: 10, top: 20, width: 400, height: 300 };
    expect(toRemotePoint(10, 20 + 50, box, 200, 100)).toEqual({ x: 0, y: 0 });
    expect(toRemotePoint(10 + 200, 20 + 50 + 100, box, 200, 100)).toEqual({ x: 100, y: 50 });
  });

  it("clamps points in the letterbox to the screen edge", () => {
    const box = { left: 0, top: 0, width: 400, height: 300 };
    expect(toRemotePoint(0, 0, box, 200, 100)).toEqual({ x: 0, y: 0 });
    expect(toRemotePoint(399, 299, box, 200, 100)).toEqual({ x: 199, y: 99 });
  });

  it("maps 1:1 when the box is the screen size", () => {
    expect(toRemotePoint(37, 12, { left: 0, top: 0, width: 800, height: 600 }, 800, 600)).toEqual({ x: 37, y: 12 });
  });

  it("returns the origin for an empty box or screen", () => {
    expect(toRemotePoint(5, 5, { left: 0, top: 0, width: 0, height: 0 }, 800, 600)).toEqual({ x: 0, y: 0 });
    expect(toRemotePoint(5, 5, { left: 0, top: 0, width: 100, height: 100 }, 0, 0)).toEqual({ x: 0, y: 0 });
  });
});

describe("pointOnRemote", () => {
  const box = { left: 10, top: 20, width: 400, height: 300 };

  it("maps points on the image like toRemotePoint", () => {
    expect(pointOnRemote(10 + 200, 20 + 50 + 100, box, 200, 100)).toEqual({ x: 100, y: 50 });
  });

  it("is null in the letterbox and outside the box", () => {
    expect(pointOnRemote(10 + 200, 20 + 10, box, 200, 100)).toBeNull();
    expect(pointOnRemote(500, 100, box, 200, 100)).toBeNull();
    expect(pointOnRemote(5, 5, { left: 0, top: 0, width: 0, height: 0 }, 800, 600)).toBeNull();
  });
});

const tap = (code: string, k: string) => [key(code, k, true), key(code, k, false)];

describe("specialKeyInputs", () => {
  it("maps row keys to KeyboardEvent codes", () => {
    expect(specialKeyInputs("Esc", NO_MODS)).toEqual(tap("Escape", "Escape"));
    expect(specialKeyInputs("Up", NO_MODS)).toEqual(tap("ArrowUp", "ArrowUp"));
    expect(specialKeyInputs("PgDn", NO_MODS)).toEqual(tap("PageDown", "PageDown"));
    expect(specialKeyInputs("F5", NO_MODS)).toEqual(tap("F5", "F5"));
    expect(specialKeyInputs("-", NO_MODS)).toEqual(tap("Minus", "-"));
    expect(specialKeyInputs("`", NO_MODS)).toEqual(tap("Backquote", "`"));
  });

  it("types shifted symbols with Shift held", () => {
    expect(specialKeyInputs("|", NO_MODS)).toEqual([
      key("ShiftLeft", "Shift", true), key("Backslash", "|", true), key("Backslash", "|", false), key("ShiftLeft", "Shift", false),
    ]);
    expect(specialKeyInputs("ShiftTab", NO_MODS)[1]).toEqual(key("Tab", "Tab", true));
  });

  it("wraps the key in the latched modifiers without doubling Shift", () => {
    expect(specialKeyInputs("Left", { ctrl: true, alt: false, shift: false })).toEqual([
      key("ControlLeft", "Control", true), key("ArrowLeft", "ArrowLeft", true),
      key("ArrowLeft", "ArrowLeft", false), key("ControlLeft", "Control", false),
    ]);
    expect(specialKeyInputs("ShiftTab", { ctrl: false, alt: false, shift: true })).toHaveLength(4);
  });
});

describe("textDiff", () => {
  it("erases what changed after the common prefix and types the rest", () => {
    expect(textDiff("  ", "  a")).toEqual({ erase: 0, text: "a" });
    expect(textDiff("  ", " ")).toEqual({ erase: 1, text: "" });
    expect(textDiff("  helo", "  hello ")).toEqual({ erase: 1, text: "lo " });
    expect(textDiff("  ab", "  ab")).toEqual({ erase: 0, text: "" });
  });

  it("counts characters, not UTF-16 units", () => {
    expect(textDiff("  😀", "  ")).toEqual({ erase: 1, text: "" });
  });
});

describe("softKeyInputs", () => {
  it("taps Backspace per erased character and types the rest by character", () => {
    expect(softKeyInputs({ erase: 2, text: "é" }, NO_MODS)).toEqual([
      ...tap("Backspace", "Backspace"), ...tap("Backspace", "Backspace"), ...tap("", "é"),
    ]);
  });

  it("sends a new line as Enter", () => {
    expect(softKeyInputs({ erase: 0, text: "\n" }, NO_MODS)).toEqual(tap("Enter", "Enter"));
  });

  it("puts a latched Ctrl on the first letter, by its physical code", () => {
    expect(softKeyInputs({ erase: 0, text: "cd" }, { ctrl: true, alt: false, shift: false })).toEqual([
      key("ControlLeft", "Control", true), key("KeyC", "c", true), key("KeyC", "c", false), key("ControlLeft", "Control", false),
      ...tap("", "d"),
    ]);
    expect(softKeyInputs({ erase: 0, text: "1" }, { ctrl: false, alt: true, shift: false })[1]).toEqual(key("Digit1", "1", true));
  });

  it("gives punctuation and space their physical code under a latch so shortcuts match", () => {
    const ctrl = { ctrl: true, alt: false, shift: false };
    expect(softKeyInputs({ erase: 0, text: "/" }, ctrl)[1]).toEqual(key("Slash", "/", true));
    expect(softKeyInputs({ erase: 0, text: " " }, ctrl)[1]).toEqual(key("Space", " ", true));
  });

  it("puts a latched Ctrl on the first Backspace only", () => {
    expect(softKeyInputs({ erase: 2, text: "" }, { ctrl: true, alt: false, shift: false })).toEqual([
      key("ControlLeft", "Control", true), ...tap("Backspace", "Backspace"), key("ControlLeft", "Control", false),
      ...tap("Backspace", "Backspace"),
    ]);
  });

  it("keeps a character whose upper case is two letters", () => {
    expect(softKeyInputs({ erase: 0, text: "ß" }, { ctrl: false, alt: false, shift: true })[1]).toEqual(key("", "ß", true));
  });
});

describe("soft keyboard key events", () => {
  const ev = (over: Partial<KeyboardEvent>) =>
    ({ key: "a", keyCode: 65, isComposing: false, ctrlKey: false, altKey: false, metaKey: false, ...over }) as KeyboardEvent;

  it("leaves IME and plain characters to the input event", () => {
    expect(typedBySoftKeyboard(ev({ key: "Unidentified", keyCode: 229 }))).toBe(true);
    expect(typedBySoftKeyboard(ev({ isComposing: true }))).toBe(true);
    expect(typedBySoftKeyboard(ev({}))).toBe(true);
  });

  it("takes named keys and shortcuts as key presses", () => {
    expect(typedBySoftKeyboard(ev({ key: "Enter", keyCode: 13 }))).toBe(false);
    expect(typedBySoftKeyboard(ev({ ctrlKey: true }))).toBe(false);
  });

  it("restores the code of a named key reported without one", () => {
    expect(eventCode("", "Enter")).toBe("Enter");
    expect(eventCode("", "a")).toBe("");
    expect(eventCode("KeyA", "a")).toBe("KeyA");
  });
});
