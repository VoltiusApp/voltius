import "@/test/macUserAgent";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { getTerminalSearchController, useTerminal } from "@/hooks/useTerminal";
import { FakeSearchAddon, FakeTerminal, lastKeyHandler, resetFakeXterm } from "@/hooks/__fixtures__/fakeXterm";
import { useUIStore } from "@/stores/uiStore";
import { useShortcutStore } from "@/stores/shortcutStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useLayoutStore } from "@/stores/layoutStore";
import { useTerminalWindows } from "@/stores/terminalWindowStore";

// vi.mock is hoisted above every top-level binding, so each factory has to
// import the fixture itself rather than share a helper.
vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("@/hooks/__fixtures__/fakeXterm")).FakeTerminal }));
vi.mock("@xterm/addon-fit", async () => ({ FitAddon: (await import("@/hooks/__fixtures__/fakeXterm")).FakeFitAddon }));
vi.mock("@xterm/addon-webgl", async () => ({ WebglAddon: (await import("@/hooks/__fixtures__/fakeXterm")).FakeWebglAddon }));
vi.mock("@xterm/addon-search", async () => ({ SearchAddon: (await import("@/hooks/__fixtures__/fakeXterm")).FakeSearchAddon }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@/services/ssh", () => ({
  sshSendInput: vi.fn(), sshResize: vi.fn(),
  onSshOutput: vi.fn(async () => () => {}), onSshClosed: vi.fn(async () => () => {}), onSshCwd: vi.fn(async () => () => {}),
  onSshMuxMode: vi.fn(async () => () => {}), sshSetTerminalColors: vi.fn(async () => {}), sshSetOutputPaused: vi.fn(async () => {}),
}));
vi.mock("@/services/local", () => ({
  localSendInput: vi.fn(), localResize: vi.fn(), localReady: vi.fn(async () => {}),
  onLocalOutput: vi.fn(async () => () => {}), onLocalClosed: vi.fn(async () => () => {}),
  onLocalStartupSkipped: vi.fn(async () => () => {}),
}));
vi.mock("@/services/serial", () => ({
  serialWrite: vi.fn(), onSerialOutput: vi.fn(async () => () => {}), onSerialClosed: vi.fn(async () => () => {}),
}));
// Returning null keeps the clipboard out of the way: useTerminal forwards every
// key to it first and honours any non-null verdict.
vi.mock("@/components/terminal/terminalClipboard", () => ({
  attachTerminalClipboard: () => ({ handleKeyEvent: () => null, selectionText: () => "", dispose() {} }),
}));

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function Harness({ sessionId }: { sessionId: string }) {
  const { attach } = useTerminal({ sessionId, sessionType: "local" });
  return <div data-testid="host" ref={attach} />;
}

const ctrlG = (type: "keydown" | "keyup", shiftKey = false) =>
  new KeyboardEvent(type, { key: shiftKey ? "G" : "g", ctrlKey: true, shiftKey });

/** Both spies on one event, so a claim can be asserted as a pair. */
function watchClaim(e: KeyboardEvent) {
  return {
    prevented: vi.spyOn(e, "preventDefault"),
    stopped: vi.spyOn(e, "stopPropagation"),
  };
}

