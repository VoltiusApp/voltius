// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";

vi.mock("@/components/terminal/terminalClipboard", () => ({
  attachTerminalClipboard: () => ({ dispose: () => {} }),
}));
vi.mock("@/utils/webglAddon", () => ({ claimWebglRenderer: () => {}, webglTerminals: () => [] }));

import { holdTerminalFit, PaneFitAddon, setTerminalVisible, useTerminalMount, type CachedTerminal } from "./terminalContainer";

let observerCallbacks: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  observerCallbacks = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: () => void) {
        observerCallbacks.push(cb);
      }
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mounted(): CachedTerminal & { fitAddon: { fit: ReturnType<typeof vi.fn> } } {
  const entry = {
    terminal: { element: null } as unknown as Terminal,
    fitAddon: { fit: vi.fn() } as unknown as FitAddon,
    clip: null,
  };
  const { result } = renderHook(() => useTerminalMount(() => entry, undefined, []));
  result.current(document.createElement("div"));
  return entry as never;
}

function resizeWindowAndContainer() {
  window.dispatchEvent(new Event("resize"));
  observerCallbacks.forEach((cb) => cb());
  vi.advanceTimersByTime(100);
}

describe("terminal container fits", () => {
  it("refits a visible terminal on resize", () => {
    const entry = mounted();
    resizeWindowAndContainer();
    expect(entry.fitAddon.fit).toHaveBeenCalledTimes(2);
  });

  it("skips a hidden terminal and catches it up once when it is shown", () => {
    const entry = mounted();
    setTerminalVisible(entry, false);
    resizeWindowAndContainer();
    resizeWindowAndContainer();
    expect(entry.fitAddon.fit).not.toHaveBeenCalled();

    setTerminalVisible(entry, true);
    expect(entry.fitAddon.fit).toHaveBeenCalledTimes(1);
    setTerminalVisible(entry, true);
    expect(entry.fitAddon.fit).toHaveBeenCalledTimes(1);
  });

  it("holds the grid across resizes and catches up once on release", () => {
    const entry = mounted();
    holdTerminalFit(entry, true);
    resizeWindowAndContainer();
    expect(entry.fitAddon.fit).not.toHaveBeenCalled();

    holdTerminalFit(entry, false);
    expect(entry.fitAddon.fit).toHaveBeenCalledTimes(1);
    holdTerminalFit(entry, false);
    expect(entry.fitAddon.fit).toHaveBeenCalledTimes(1);
  });

  it("a released hold on a hidden terminal waits until it is shown", () => {
    const entry = mounted();
    holdTerminalFit(entry, true);
    setTerminalVisible(entry, false);
    resizeWindowAndContainer();
    holdTerminalFit(entry, false);
    expect(entry.fitAddon.fit).not.toHaveBeenCalled();

    setTerminalVisible(entry, true);
    expect(entry.fitAddon.fit).toHaveBeenCalledTimes(1);
  });

  it("does not refit on show when nothing changed while hidden", () => {
    const entry = mounted();
    setTerminalVisible(entry, false);
    setTerminalVisible(entry, true);
    expect(entry.fitAddon.fit).not.toHaveBeenCalled();
  });
});

describe("PaneFitAddon", () => {
  it.each([
    [{ cols: 2, rows: 30 }, undefined],
    [{ cols: 120, rows: 1 }, undefined],
    [{ cols: 3, rows: 2 }, { cols: 3, rows: 2 }],
  ])("proposes %o as %o", (proposed, expected) => {
    vi.spyOn(FitAddon.prototype, "proposeDimensions").mockReturnValue(proposed);
    expect(new PaneFitAddon().proposeDimensions()).toEqual(expected);
  });

  it("does not resize a terminal whose pane collapsed", () => {
    vi.spyOn(FitAddon.prototype, "proposeDimensions").mockReturnValue({ cols: 2, rows: 1 });
    const resize = vi.fn();
    const addon = new PaneFitAddon();
    addon.activate({ cols: 120, rows: 30, resize } as unknown as Terminal);
    addon.fit();
    expect(resize).not.toHaveBeenCalled();
  });
});

