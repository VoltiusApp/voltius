import { useEffect, useState, type RefObject } from "react";
import type { DesktopSession } from "@/services/remoteDesktop";
import { takeLatchMods } from "@/stores/modifierLatchStore";
import { useVisualViewport } from "@/hooks/useVisualViewport";
import { NO_MODS, SOFT_KEYBOARD_SENTINEL, softKeyInputs, textDiff, type InputBatcher } from "./input";
import { listen } from "./useDesktopInput";

export function useSoftKeyboard(ref: RefObject<HTMLTextAreaElement | null>, batcher: InputBatcher, desk: DesktopSession) {
  const [focused, setFocused] = useState(false);
  const { keyboardVisible } = useVisualViewport();
  const open = focused && keyboardVisible;

  useEffect(() => {
    const field = ref.current;
    if (!field) return;
    let prev = SOFT_KEYBOARD_SENTINEL;
    const reset = () => {
      field.value = prev = SOFT_KEYBOARD_SENTINEL;
      field.setSelectionRange(prev.length, prev.length);
    };
    const sync = (composing: boolean) => {
      const diff = textDiff(prev, field.value);
      prev = field.value;
      if ((diff.erase || diff.text) && !desk.state.viewOnly) {
        batcher.push(...softKeyInputs(diff, diff.text ? takeLatchMods() : NO_MODS));
      }
      // A composing IME still owns the field's text; resetting it now would drop the word.
      if (!composing) reset();
    };
    reset();
    return listen(field, [
      ["input", ((e: InputEvent) => sync(e.isComposing)) as EventListener],
      ["compositionend", () => sync(false)],
      ["focus", () => { reset(); setFocused(true); }],
      ["blur", () => setFocused(false)],
    ]);
  }, [ref, batcher, desk]);

  const toggle = () => {
    const field = ref.current;
    if (!field) return;
    if (field.ownerDocument.activeElement === field) field.blur();
    // Android keeps the field focused when its keyboard is dismissed: refocus to bring it back.
    if (!open) field.focus({ preventScroll: true });
  };

  return { open, toggle };
}
