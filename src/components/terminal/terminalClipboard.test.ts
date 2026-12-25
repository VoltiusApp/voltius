// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { Terminal } from "@xterm/xterm";

const writeClipboard = vi.hoisted(() => vi.fn(async () => {}));
const readClipboard = vi.hoisted(() => vi.fn(async () => ""));
vi.mock("@/utils/clipboard", () => ({ writeClipboard, readClipboard }));

const toggles = vi.hoisted(() => ({ values: {} as Record<string, boolean> }));
vi.mock("@/stores/toggleSettingsStore", () => ({
  getToggle: (id: string) => toggles.values[id] ?? true,
}));

const copyFailed = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger", () => ({ logFailure: () => copyFailed }));
const platform = vi.hoisted(() => ({ os: "linux" }));
vi.mock("@/utils/platform", () => ({ isMobilePlatform: (p: string | null) => p === "android" || p === "ios", getPlatformSync: () => platform.os }));

import { attachTerminalClipboard, type TerminalClipboardHandle } from "./terminalClipboard";
import { fakeBuffer } from "./__fixtures__/fakeBuffer";
import { TMUX_COLS, sideBySide } from "./__fixtures__/tmuxScreens";

const MOVE = 32;
const DOWN = 1;
const LEFT_BUTTON = 0;
const NO_BUTTON = 3;

interface Harness {
  term: Terminal;
  container: HTMLElement;
  screen: HTMLElement;
  protocol: () => string;
  cleared: () => number;
  appEvents: string[];
  selection: { text: string };
  clip: TerminalClipboardHandle;
  report: (action: number, ctrl?: boolean) => void;
  reports: { action: number; ctrl?: boolean }[];
  highlighted: () => { line: number; x: number; width: number }[];
  nativeEnabled: () => boolean;
}

function harness(
  mouseTracking: "none" | "drag" = "drag",
  buffer: "normal" | "alternate" = "alternate",
  screenRows?: string[],
): Harness {
  const container = document.createElement("div");
  const screen = document.createElement("div");
  screen.className = "xterm-screen";
  screen.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100);
  container.appendChild(screen);
  document.body.appendChild(container);

  const appEvents: string[] = [];
  const reports: { action: number; ctrl?: boolean }[] = [];
  const selection = { text: "" };
  const _selectionService = {
    _enabled: false,
    cleared: 0,
    disable() { this.cleared++; this._enabled = false; selection.text = ""; },
    enable() { this._enabled = true; },
  };
  // Mirrors xterm: user input clears the selection, and every mouse report is
  // sent as user input.
  const coreService = {
    triggerDataEvent(_data: string, wasUserInput = false) { if (wasUserInput) selection.text = ""; },
  };
  // Mirrors xterm: a protocol change enables/disables selection, and disabling
  // it clears whatever was selected.
  const coreMouseService = {
    _protocol: "VT200",
    get activeProtocol() { return this._protocol; },
    set activeProtocol(name: string) {
      this._protocol = name;
      if (name === "NONE") _selectionService.enable();
      else _selectionService.disable();
    },
    triggerMouseEvent(e: { action: number; button: number; ctrl?: boolean }) {
      reports.push(e);
      coreService.triggerDataEvent("report", true);
      return true;
    },
  };

  // Stand-in for xterm's own reporting listener: it forwards to the app only
  // while a mouse protocol is active, exactly like CoreBrowserTerminal.
  const drag = (e: MouseEvent) => {
    if (!(e.buttons & 1)) return;
    appEvents.push("mousemove");
    coreMouseService.triggerMouseEvent({ action: MOVE, button: LEFT_BUTTON, ctrl: e.ctrlKey });
  };
  screen.addEventListener("mousedown", () => {
    if (coreMouseService.activeProtocol === "NONE") return;
    appEvents.push("mousedown");
    document.addEventListener("mousemove", drag);
  });
  document.addEventListener("mouseup", () => {
    document.removeEventListener("mousemove", drag);
    if (coreMouseService.activeProtocol !== "NONE") appEvents.push("mouseup");
  });

  const noop = () => ({ dispose() {} });
  const decorations: { marker: { line: number; isDisposed: boolean }; x: number; width: number }[] = [];
  const term = {
    element: container,
    cols: screenRows ? TMUX_COLS : 80,
    rows: screenRows?.length ?? 24,
    options: { theme: {} },
    buffer: {
      active: Object.assign(fakeBuffer(screenRows ?? [], TMUX_COLS), { type: buffer }),
      onBufferChange: noop,
    },
    onKey: noop,
    onResize: noop,
    registerMarker: (line: number) => ({ line, isDisposed: false, dispose() { this.isDisposed = true; } }),
    registerDecoration: (d: (typeof decorations)[number]) => { decorations.push(d); return undefined; },
    modes: { mouseTrackingMode: mouseTracking },
    getSelection: () => selection.text,
    clearSelection: () => { selection.text = ""; },
    onSelectionChange: () => ({ dispose() {} }),
    paste: () => {},
    loadAddon: () => {},
    _core: { coreService, coreMouseService, _selectionService },
  } as unknown as Terminal;

  const clip = attachTerminalClipboard(term, container);
  return {
    term, container, screen, appEvents, selection, clip,
    report: (action, ctrl) => { coreMouseService.triggerMouseEvent({ action, button: LEFT_BUTTON, ctrl }); },
    reports,
    highlighted: () => decorations.filter((d) => !d.marker.isDisposed).map((d) => ({ line: d.marker.line, x: d.x, width: d.width })),
    nativeEnabled: () => _selectionService._enabled,
    protocol: () => coreMouseService.activeProtocol,
    cleared: () => _selectionService.cleared,
  };
}

