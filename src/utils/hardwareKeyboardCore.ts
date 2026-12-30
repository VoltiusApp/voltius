/** Soft-keyboard inset (layout px) above which the iOS keyboard counts as up. */
export const KEYBOARD_INSET_PX = 80;

/** Keys that never prove a physical keyboard: modifiers (and events we cannot name). */
const MODIFIERS = new Set([
  "Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "FnLock", "Symbol", "Hyper", "Super", "OS", "Unidentified", "Process",
]);

/**
 * iPadOS reports no hardware-keyboard flag. A key press that no soft keyboard can
 * produce — anything but a modifier — while the soft keyboard is not up can only
 * come from a physical keyboard.
 */
export function isHardwareKey(key: string, keyboardInset: number): boolean {
  return keyboardInset < KEYBOARD_INSET_PX && !MODIFIERS.has(key);
}
