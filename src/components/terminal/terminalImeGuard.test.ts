// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import { attachTerminalImeGuard } from "./terminalImeGuard";

function setup() {
  const container = document.createElement("div");
  const textarea = document.createElement("textarea");
  container.appendChild(textarea);
  const input = vi.fn();
  const terminal = { textarea, input } as unknown as Terminal;
  const dispose = attachTerminalImeGuard(terminal, container);
  return { container, textarea, input, dispose };
}

function beforeInput(
  data: string | null,
  { inputType = "insertFromComposition", cancelable = true } = {},
): InputEvent {
  return new InputEvent("beforeinput", { bubbles: true, cancelable, inputType, data });
}

function composition(type: "compositionstart" | "compositionupdate" | "compositionend", data = ""): CompositionEvent {
  return new CompositionEvent(type, { bubbles: true, cancelable: true, data });
}

function keydown229(): KeyboardEvent {
  const ev = new KeyboardEvent("keydown", { key: "Process", bubbles: true, cancelable: true });
  Object.defineProperty(ev, "keyCode", { value: 229 });
  return ev;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("attachTerminalImeGuard", () => {
  it("intercepts orphan insertFromComposition commits and forwards data once", () => {
    const { textarea, input, dispose } = setup();
    const ev1 = beforeInput("，");
    const ev2 = beforeInput("，");

    textarea.dispatchEvent(ev1);
    textarea.dispatchEvent(ev2);

    expect(ev1.defaultPrevented).toBe(true);
    expect(ev2.defaultPrevented).toBe(true);
    expect(input).toHaveBeenNthCalledWith(1, "，", true);
    expect(input).toHaveBeenNthCalledWith(2, "，", true);
    dispose();
  });

  it("leaves real compositions untouched and still guards a subsequent orphan punctuation commit", () => {
    const { textarea, input, dispose } = setup();
    const onTextareaEnd = vi.fn();
    textarea.addEventListener("compositionend", onTextareaEnd);

    // Normal composition: compositionstart -> beforeinput -> compositionend
    textarea.dispatchEvent(composition("compositionstart"));
    const inComp = beforeInput("你好");
    textarea.dispatchEvent(inComp);
    textarea.dispatchEvent(composition("compositionend", "你好"));

    expect(inComp.defaultPrevented).toBe(false);
    expect(input).not.toHaveBeenCalled();
    expect(onTextareaEnd).toHaveBeenCalledTimes(1);

    // Follow-up Chinese punctuation with no compositionstart (WebKitGTK + Fcitx5/IBus)
    const orphan = beforeInput("，");
    textarea.dispatchEvent(orphan);
    expect(orphan.defaultPrevented).toBe(true);
    expect(input).toHaveBeenCalledTimes(1);
    expect(input).toHaveBeenCalledWith("，", true);

    // Orphan compositionend must not reach xterm's listener on the textarea
    textarea.dispatchEvent(composition("compositionend", "，"));
    expect(onTextareaEnd).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("does not swallow a real compositionend dispatched after blur, and resets on focus", () => {
    const { textarea, input, dispose } = setup();
    const onTextareaEnd = vi.fn();
    textarea.addEventListener("compositionend", onTextareaEnd);

    // WebKit fires blur before compositionend when clicking away mid-composition.
    textarea.dispatchEvent(composition("compositionstart"));
    textarea.dispatchEvent(new FocusEvent("blur"));
    textarea.dispatchEvent(composition("compositionend", "你好"));
    expect(onTextareaEnd).toHaveBeenCalledTimes(1);

    // A refocus clears any stale composing flag so a later orphan commit is still guarded.
    textarea.dispatchEvent(composition("compositionstart"));
    textarea.dispatchEvent(new FocusEvent("focus"));
    const orphan = beforeInput("。");
    textarea.dispatchEvent(orphan);
    expect(orphan.defaultPrevented).toBe(true);
    expect(input).toHaveBeenCalledWith("。", true);
    dispose();
  });

  it("ignores non-cancelable, empty-data, non-composition, and foreign-element events", () => {
    const { container, textarea, input, dispose } = setup();
    const other = document.createElement("input");
    container.appendChild(other);

    const nonCancelable = beforeInput("，", { cancelable: false });
    const emptyData = beforeInput("");
    const nullData = beforeInput(null);
    const plain = beforeInput("a", { inputType: "insertText" });
    const fromOther = beforeInput("，");

    textarea.dispatchEvent(nonCancelable);
    textarea.dispatchEvent(emptyData);
    textarea.dispatchEvent(nullData);
    textarea.dispatchEvent(plain);
    other.dispatchEvent(fromOther);

    expect(nonCancelable.defaultPrevented).toBe(false);
    expect(emptyData.defaultPrevented).toBe(false);
    expect(nullData.defaultPrevented).toBe(false);
    expect(plain.defaultPrevented).toBe(false);
    expect(fromOther.defaultPrevented).toBe(false);
    expect(input).not.toHaveBeenCalled();
    dispose();
  });

  it("removes all listeners on dispose", () => {
    const { textarea, input, dispose } = setup();
    dispose();

    const orphan = beforeInput("，");
    textarea.dispatchEvent(orphan);

    expect(orphan.defaultPrevented).toBe(false);
    expect(input).not.toHaveBeenCalled();
  });

  it("prevents duplicate textarea re-emission and preserves blur-then-compositionend on a real xterm Terminal", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }));

    const container = document.createElement("div");
    document.body.appendChild(container);
    const term = new Terminal({ cols: 80, rows: 24 });
    term.open(container);
    const dispose = attachTerminalImeGuard(term, container);
    const sent: string[] = [];
    const dataSub = term.onData((data) => sent.push(data));

    try {
      const ta = term.textarea!;
      const compView = container.querySelector(".composition-view")!;

      // 1. Normal composition commits "你好" and leaves it in xterm's hidden textarea.
      ta.dispatchEvent(composition("compositionstart"));
      ta.value = "你好";
      ta.dispatchEvent(composition("compositionupdate", "你好"));
      vi.runAllTimers();
      ta.dispatchEvent(composition("compositionend", "你好"));
      vi.runAllTimers();
      expect(sent).toEqual(["你好"]);

      // 2. Orphan WebKitGTK commit for "，": keydown(229) + beforeinput(insertFromComposition).
      // Simulate the browser's default action when beforeinput is not cancelled so this
      // test proves preventDefault() is what keeps keydown(229)'s textarea diff empty.
      sent.length = 0;
      ta.dispatchEvent(keydown229());
      const orphan = beforeInput("，");
      ta.dispatchEvent(orphan);
      if (!orphan.defaultPrevented && orphan.data) ta.value += orphan.data;
      expect(orphan.defaultPrevented).toBe(true);
      // Even if a stray compositionend fires afterwards, it is blocked.
      ta.dispatchEvent(composition("compositionend", "，"));
      vi.runAllTimers();
      expect(sent).toEqual(["，"]);

      // 3. Clicking away mid-composition (compositionstart -> blur -> compositionend) still finalizes xterm.
      ta.dispatchEvent(composition("compositionstart"));
      expect(compView.classList.contains("active")).toBe(true);
      ta.dispatchEvent(new FocusEvent("blur"));
      ta.dispatchEvent(composition("compositionend", ""));
      vi.runAllTimers();
      expect(compView.classList.contains("active")).toBe(false);
    } finally {
      dataSub.dispose();
      dispose();
      term.dispose();
      container.remove();
    }
  });
});