function press(target: HTMLElement, init: MouseEventInit = {}) {
  target.dispatchEvent(new MouseEvent("mousedown", {
    bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 10, detail: 1, ...init,
  }));
}

function move(init: MouseEventInit = {}) {
  document.dispatchEvent(new MouseEvent("mousemove", {
    bubbles: true, cancelable: true, buttons: 1, clientX: 10, clientY: 10, ...init,
  }));
}

function release(init: MouseEventInit = {}) {
  document.dispatchEvent(new MouseEvent("mouseup", {
    bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 10, ...init,
  }));
}

function copyShortcut(h: Harness) {
  h.clip.handleKeyEvent(new KeyboardEvent("keydown", { key: "C", ctrlKey: true, shiftKey: true }));
}

const badge = () => document.body.querySelector("div[style*='position: fixed']");

beforeEach(() => {
  toggles.values = { "ctrl-copy-paste-to-terminal": false };
  writeClipboard.mockReset();
  readClipboard.mockReset();
  readClipboard.mockImplementation(async () => "");
  copyFailed.mockReset();
  document.body.innerHTML = "";
});

describe("drag-selects-text over an app holding the mouse", () => {
  it("parks the mouse protocol for a plain press and restores it on release", () => {
    const h = harness();
    press(h.screen);
    expect(h.protocol()).toBe("NONE");
    expect(h.appEvents).toEqual([]);
    h.selection.text = "picked";
    release({ clientX: 90, clientY: 10 });
    expect(h.protocol()).toBe("VT200");
  });

  it("hands a click that never moved to the app", () => {
    const h = harness();
    press(h.screen);
    release();
    expect(h.appEvents).toEqual(["mousedown", "mouseup"]);
    expect(h.protocol()).toBe("VT200");
  });

  it("sends both clicks to the app when xterm selects a word on the second press", () => {
    const h = harness();
    press(h.screen, { buttons: 1 });
    release();
    press(h.screen, { detail: 2, buttons: 1 });
    h.selection.text = "Documents";
    release({ detail: 2 });
    expect(h.appEvents).toEqual(["mousedown", "mouseup", "mousedown", "mouseup"]);
    expect(h.clip.selectionText()).toBe("");
    expect(writeClipboard).not.toHaveBeenCalled();
    h.clip.dispose();
  });

  it("leaves a modified press to the app", () => {
    const h = harness();
    press(h.screen, { ctrlKey: true });
    expect(h.protocol()).toBe("VT200");
    expect(h.appEvents).toEqual(["mousedown"]);
  });

  it("reports a Ctrl drag to the app as a plain drag, which tmux binds", () => {
    const h = harness();
    press(h.screen, { ctrlKey: true });
    h.report(MOVE, true);
    release({ ctrlKey: true });
    h.report(DOWN, true);
    expect(h.reports.map((r) => r.ctrl)).toEqual([false, true]);
  });

  it("does nothing when the toggle is off", () => {
    toggles.values = { "drag-selects-text": false };
    const h = harness();
    press(h.screen);
    expect(h.protocol()).toBe("VT200");
    expect(h.appEvents).toEqual(["mousedown"]);
  });

  it("does nothing when no app holds the mouse", () => {
    const h = harness("none");
    press(h.screen);
    expect(h.protocol()).toBe("VT200");
  });

  it("keeps the drag selection when the protocol is handed back", () => {
    const h = harness();
    press(h.screen);
    h.selection.text = "kept";
    release({ clientX: 90, clientY: 10 });
    expect(h.protocol()).toBe("VT200");
    expect(h.selection.text).toBe("kept");
    expect(h.cleared()).toBe(0);
  });

  it("copies the drag selection and shows the badge when select-to-copy is on", async () => {
    const h = harness();
    press(h.screen);
    h.selection.text = "copied";
    release({ clientX: 90, clientY: 10 });
    expect(writeClipboard).toHaveBeenCalledWith("copied");
    await Promise.resolve();
    expect(badge()).not.toBeNull();
  });

  it("shows no badge when the clipboard write fails", async () => {
    writeClipboard.mockRejectedValueOnce(new Error("denied"));
    const h = harness();
    press(h.screen);
    h.selection.text = "copied";
    release({ clientX: 90, clientY: 10 });
    await Promise.resolve();
    await Promise.resolve();
    expect(badge()).toBeNull();
    expect(copyFailed).toHaveBeenCalled();
  });

  it("keeps the selection through the app's motion reports until a press", () => {
    toggles.values = { "select-to-copy": false };
    const h = harness();
    press(h.screen);
    h.selection.text = "kept";
    release({ clientX: 90, clientY: 10 });
    expect(writeClipboard).not.toHaveBeenCalled();
    h.report(MOVE);
    expect(h.selection.text).toBe("kept");
    copyShortcut(h);
    expect(writeClipboard).toHaveBeenCalledWith("kept");
    h.report(DOWN);
    expect(h.selection.text).toBe("");
  });

  it("restores xterm's reporting on dispose", () => {
    const h = harness();
    h.clip.dispose();
    h.selection.text = "kept";
    h.report(MOVE);
    expect(h.selection.text).toBe("");
  });

  it.each([
    ["top", -5],
    ["bottom", 130],
  ])("hands a drag past the %s edge of the alternate screen to the app", (_edge, clientY) => {
    const h = harness();
    press(h.screen);
    move({ clientY: 60 });
    expect(h.protocol()).toBe("NONE");
    h.selection.text = "partial";
    move({ clientY });
    expect(h.protocol()).toBe("VT200");
    expect(h.selection.text).toBe("");
    expect(h.appEvents).toEqual(["mousedown", "mousemove"]);
    release({ clientY });
    expect(h.appEvents).toEqual(["mousedown", "mousemove", "mouseup"]);
  });

  it("keeps a drag past the edge local on the normal screen", () => {
    const h = harness("drag", "normal");
    press(h.screen);
    move({ clientY: -5 });
    expect(h.protocol()).toBe("NONE");
    expect(h.appEvents).toEqual([]);
  });
});