describe("terminal search chords", () => {
  beforeEach(() => {
    resetFakeXterm();
  });

  // Returning false from the custom key handler makes xterm skip the key: it
  // encodes nothing and writes nothing to the PTY. With the search widget shut
  // that starved the shell of ^G — readline's abort, and the only way out of a
  // Ctrl+R reverse-i-search (#208).
  it("hands Ctrl+G to xterm while the search widget is closed", () => {
    render(<Harness sessionId="ctrl-g-closed" />);
    const handler = lastKeyHandler();

    expect(handler(ctrlG("keydown"))).toBe(true);
    expect(handler(ctrlG("keyup"))).toBe(true);
    expect(handler(ctrlG("keydown", true))).toBe(true);
  });

  it("drives an open search widget instead, and keeps the key from the shell", () => {
    render(<Harness sessionId="ctrl-g-open" />);
    const handler = lastKeyHandler();
    const search = getTerminalSearchController("ctrl-g-open")!;
    search.open();
    // runSearch bails on an empty query, so a find is only observable with one.
    search.setQuery("needle");
    const addon = FakeSearchAddon.instances[FakeSearchAddon.instances.length - 1];
    addon.searches.length = 0;

    expect(handler(ctrlG("keydown"))).toBe(false);
    expect(handler(ctrlG("keydown", true))).toBe(false);
    expect(addon.searches).toEqual([
      { direction: "next", query: "needle" },
      { direction: "prev", query: "needle" },
    ]);

    // The chord stays consumed on the way back up, without moving the hit again.
    expect(handler(ctrlG("keyup"))).toBe(false);
    expect(addon.searches).toHaveLength(2);
  });

  // xterm returns early on a false verdict without cancelling the event, so a
  // chord the handler claims still bubbles to useKeyboard's window listener.
  // Ctrl+F and Ctrl+G are the two branches that sit above that listener's
  // isInput guard, so they are the two it would otherwise run a second time —
  // reopening the widget, or moving two hits per press.
  it("claims Ctrl+G so the window listener cannot move the hit twice", () => {
    render(<Harness sessionId="ctrl-g-claims" />);
    const handler = lastKeyHandler();
    const search = getTerminalSearchController("ctrl-g-claims")!;

    const open = ctrlG("keydown");
    const claim = watchClaim(open);
    search.open();
    expect(handler(open)).toBe(false);
    expect(claim.stopped).toHaveBeenCalled();
    expect(claim.prevented).toHaveBeenCalled();

    // Closed, the shell owns the chord: xterm cancels it on the way out, so the
    // handler must leave the event alone rather than swallow it here.
    const closed = ctrlG("keydown");
    const passThrough = watchClaim(closed);
    search.close();
    expect(handler(closed)).toBe(true);
    expect(passThrough.stopped).not.toHaveBeenCalled();
    expect(passThrough.prevented).not.toHaveBeenCalled();
  });

  it("drops an Esc keypress whose keydown closed an overlay, but passes a real Esc", () => {
    render(<Harness sessionId="stray-esc" />);
    const handler = lastKeyHandler();
    expect(handler(new KeyboardEvent("keypress", { key: "Escape", charCode: 27 }))).toBe(false);
    expect(handler(new KeyboardEvent("keydown", { key: "Escape" }))).toBe(true);
    expect(handler(new KeyboardEvent("keypress", { key: "a", charCode: 97 }))).toBe(true);
  });

  it.each([
    ["Ctrl+K", { key: "k", ctrlKey: true }],
    ["F1", { key: "F1" }],
  ])("leaves %s to the shell", (_name, init) => {
    useUIStore.getState().setOmniOpen(false);
    const sessionId = `shell-key-${init.key}`;
    render(<Harness sessionId={sessionId} />);
    const e = new KeyboardEvent("keydown", init);
    const claim = watchClaim(e);

    expect(lastKeyHandler()(e)).toBe(true);
    expect(useUIStore.getState().omniOpen).toBe(false);
    expect(getTerminalSearchController(sessionId)!.getSnapshot().open).toBe(false);
    expect(claim.stopped).not.toHaveBeenCalled();
    expect(claim.prevented).not.toHaveBeenCalled();
  });

  it("claims Ctrl+F, so only the terminal widget opens", () => {
    render(<Harness sessionId="search-claims" />);
    const e = new KeyboardEvent("keydown", { key: "f", ctrlKey: true });
    const claim = watchClaim(e);
    expect(lastKeyHandler()(e)).toBe(false);
    expect(getTerminalSearchController("search-claims")!.getSnapshot().open).toBe(true);
    expect(claim.stopped).toHaveBeenCalled();
    expect(claim.prevented).toHaveBeenCalled();
  });

  it("claims Ctrl+Shift+P, so the window listener cannot toggle the palette shut again", () => {
    render(<Harness sessionId="omni-claims" />);
    useUIStore.getState().setOmniOpen(false);
    const e = new KeyboardEvent("keydown", { key: "P", ctrlKey: true, shiftKey: true });
    const claim = watchClaim(e);
    expect(lastKeyHandler()(e)).toBe(false);
    expect(useUIStore.getState().omniOpen).toBe(true);
    expect(claim.stopped).toHaveBeenCalled();
    expect(claim.prevented).toHaveBeenCalled();
  });

  it("clears and selects all on Ctrl+Shift+K / Ctrl+Shift+A, keeping both from the shell", () => {
    render(<Harness sessionId="clear-select-all" />);
    const handler = lastKeyHandler();
    const term = FakeTerminal.instances[FakeTerminal.instances.length - 1];

    expect(handler(new KeyboardEvent("keydown", { key: "K", ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(handler(new KeyboardEvent("keydown", { key: "A", ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(handler(new KeyboardEvent("keyup", { key: "A", ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(term.actions).toEqual(["clear", "selectAll"]);
    expect(handler(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }))).toBe(true);
    expect(handler(new KeyboardEvent("keydown", { key: "a", ctrlKey: true }))).toBe(true);
  });

  it("claims Tab 1..20 chords in the terminal and switches to the visual tab", () => {
    useShortcutStore.getState().resetAll();
    useTerminalWindows.setState({ windows: [] });
    useSessionStore.setState({
      sessions: [
        { id: "tab-a", connectionId: "tab-a", connectionName: "tab-a", status: "connected", type: "local" },
        { id: "tab-b", connectionId: "tab-b", connectionName: "tab-b", status: "connected", type: "local" },
      ],
      activeSessionId: "tab-a",
    });
    useLayoutStore.setState({
      titlebarOrder: ["session:tab-b", "session:tab-a"], pinnedKeys: [], splitTabs: [], splitTabActive: false,
    });
    render(<Harness sessionId="tab-a" />);
    const handler = lastKeyHandler();
    const e = new KeyboardEvent("keydown", { key: "1", code: "Digit1", ctrlKey: true });
    const claim = watchClaim(e);

    expect(handler(e)).toBe(false);
    expect(useSessionStore.getState().activeSessionId).toBe("tab-b");
    expect(claim.prevented).toHaveBeenCalled();
    expect(claim.stopped).toHaveBeenCalled();
  });

  it("goes back to the shell once the widget closes", () => {
    render(<Harness sessionId="ctrl-g-reclosed" />);
    const handler = lastKeyHandler();
    const search = getTerminalSearchController("ctrl-g-reclosed")!;
    search.open();
    expect(handler(ctrlG("keydown"))).toBe(false);

    search.close();
    expect(handler(ctrlG("keydown"))).toBe(true);
  });
});
