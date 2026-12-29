import { expect, test } from "vitest";
import { isHardwareKey, KEYBOARD_INSET_PX } from "./hardwareKeyboardCore";

test("a_letter_with_no_soft_keyboard_is_a_hardware_key", () => {
  expect(isHardwareKey("a", 0)).toBe(true);
  expect(isHardwareKey("Enter", 0)).toBe(true);
  expect(isHardwareKey("ArrowUp", 0)).toBe(true);
});

test("a_key_pressed_over_a_visible_soft_keyboard_is_not", () => {
  expect(isHardwareKey("a", KEYBOARD_INSET_PX)).toBe(false);
});

test("modifiers_prove_nothing", () => {
  for (const key of ["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "Unidentified"]) {
    expect(isHardwareKey(key, 0), key).toBe(false);
  }
});