describe("selection inside a split tmux window", () => {
  // The harness screen is 200x100 px over 60x14 cells.
  const at = (col: number, row: number): MouseEventInit => ({
    clientX: ((col + 0.5) * 200) / TMUX_COLS,
    clientY: ((row + 0.5) * 100) / sideBySide.length,
  });

  it("keeps a drag that wanders into the next pane inside the pane it started in", async () => {
    const h = harness("drag", "alternate", sideBySide);
    press(h.screen, at(5, 2));
    move(at(45, 4));
    release(at(45, 4));
    expect(h.highlighted()).toEqual([
      { line: 2, x: 5, width: 25 },
      { line: 3, x: 0, width: 30 },
      { line: 4, x: 0, width: 30 },
    ]);
    expect(h.appEvents).toEqual([]);
    expect(h.protocol()).toBe("VT200");
    expect(h.nativeEnabled()).toBe(false);
    await vi.waitFor(() => expect(writeClipboard).toHaveBeenCalledWith("2\nleft 3\nleft 4"));
  });

  it("works the same when tmux leaves the mouse to the terminal", () => {
    const h = harness("none", "alternate", sideBySide);
    press(h.screen, at(31, 1));
    move(at(55, 2));
    release(at(55, 2));
    expect(h.clip.selectionText()).toBe("right 1\nright 2");
    expect(h.nativeEnabled()).toBe(true);
  });

  it("selects the pane's row on a triple click", () => {
    const h = harness("drag", "alternate", sideBySide);
    press(h.screen, { ...at(3, 6), detail: 3 });
    release(at(3, 6));
    expect(h.clip.selectionText()).toBe("left 6");
  });

  it("copies the pane selection with Ctrl+Shift+C and clears it on the next press", () => {
    toggles.values = { "select-to-copy": false };
    const h = harness("drag", "alternate", sideBySide);
    press(h.screen, at(31, 0));
    move(at(37, 0));
    release(at(37, 0));
    copyShortcut(h);
    expect(writeClipboard).toHaveBeenCalledWith("right 0");
    press(h.screen, at(31, 5));
    expect(h.highlighted()).toEqual([]);
  });

  it("hands a click to tmux so it can focus the pane", () => {
    const h = harness("drag", "alternate", sideBySide);
    press(h.screen, at(40, 3));
    release(at(40, 3));
    expect(h.appEvents).toEqual(["mousedown", "mouseup"]);
    expect(h.clip.selectionText()).toBe("");
  });

  it("leaves the whole-screen selection to Shift+drag", () => {
    const h = harness("drag", "alternate", sideBySide);
    press(h.screen, { ...at(5, 2), shiftKey: true });
    move(at(45, 4));
    expect(h.highlighted()).toEqual([]);
  });
});

