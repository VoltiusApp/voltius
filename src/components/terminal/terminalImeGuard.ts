import type { Terminal } from "@xterm/xterm";

/**
 * Guard against WebKitGTK / WKWebView delivering single-keystroke IME commits
 * (e.g. Fcitx5/IBus Chinese punctuation or dead-key accents) as an
 * `insertFromComposition` + `compositionend` without a preceding `compositionstart`.
 *
 * xterm.js keeps prior text in its hidden textarea and only updates
 * `_compositionPosition.start` on `compositionstart`, so an orphan `compositionend`
 * re-emits stale characters from the textarea (xtermjs/xterm.js#6325). Cancelling
 * `beforeinput` prevents the textarea from mutating, which also keeps xterm's
 * `keydown(229)` textarea-diff path quiet while we forward `event.data` once via
 * `terminal.input()`. Real compositions (`compositionstart` -> `compositionupdate`
 * -> `compositionend`) pass through untouched.
 *
 * Can be removed once xtermjs/xterm.js#6325 is fixed upstream.
 */
export function attachTerminalImeGuard(terminal: Terminal, container: HTMLElement): () => void {
  let composing = false;
  const isTerminalTextarea = (target: EventTarget | null) =>
    target !== null && target === terminal.textarea;

  const onCompositionStart = (e: Event) => {
    if (!isTerminalTextarea(e.target)) return;
    composing = true;
  };

  const onBeforeInput = (e: Event) => {
    if (!isTerminalTextarea(e.target)) return;
    const ev = e as InputEvent;
    if (ev.inputType !== "insertFromComposition" || composing || !ev.cancelable || !ev.data) return;
    ev.preventDefault();
    terminal.input(ev.data, true);
  };

  const onCompositionEnd = (e: Event) => {
    if (!isTerminalTextarea(e.target)) return;
    if (composing) {
      composing = false;
      return;
    }
    // Block an orphan compositionend before it reaches xterm's CompositionHelper.
    e.stopPropagation();
  };

  // Reset on focus rather than blur: WebKit dispatches blur before compositionend
  // when clicking away mid-composition, whereas no composition survives a refocus.
  const onFocus = (e: Event) => {
    if (!isTerminalTextarea(e.target)) return;
    composing = false;
  };

  const listeners: ReadonlyArray<readonly [string, EventListener]> = [
    ["compositionstart", onCompositionStart],
    ["beforeinput", onBeforeInput],
    ["compositionend", onCompositionEnd],
    ["focus", onFocus],
  ];

  for (const [type, handler] of listeners) {
    container.addEventListener(type, handler, true);
  }

  return () => {
    for (const [type, handler] of listeners) {
      container.removeEventListener(type, handler, true);
    }
  };
}