describe("terminal font loading sync", () => {
  function stubDocumentFonts() {
    const target = new EventTarget();
    const load = vi.fn(async (): Promise<FontFace[]> => []);
    const fonts = Object.assign(target, { load });
    const orig = Object.getOwnPropertyDescriptor(document, "fonts");
    Object.defineProperty(document, "fonts", { value: fonts, configurable: true });
    return {
      fonts,
      load,
      restore: () => {
        if (orig) Object.defineProperty(document, "fonts", orig);
        else delete (document as unknown as Record<string, unknown>).fonts;
      },
    };
  }

  function fontEntry(initial: string, fontSize: number) {
    const assigned: string[] = [];
    let fontFamily = initial;
    const options = {
      fontSize,
      get fontFamily() { return fontFamily; },
      set fontFamily(v: string) { fontFamily = v; assigned.push(v); },
    };
    const fit = vi.fn();
    const clearTextureAtlas = vi.fn();
    const entry = {
      terminal: { element: null, options, clearTextureAtlas } as unknown as Terminal,
      fitAddon: { fit } as unknown as FitAddon,
      clip: null,
    };
    return { entry, assigned, fit, clearTextureAtlas };
  }

  it("loads configured terminal fonts on mount and refreshes exact matching faces once per microtask on loadingdone", async () => {
    vi.useRealTimers();
    const stub = stubDocumentFonts();
    try {
      const { entry, assigned, fit, clearTextureAtlas } = fontEntry("'JetBrains Mono', monospace", 13);
      const { result, unmount } = renderHook(() => useTerminalMount(() => entry, undefined, []));
      result.current(document.createElement("div"));

      expect(stub.load).toHaveBeenCalledWith("13px 'JetBrains Mono', monospace");
      expect(stub.load).toHaveBeenCalledWith("bold 13px 'JetBrains Mono', monospace");

      stub.fonts.dispatchEvent(Object.assign(new Event("loadingdone"), { fontfaces: [] }));
      stub.fonts.dispatchEvent(Object.assign(new Event("loadingdone"), { fontfaces: [{ family: "" }, { family: "Mono" }, { family: "Inter Variable" }] }));
      await Promise.resolve();
      expect(assigned).toEqual([]);
      expect(clearTextureAtlas).not.toHaveBeenCalled();
      expect(fit).not.toHaveBeenCalled();

      const loaded = Object.assign(new Event("loadingdone"), { fontfaces: [{ family: '"JetBrains Mono"' }] });
      stub.fonts.dispatchEvent(loaded);
      stub.fonts.dispatchEvent(loaded);
      await Promise.resolve();
      expect(assigned).toEqual(["monospace", "'JetBrains Mono', monospace"]);
      expect(clearTextureAtlas).toHaveBeenCalledTimes(1);
      expect(fit).toHaveBeenCalledTimes(1);

      unmount();
      stub.fonts.dispatchEvent(loaded);
      await Promise.resolve();
      expect(fit).toHaveBeenCalledTimes(1);
    } finally {
      stub.restore();
    }
  });

  it("refreshes when fonts.load resolves without firing loadingdone and skips after unmount", async () => {
    vi.useRealTimers();
    const stub = stubDocumentFonts();
    const resolvers: ((faces: FontFace[]) => void)[] = [];
    stub.load.mockImplementation(() => new Promise((r) => { resolvers.push(r); }));
    try {
      const first = fontEntry("'Source Code Pro', monospace", 14);
      const { result, unmount } = renderHook(() => useTerminalMount(() => first.entry, undefined, []));
      result.current(document.createElement("div"));

      resolvers.forEach((r) => r([{} as FontFace]));
      await vi.waitFor(() => expect(first.fit).toHaveBeenCalledTimes(1));
      expect(first.assigned).toEqual(["monospace", "'Source Code Pro', monospace"]);
      unmount();

      resolvers.length = 0;
      const second = fontEntry("'Source Code Pro', monospace", 14);
      const hook = renderHook(() => useTerminalMount(() => second.entry, undefined, []));
      hook.result.current(document.createElement("div"));
      hook.unmount();
      resolvers.forEach((r) => r([{} as FontFace]));
      await new Promise((r) => setTimeout(r, 0));
      expect(second.fit).not.toHaveBeenCalled();
    } finally {
      stub.restore();
    }
  });

  it("re-measures on the next bind when the font finished loading while unbound", async () => {
    vi.useRealTimers();
    const stub = stubDocumentFonts();
    const resolvers: ((faces: FontFace[]) => void)[] = [];
    stub.load.mockImplementation(() => new Promise((r) => { resolvers.push(r); }));
    let loaded = false;
    Object.assign(stub.fonts, { check: () => loaded });
    try {
      const { entry, assigned, fit } = fontEntry("'Source Code Pro', monospace", 14);
      const first = renderHook(() => useTerminalMount(() => entry, undefined, []));
      first.result.current(document.createElement("div"));
      first.unmount();

      loaded = true;
      resolvers.forEach((r) => r([{} as FontFace]));
      await new Promise((r) => setTimeout(r, 0));
      expect(assigned).toEqual([]);

      const second = renderHook(() => useTerminalMount(() => entry, undefined, []));
      second.result.current(document.createElement("div"));
      await Promise.resolve();
      expect(assigned).toEqual(["monospace", "'Source Code Pro', monospace"]);
      expect(fit).toHaveBeenCalledTimes(1);
      second.unmount();

      const third = renderHook(() => useTerminalMount(() => entry, undefined, []));
      third.result.current(document.createElement("div"));
      await Promise.resolve();
      expect(assigned).toHaveLength(2);
      third.unmount();
    } finally {
      stub.restore();
    }
  });

  it("re-measures _charSizeService through fontFamily toggle on a real xterm Terminal", async () => {
    vi.useRealTimers();
    const stub = stubDocumentFonts();
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }));
    const container = document.createElement("div");
    document.body.appendChild(container);
    const term = new Terminal({ fontFamily: "'JetBrains Mono', monospace", fontSize: 13 });
    term.open(container);
    const measure = vi.spyOn(
      (term as unknown as { _core: { _charSizeService: { measure(): void } } })._core._charSizeService,
      "measure",
    );
    const entry = { terminal: term, fitAddon: { fit: vi.fn() } as unknown as FitAddon, clip: null };
    const { result, unmount } = renderHook(() => useTerminalMount(() => entry, undefined, []));
    try {
      result.current(container);
      stub.fonts.dispatchEvent(Object.assign(new Event("loadingdone"), { fontfaces: [{ family: "JetBrains Mono" }] }));
      await Promise.resolve();
      expect(measure).toHaveBeenCalled();
      expect(term.options.fontFamily).toBe("'JetBrains Mono', monospace");
    } finally {
      unmount();
      term.dispose();
      container.remove();
      stub.restore();
    }
  });
});
