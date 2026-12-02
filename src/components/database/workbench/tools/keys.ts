// Keyboard shortcuts of the tool tabs. `mod` is the app's primary modifier
// (Cmd on macOS, Ctrl elsewhere), as in the rest of the workbench.
import { primaryModifierLabel, primaryOnly } from "@/utils/primaryModifier";

export interface KeySpec {
  key: string;
  mod?: boolean;
  shift?: boolean;
  alt?: boolean;
}

type KeyLike = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

export function matches(event: KeyLike, spec: KeySpec): boolean {
  if (event.key.toLowerCase() !== spec.key.toLowerCase()) return false;
  if (event.shiftKey !== !!spec.shift || event.altKey !== !!spec.alt) return false;
  // primaryOnly reads `code` only for Alt chords on macOS; tool shortcuts use none.
  return spec.mod ? primaryOnly({ ...event, code: "" }) : !event.ctrlKey && !event.metaKey;
}

/** Tooltip text of a modifier shortcut, e.g. "Ctrl+Shift+O" (Cmd on macOS). */
export function modKey(key: string, shift = false): string {
  return [primaryModifierLabel(key), ...(shift ? ["Shift"] : []), key.length === 1 ? key.toUpperCase() : key].join("+");
}

/** True while the user types into a text field, where plain keys must not trigger actions. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/**
 * Runs the first binding whose spec matches. Bindings with `plain` only fire
 * outside text fields. Returns true when a binding handled the event.
 */
export function handleKeys(
  event: KeyLike & { target: EventTarget | null; defaultPrevented: boolean; preventDefault: () => void },
  bindings: { spec: KeySpec; run: () => void; plain?: boolean; when?: boolean }[],
): boolean {
  // A nested widget (table, editor) already consumed the key.
  if (event.defaultPrevented) return false;
  for (const binding of bindings) {
    if (binding.when === false || !matches(event, binding.spec)) continue;
    if (binding.plain && isTyping(event.target)) continue;
    event.preventDefault();
    binding.run();
    return true;
  }
  return false;
}