describe("against the real xterm", () => {
  const coreOf = (term: Terminal) => (term as unknown as {
    _core: {
      coreService: { onUserInput(listener: () => void): void };
      coreMouseService: { triggerMouseEvent(e: object): boolean };
    };
  })._core;
  const report = (term: Terminal, col: number, button: number, action: number) =>
    coreOf(term).coreMouseService.triggerMouseEvent({ col, row: 0, x: 0, y: 0, button, action, ctrl: false, alt: false, shift: false });

  it("uses the desktop clipboard again after an OSC 52 write or a screen change", async () => {
    toggles.values["drag-selects-text"] = false;
    const term = new Terminal({ allowProposedApi: true });
    const clip = attachTerminalClipboard(term, document.createElement("div"), { osc52: true });
    const write = (s: string) => new Promise<void>((done) => term.write(s, done));
    const ctrl = (key: string) => clip.handleKeyEvent(new KeyboardEvent("keydown", { key, ctrlKey: true }));
    try {
      await write("\x1b[?1049h\x1b[?1002h\x1b[?1006h");
      expect(ctrl("v")).toBe(false);
      report(term, 1, LEFT_BUTTON, MOVE);
      expect(ctrl("c")).toBe(true);
      expect(ctrl("v")).toBe(true);
      await write("\x1b]52;c;" + btoa("editor text") + "\x07");
      expect(writeClipboard).toHaveBeenCalledWith("editor text");
      expect(ctrl("v")).toBe(false);

      report(term, 2, LEFT_BUTTON, MOVE);
      expect(ctrl("x")).toBeNull();
      expect(ctrl("v")).toBe(true);
      await write("\x1b[?1049l\x1b[?1049h");
      expect(ctrl("v")).toBe(false);
    } finally {
      clip.dispose();
      term.dispose();
    }
  });

  it("pastes from the desktop after tmux exports a mouse copy, then Ctrl+C interrupts", async () => {
    toggles.values["drag-selects-text"] = false;
    const term = new Terminal({ allowProposedApi: true });
    const clip = attachTerminalClipboard(term, document.createElement("div"), { osc52: true });
    const write = (s: string) => new Promise<void>((done) => term.write(s, done));
    const ctrl = (key: string) => clip.handleKeyEvent(new KeyboardEvent("keydown", { key, ctrlKey: true }));
    try {
      await write("\x1b[?1049h\x1b[?1002h\x1b[?1006h");
      report(term, 1, LEFT_BUTTON, MOVE);
      await write("\x1b]52;c;" + btoa("log line") + "\x07");
      expect(ctrl("c")).toBe(true);
      expect(ctrl("v")).toBe(false);
    } finally {
      clip.dispose();
      term.dispose();
    }
  });

  it("does not count mouse motion reports as user input", async () => {
    const term = new Terminal({ allowProposedApi: true });
    const clip = attachTerminalClipboard(term, document.createElement("div"));
    await new Promise<void>((resolve) => term.write("\x1b[?1003h\x1b[?1006h", resolve));
    const userInput = vi.fn();
    coreOf(term).coreService.onUserInput(userInput);
    const sent: string[] = [];
    term.onData((d) => sent.push(d));
    report(term, 1, NO_BUTTON, MOVE);
    expect(sent).toHaveLength(1);
    expect(userInput).not.toHaveBeenCalled();
    report(term, 1, LEFT_BUTTON, DOWN);
    expect(userInput).toHaveBeenCalledTimes(1);

    clip.dispose();
    report(term, 2, NO_BUTTON, MOVE);
    expect(userInput).toHaveBeenCalledTimes(2);
  });
});

