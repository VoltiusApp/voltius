import type { Terminal } from "@xterm/xterm";

/**
 * Guard against WebKitGTK / WKWebView delivering single-keystroke IME commits
 * (e.g. Fcitx5/IBus Chinese punctuation or dead-key accents) as an
 * `insertFromComposition` + `compositionend` without a preceding `compositionstart`.
 *
 * xterm.js keeps prior text in its hidden textarea and only updates
 * `_compositionPosition.start` on `compositionstart`, so an orphan `compositionend`
 * re-emits stale characters from the textarea (xtermjs/xterm.js#6325).
 *
 * Real compositions (`compositionstart` -> `compositionupdate` -> `compositionend`)
 * pass through untouched.
 */
export function attachTerminalImeGuard(terminal: Terminal, container: HTMLElement): () => void {
  let composing = false;
  const isTerminalTextarea = (target: EventTarget | null) =>
    target !== null && target === terminal.textarea;

  const onCompositionStart = (e: CompositionEvent) => {
    if (!isTerminalTextarea(e.target)) return;
    composing = true;
  };

  const onBeforeInput = (e: InputEvent) => {
    if (!isTerminalTextarea(e.target)) return;
    if (e.inputType !== "insertFromComposition" || composing) return;
    e.preventDefault();
    if (e.data) terminal.input(e.data, true);
  };

  const onCompositionEnd = (e: CompositionEvent) => {
    if (!isTerminalTextarea(e.target)) return;
    if (composing) {
      composing = false;
      return;
    }
    // Block an orphan compositionend before it reaches xterm's CompositionHelper.
    e.stopPropagation();
  };

  // Some IMEs drop compositionend when focus leaves mid-composition.
  const onBlur = (e: FocusEvent) => {
    if (!isTerminalTextarea(e.target)) return;
    composing = false;
  };

  container.addEventListener("compositionstart", onCompositionStart, true);
  container.addEventListener("beforeinput", onBeforeInput, true);
  container.addEventListener("compositionend", onCompositionEnd, true);
  container.addEventListener("blur", onBlur, true);

  return () => {
    container.removeEventListener("compositionstart", onCompositionStart, true);
    container.removeEventListener("beforeinput", onBeforeInput, true);
    container.removeEventListener("compositionend", onCompositionEnd, true);
    container.removeEventListener("blur", onBlur, true);
  };
}
