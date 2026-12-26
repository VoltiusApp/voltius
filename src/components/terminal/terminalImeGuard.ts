import type { Terminal } from "@xterm/xterm";

// WebKitGTK sends single-key IME commits as insertFromComposition + compositionend with no
// compositionstart; xterm would then re-send stale textarea text, so commit once ourselves.
export function attachTerminalImeGuard(terminal: Terminal, container: HTMLElement): () => void {
  let composing = false;
  const isTerminalTextarea = (target: EventTarget | null) => target === terminal.textarea;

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