describe("paste", () => {
  function pasteHarness(clipboard: string | Error, selection = "") {
    if (clipboard instanceof Error) readClipboard.mockRejectedValueOnce(clipboard);
    else readClipboard.mockResolvedValueOnce(clipboard);
    const pasted: string[] = [];
    const pasteImage = vi.fn(async () => {});
    const noop = () => ({ dispose() {} });
    const term = {
      onSelectionChange: noop,
      onKey: noop,
      onResize: noop,
      buffer: { onBufferChange: noop },
      paste: (text: string) => pasted.push(text),
      getSelection: () => selection,
    } as unknown as Terminal;
    const clip = attachTerminalClipboard(term, document.createElement("div"), { pasteImage });
    return { clip, pasted, pasteImage };
  }
  const ctrlV = () => new KeyboardEvent("keydown", { key: "v", ctrlKey: true });

  it.each([false, true])("pastes an app-owned mouse selection with Drag selects text set to %s", async (dragSelectsText) => {
    toggles.values["drag-selects-text"] = dragSelectsText;
    const h = harness("drag", "alternate");
    readClipboard.mockResolvedValue("desktop text");
    const paste = vi.spyOn(h.term, "paste");
    try {
      const drag = { ctrlKey: dragSelectsText };
      press(h.screen, drag);
      move({ ...drag, clientX: 90 });
      release({ ...drag, clientX: 90 });
      expect(h.appEvents).toEqual(["mousedown", "mousemove", "mouseup"]);
      expect(h.clip.handleKeyEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true }))).toBe(true);
      press(h.screen);
      release();
      expect(h.clip.handleKeyEvent(ctrlV())).toBe(true);
      expect(writeClipboard).not.toHaveBeenCalled();
      expect(readClipboard).not.toHaveBeenCalled();

      expect(h.clip.handleKeyEvent(new KeyboardEvent("keydown", { key: "V", ctrlKey: true, shiftKey: true }))).toBe(false);
      await vi.waitFor(() => expect(paste).toHaveBeenCalledWith("desktop text"));
      window.dispatchEvent(new Event("blur"));
      expect(h.clip.handleKeyEvent(ctrlV())).toBe(false);
    } finally {
      h.clip.dispose();
    }
  });

  it("still pastes from the desktop after an interrupt with no app selection", () => {
    toggles.values["drag-selects-text"] = false;
    const h = harness();
    try {
      expect(h.clip.handleKeyEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true }))).toBe(true);
      expect(h.clip.handleKeyEvent(ctrlV())).toBe(false);
      expect(readClipboard).toHaveBeenCalledOnce();
    } finally {
      h.clip.dispose();
    }
  });

  it("pastes clipboard text", async () => {
    const h = pasteHarness("ls -la");
    expect(h.clip.handleKeyEvent(ctrlV())).toBe(false);
    await vi.waitFor(() => expect(h.pasted).toEqual(["ls -la"]));
    expect(h.pasteImage).not.toHaveBeenCalled();
  });

  it("hands a clipboard without text to pasteImage", async () => {
    const h = pasteHarness("");
    h.clip.handleKeyEvent(new KeyboardEvent("keydown", { key: "V", ctrlKey: true, shiftKey: true }));
    await vi.waitFor(() => expect(h.pasteImage).toHaveBeenCalledOnce());
    expect(h.pasted).toEqual([]);
  });

  it("sends plain Ctrl+C and Ctrl+V to the terminal when the setting is on", async () => {
    toggles.values["ctrl-copy-paste-to-terminal"] = true;
    const h = pasteHarness("ls", "selected");
    const key = (k: string, shiftKey = false) => new KeyboardEvent("keydown", { key: k, ctrlKey: true, shiftKey });
    expect(h.clip.handleKeyEvent(key("c"))).toBe(true);
    expect(h.clip.handleKeyEvent(key("v"))).toBe(true);
    expect(writeClipboard).not.toHaveBeenCalled();
    expect(readClipboard).not.toHaveBeenCalled();

    expect(h.clip.handleKeyEvent(key("C", true))).toBe(false);
    expect(writeClipboard).toHaveBeenCalledWith("selected");
    expect(h.clip.handleKeyEvent(key("V", true))).toBe(false);
    await vi.waitFor(() => expect(h.pasted).toEqual(["ls"]));
  });

  it("leaves Ctrl+C and Ctrl+V to the shell on macOS", () => {
    platform.os = "macos";
    const mac = pasteHarness("ls", "selected");
    expect(mac.clip.handleKeyEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true }))).toBeNull();
    expect(mac.clip.handleKeyEvent(ctrlV())).toBeNull();
    expect(mac.pasted).toEqual([]);
    expect(mac.clip.handleKeyEvent(new KeyboardEvent("keydown", { key: "c", metaKey: true }))).toBe(false);
    expect(writeClipboard).toHaveBeenCalledWith("selected");
    platform.os = "linux";
  });

  it("pastes with Cmd+V on macOS only", async () => {
    const cmdV = () => new KeyboardEvent("keydown", { key: "v", metaKey: true });
    const linux = pasteHarness("ls");
    expect(linux.clip.handleKeyEvent(cmdV())).toBeNull();
    platform.os = "macos";
    const mac = pasteHarness("ls");
    expect(mac.clip.handleKeyEvent(cmdV())).toBe(false);
    await vi.waitFor(() => expect(mac.pasted).toEqual(["ls"]));
    platform.os = "linux";
  });

  it("treats an unreadable clipboard as one without text", async () => {
    const h = pasteHarness(new Error("denied"));
    h.clip.handleKeyEvent(ctrlV());
    await vi.waitFor(() => expect(h.pasteImage).toHaveBeenCalledOnce());
  });
});
