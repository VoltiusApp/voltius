// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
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

function beforeInput(data: string | null, inputType = "insertFromComposition"): InputEvent {
  return new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
}

function composition(type: "compositionstart" | "compositionend", data = ""): CompositionEvent {
  return new CompositionEvent(type, { bubbles: true, cancelable: true, data });
}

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

  it("resets composing state on blur so a later orphan commit is still guarded", () => {
    const { textarea, input, dispose } = setup();
    textarea.dispatchEvent(composition("compositionstart"));
    textarea.dispatchEvent(new FocusEvent("blur"));

    const orphan = beforeInput("。");
    textarea.dispatchEvent(orphan);

    expect(orphan.defaultPrevented).toBe(true);
    expect(input).toHaveBeenCalledWith("。", true);
    dispose();
  });

  it("ignores non-composition input types and events from other elements", () => {
    const { container, textarea, input, dispose } = setup();
    const other = document.createElement("input");
    container.appendChild(other);

    const plain = beforeInput("a", "insertText");
    textarea.dispatchEvent(plain);
    const fromOther = beforeInput("，");
    other.dispatchEvent(fromOther);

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
});
