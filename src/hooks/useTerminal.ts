import { activateTerminal, disposeClosedTerminals, fitOrDefer, holdTerminalFit, PaneFitAddon, reattachTerminal, setTerminalVisible, useTerminalMount, type CachedTerminal } from "@/components/terminal/terminalContainer";
import { useEffect, useCallback } from "react";
import { Terminal, type IBufferCell, type IBufferLine, type IDisposable } from "@xterm/xterm";
import { claimWebglRenderer } from "@/utils/webglAddon";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { SerializeAddon } from "@xterm/addon-serialize";
import { openUrl } from "@tauri-apps/plugin-opener";
import { onSshOutput, onSshClosed, onSshCwd, onSshMuxMode, sshSetOutputPaused, sshSetTerminalColors } from "@/services/ssh";
import { createOutputFlow, type OutputFlow } from "@/components/terminal/outputFlow";
import { suppressTerminalQueries } from "@/components/terminal/terminalQueries";
import { createWrappedLinkProvider } from "@/components/terminal/wrappedLinks";
import { createCommandTracker, type CommandRegion, type CommandTracker } from "@/components/terminal/commandMarks";
import { attachKeywordHighlighter, eraseRange, type KeywordHighlighter } from "@/components/terminal/keywordHighlighter";
import { currentTerminalColors } from "@/utils/terminalColors";
import { localReady, onLocalOutput, onLocalClosed, onLocalStartupSkipped } from "@/services/local";
import { onSerialOutput, onSerialClosed } from "@/services/serial";
import { sendSessionInput as sendSessionInputRaw, sendSessionResize } from "@/services/sessionInput";
import { log } from "@/lib/logger";
import { useThemeStore } from "@/stores/themeStore";
import { useUIStore } from "@/stores/uiStore";
import { getToggle, useToggleSettingsStore } from "@/stores/toggleSettingsStore";
import { matchOmniInTerminal, matchShortcut, runSessionShortcut, type SessionShortcut } from "@/stores/shortcutStore";
import { primaryOnly } from "@/utils/primaryModifier";
import { isStrayEscape } from "@/utils/strayEscape";
import { matchPanelShortcut } from "@/hooks/panelShortcuts";
import { useSessionStore } from "@/stores/sessionStore";
import { useTerminalCwdStore } from "@/stores/terminalCwdStore";
import { ownerOfSession, useTerminalWindows } from "@/stores/terminalWindowStore";
import { activeSplitForSession, broadcastActiveForSession, findLeaf } from "@/stores/layoutStore";
import { broadcastTargets } from "@/services/broadcast";
import { forgetSession, useCommandHistoryStore, type EchoProbe } from "@/stores/commandHistoryStore";
import { terminalEchoProbe } from "@/components/terminal/inputEcho";
import { consumeLatchForChar } from "@/stores/modifierLatchStore";
import { sampleLineDensities, scrollDeltaForRatio, type TerminalMinimapCell, type TerminalMinimapSample } from "@/components/terminal/minimapMath";
import { wheelToRows } from "@/components/terminal/terminalWheelCore";
import { keyToBytes } from "@/services/terminalKeyCore";
import { handleDuplicateShortcut } from "@/services/duplicateSession";
import { handleLocalTerminalShortcut } from "@/services/launch";
import { handleNewWindowShortcut } from "@/services/terminalWindows";
import { claimTerminalTabChord } from "@/services/tabHotkeys";
import type { TerminalTheme } from "@/themes/types";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { terminalFontStack } from "@/utils/fontStack";
import { applyTerminalTheme, subscribeTerminalCursor, terminalOptionsFor, subscribeTerminalTheme } from "@/utils/terminalTheme";
import { getPlatform } from "@/utils/platform";
import { createOutputDecoder, encodeTerminalInput, type OutputDecoder } from "@/utils/terminalEncoding";
import i18n from "@/i18n";
import { pasteClipboardImage } from "@/services/terminalImagePaste";
import { appToast } from "@/services/appToast";
import { openPasswordPicker } from "@/services/openPasswordPicker";
import { isPlainSsh, tmuxOnConnect } from "@/services/tmuxOnConnect";
import type { TerminalTransport } from "@/types";

interface UseTerminalOptions {
  sessionId: string;
  sessionType: TerminalTransport;
  onClosed?: (remoteExit: boolean) => void;
  /** If provided, input is only sent to the process when this returns true. */
  inputGate?: React.RefObject<() => boolean>;
  encoding?: string;
  onResize?: (cols: number, rows: number) => void;
}

/** The interactive terminal must never reject on a dropped keystroke; the
 *  shared helper rejects, so the swallow lives here at the call site — logged,
 *  not silent, since a rejected transport write is a real symptom. */
function sendSessionInput(sessionId: string, sessionType: TerminalTransport, data: Uint8Array) {
  void sendSessionInputRaw(sessionId, sessionType, data).catch((err) => {
    log.debug(`terminal input write failed for ${sessionType} session ${sessionId}`, err);
  });
}

/** Same contract as `sendSessionInput` for the resize path: a resize aimed at a
 *  session the backend hasn't registered yet (the terminal mounts while the
 *  transport is still connecting) must not surface as an unhandled rejection. */
function sendResize(sessionId: string, sessionType: TerminalTransport, cols: number, rows: number) {
  void sendSessionResize(sessionId, sessionType, cols, rows).catch((err) => {
    log.debug(`terminal resize failed for ${sessionType} session ${sessionId}`, err);
  });
}

/** What xterm answers to a cursor position or device attributes query. */
const QUERY_ANSWER = /^\x1b\[[?>]?[\d;]*[Rc]$/;

/** Dim marker line written into the buffer when a session ends. */
function closedBanner(key: string): string {
  return `\r\n\x1b[90m--- ${i18n.t(key)} ---\x1b[0m\r\n`;
}

function isHttpUrl(uri: string) {
  try {
    const url = new URL(uri);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

// Single opener for every link path in a terminal: the regex matcher
// (createWrappedLinkProvider), OSC 8 hyperlinks (linkHandler), and the alt+click capture
// that runs while a TUI holds the mouse.
function openTerminalLink(event: MouseEvent, uri: string) {
  if (!event.altKey || !isHttpUrl(uri)) return;
  openUrl(uri).catch(() => {});
}

function focusPaneInDirection(direction: "left" | "right" | "up" | "down", sessionId: string) {
  const layout = activeSplitForSession(sessionId);
  if (!layout?.activePaneId) return;
  const owner = ownerOfSession(sessionId);
  const doc = owner?.root.ownerDocument ?? document;
  const activeEl = doc.querySelector<HTMLElement>(`[data-pane-id="${layout.activePaneId}"]`);
  if (!activeEl) return;
  const activeRect = activeEl.getBoundingClientRect();
  const activeCenter = { x: activeRect.left + activeRect.width / 2, y: activeRect.top + activeRect.height / 2 };
  const candidates = Array.from(doc.querySelectorAll<HTMLElement>("[data-pane-id]")).filter((el) => el.dataset.paneId !== layout.activePaneId && findLeaf(layout.root, el.dataset.paneId ?? null));

  let best: { paneId: string; distance: number } | null = null;
  for (const el of candidates) {
    const rect = el.getBoundingClientRect();
    const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    const dx = center.x - activeCenter.x;
    const dy = center.y - activeCenter.y;
    if (direction === "left" && dx >= 0) continue;
    if (direction === "right" && dx <= 0) continue;
    if (direction === "up" && dy >= 0) continue;
    if (direction === "down" && dy <= 0) continue;
    const primary = direction === "left" || direction === "right" ? Math.abs(dx) : Math.abs(dy);
    const secondary = direction === "left" || direction === "right" ? Math.abs(dy) : Math.abs(dx);
    const distance = primary * primary + secondary * secondary * 2;
    if (!best || distance < best.distance) best = { paneId: el.dataset.paneId!, distance };
  }

  if (!best) return;
  const leaf = findLeaf(layout.root, best.paneId);
  if (!leaf) return;
  layout.setActivePane(leaf.id);
  if (owner) useTerminalWindows.getState().activate(owner.id, leaf.sessionId);
  else useSessionStore.getState().setActive(leaf.sessionId);
}

// ─── Module-level terminal cache ──────────────────────────────────────────────
// Xterm instances are keyed by sessionId and survive component remounts.
// This prevents the scrollback buffer from being wiped when pane layouts change.

export interface TerminalSearchSnapshot {
  open: boolean;
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  resultIndex: number;  // -1 when no active match
  resultCount: number;
  invalidRegex: boolean;
  /** Increments on every open() call so the input can re-focus + select-all even when already open. */
  focusTick: number;
}

interface SearchState {
  snapshot: TerminalSearchSnapshot;
  subscribers: Set<() => void>;
}

export interface TerminalMinimapSnapshot {
  bufferLength: number;
  viewportY: number;
  baseY: number;
  rows: number;
  cols: number;
  version: number;
  /** Bumps only when the buffer's text may have changed (output, buffer switch, resize), not on scroll. */
  contentVersion: number;
}

interface MinimapState {
  snapshot: TerminalMinimapSnapshot;
  subscribers: Set<() => void>;
  frame: number | null;
  /** Content changed since the last snapshot. */
  contentDirty: boolean;
}

export interface TerminalMinimapController {
  subscribe: (fn: () => void) => () => void;
  getSnapshot: () => TerminalMinimapSnapshot;
  sample: (height: number) => TerminalMinimapSample[];
  scrollToRatio: (ratio: number) => void;
  focus: () => void;
}

type CacheEntry = CachedTerminal & {
  searchAddon: SearchAddon;
  search: SearchState;
  minimap: MinimapState;
  commands: CommandTracker;
  highlighter: KeywordHighlighter | null;
  echoProbe: EchoProbe;
  sessionType: TerminalTransport;
  connectedRef: { current: boolean };
  /** The session's terminal encoding (undefined = UTF-8), for input and output alike. */
  encoding: string | undefined;
  outputDecoder: OutputDecoder;
  tmuxControl: boolean;
  /** Mirror of the useTerminal `inputGate` so module-level senders (writeToSession)
   *  honor the same multiplayer control-holder gate as the onData handler. */
  inputGateRef: { current: (() => boolean) | undefined };
  onClosedRef: { current: ((remoteExit: boolean) => void) | undefined };
  onResizeRef: { current: ((cols: number, rows: number) => void) | undefined };
  dispose: () => void; // full teardown, called only when the session is deleted
};

const terminalCache = new Map<string, CacheEntry>();

/** A terminal mirroring a session another participant runs: input leaves through `send`, never a local transport. */
export interface RelayedTerminal extends CachedTerminal {
  acceptsInput: () => boolean;
  send: (data: string) => void;
  dispose: () => void;
}

/** Multiplayer guest views, keyed by local session id, so the module-level helpers below reach them too. */
export const relayedTerminals = new Map<string, RelayedTerminal>();

const anyTerminal = (sessionId: string): CachedTerminal | undefined =>
  terminalCache.get(sessionId) ?? relayedTerminals.get(sessionId);

// ─── Search controller (module-level, callable from anywhere) ────────────────

const EMPTY_SNAPSHOT: TerminalSearchSnapshot = {
  open: false,
  query: "",
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  resultIndex: -1,
  resultCount: 0,
  invalidRegex: false,
  focusTick: 0,
};

function notifySearch(entry: CacheEntry) {
  entry.search.subscribers.forEach((fn) => fn());
}

function minimapSnapshot(entry: CacheEntry): TerminalMinimapSnapshot {
  const buffer = entry.terminal.buffer.active;
  const prev = entry.minimap.snapshot;
  return {
    bufferLength: buffer.length,
    viewportY: buffer.viewportY,
    baseY: buffer.baseY,
    rows: entry.terminal.rows,
    cols: entry.terminal.cols,
    version: prev.version + 1,
    contentVersion: prev.contentVersion + (entry.minimap.contentDirty ? 1 : 0),
  };
}

function notifyMinimap(entry: CacheEntry) {
  entry.minimap.snapshot = minimapSnapshot(entry);
  entry.minimap.contentDirty = false;
  entry.minimap.subscribers.forEach((fn) => fn());
}

// Scroll position lives in the xterm buffer, not a store, so the workspace
// snapshot can't subscribe to it directly. Terminals notify these listeners on
// scroll; the snapshot sync registers a debounced write so the persisted offset
// tracks the viewport like cwd/layout do.
const scrollListeners = new Set<() => void>();

/** Subscribe to "a terminal scrolled" — returns an unsubscribe fn. */
export function subscribeTerminalScroll(fn: () => void): () => void {
  scrollListeners.add(fn);
  return () => scrollListeners.delete(fn);
}

export function notifyScrollListeners(): void {
  scrollListeners.forEach((fn) => fn());
}

/** Lines the viewport is scrolled up from the live prompt (0 = at bottom).
 * Read by the workspace snapshot so restore can re-apply the position. */
export function getScrollOffset(sessionId: string): number {
  const entry = anyTerminal(sessionId);
  if (!entry) return 0;
  const buffer = entry.terminal.buffer.active;
  return Math.max(0, buffer.baseY - buffer.viewportY);
}

// ─── Restore scroll position ─────────────────────────────────────────────────
// On workspace restore the buffer is rebuilt from a history replay + attach
// redraw streamed as plain output, with no "replay complete" signal. We re-arm
// a settle timer on each write and apply the saved offset once output goes
// quiet, with a hard cap so it fires even if output never fully settles.

const RESTORE_SETTLE_MS = 400;
const RESTORE_HARD_CAP_MS = 3000;
const pendingRestoreScroll = new Map<string, number>();
const restoreScrollTimers = new Map<
  string,
  { settle: ReturnType<typeof setTimeout> | null; cap: ReturnType<typeof setTimeout> }
>();

function applyRestoreScroll(sessionId: string): void {
  const offset = pendingRestoreScroll.get(sessionId);
  const timers = restoreScrollTimers.get(sessionId);
  if (timers) {
    if (timers.settle) clearTimeout(timers.settle);
    clearTimeout(timers.cap);
    restoreScrollTimers.delete(sessionId);
  }
  pendingRestoreScroll.delete(sessionId);
  if (!offset) return;
  const entry = terminalCache.get(sessionId);
  if (!entry) return;
  // Anchor to the bottom (where the attach redraw leaves us) then scroll up the
  // saved offset; xterm clamps at the top if the rebuilt buffer is shorter.
  entry.terminal.scrollToBottom();
  entry.terminal.scrollLines(-offset);
}

/** Record a scroll offset to re-apply after this session's restore replay.
 * Called before reconnect; a no-op for 0 (the session was at the bottom). */
export function setRestoreScrollOffset(sessionId: string, offset: number): void {
  if (offset <= 0) return;
  pendingRestoreScroll.set(sessionId, offset);
  restoreScrollTimers.set(sessionId, {
    settle: null,
    cap: setTimeout(() => applyRestoreScroll(sessionId), RESTORE_HARD_CAP_MS),
  });
}

function noteRestoreOutput(sessionId: string): void {
  const timers = restoreScrollTimers.get(sessionId);
  if (!timers) return;
  if (timers.settle) clearTimeout(timers.settle);
  timers.settle = setTimeout(() => applyRestoreScroll(sessionId), RESTORE_SETTLE_MS);
}

/** `contentChanged` false = only the viewport moved, so the minimap can redraw from cached samples. */
function scheduleMinimapNotify(entry: CacheEntry, contentChanged: boolean) {
  if (contentChanged) entry.minimap.contentDirty = true;
  if (entry.minimap.frame !== null) return;
  entry.minimap.frame = requestAnimationFrame(() => {
    entry.minimap.frame = null;
    notifyMinimap(entry);
  });
}

function sampleMinimap(entry: CacheEntry, height: number): TerminalMinimapSample[] {
  const buffer = entry.terminal.buffer.active;
  const maxSamples = Math.max(1, Math.floor(height));
  const length = Math.max(1, buffer.length);
  const cols = Math.max(1, entry.terminal.cols);
  const theme = useThemeStore.getState().getActiveTheme().terminal;
  const lines: string[] = [];
  const cellRows: TerminalMinimapCell[][] = [];
  const nullCell = buffer.getNullCell();
  const rows = Math.min(maxSamples, length);

  for (let y = 0; y < rows; y += 1) {
    const start = length <= maxSamples ? y : Math.floor((y / rows) * length);
    const end = length <= maxSamples ? y + 1 : Math.max(start + 1, Math.floor(((y + 1) / rows) * length));
    let text = "";
    let cells: TerminalMinimapCell[] = [];

    for (let lineIndex = start; lineIndex < end; lineIndex += 1) {
      const line = buffer.getLine(lineIndex);
      if (!line) continue;
      const lineText = line.translateToString(true);
      if (!text && lineText) {
        text = lineText;
        const maxCells = Math.min(line.length, cols);
        cells = [];
        for (let x = 0; x < maxCells; x += 1) {
          const cell = line.getCell(x, nullCell);
          if (!cell || cell.getWidth() === 0 || !cell.getChars().trim() || cell.isInvisible()) continue;
          cells.push({
            x,
            width: Math.max(1, cell.getWidth()),
            fg: colorForCell(cell, "fg", theme),
            bg: cell.isBgDefault() ? undefined : colorForCell(cell, "bg", theme),
          });
        }
      }
    }
    lines.push(text);
    cellRows.push(cells);
  }

  return sampleLineDensities(lines, maxSamples, cols).map((sample, index) => ({
    ...sample,
    cells: cellRows[index],
  }));
}

function colorForCell(cell: IBufferCell, target: "fg" | "bg", theme: TerminalTheme): string {
  const color = target === "fg" ? cell.getFgColor() : cell.getBgColor();
  const isDefault = target === "fg" ? cell.isFgDefault() : cell.isBgDefault();
  const isRgb = target === "fg" ? cell.isFgRGB() : cell.isBgRGB();
  const isPalette = target === "fg" ? cell.isFgPalette() : cell.isBgPalette();

  if (isDefault) return target === "fg" ? theme.foreground : theme.background;
  if (isRgb) return `#${color.toString(16).padStart(6, "0")}`;
  if (isPalette) return ansiPaletteColor(color, theme);
  return target === "fg" ? theme.foreground : theme.background;
}

function ansiPaletteColor(index: number, theme: TerminalTheme): string {
  const basic = [
    theme.black, theme.red, theme.green, theme.yellow,
    theme.blue, theme.magenta, theme.cyan, theme.white,
    theme.brightBlack, theme.brightRed, theme.brightGreen, theme.brightYellow,
    theme.brightBlue, theme.brightMagenta, theme.brightCyan, theme.brightWhite,
  ];
  if (index < basic.length) return basic[index];
  if (index >= 16 && index <= 231) {
    const n = index - 16;
    const r = Math.floor(n / 36);
    const g = Math.floor((n % 36) / 6);
    const b = n % 6;
    return rgbHex(r === 0 ? 0 : 55 + r * 40, g === 0 ? 0 : 55 + g * 40, b === 0 ? 0 : 55 + b * 40);
  }
  if (index >= 232 && index <= 255) {
    const v = 8 + (index - 232) * 10;
    return rgbHex(v, v, v);
  }
  return theme.foreground;
}

function rgbHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0")).join("")}`;
}

function scrollMinimapToRatio(entry: CacheEntry, ratio: number) {
  const buffer = entry.terminal.buffer.active;
  const delta = scrollDeltaForRatio(ratio, buffer.length, entry.terminal.rows, buffer.viewportY);
  entry.terminal.scrollLines(delta);
  scheduleMinimapNotify(entry, false);
}

function searchDecorations() {
  const css = getComputedStyle(document.documentElement);
  const accent = css.getPropertyValue("--t-accent").trim() || "#6366f1";
  return {
    matchBackground: accent + "55",
    matchBorder: accent,
    matchOverviewRuler: accent,
    activeMatchBackground: accent,
    activeMatchBorder: accent,
    activeMatchColorOverviewRuler: accent,
  };
}

function isRegexValid(pattern: string): boolean {
  try { new RegExp(pattern); return true; } catch { return false; }
}

function runSearch(entry: CacheEntry, direction: "next" | "prev", incremental: boolean) {
  const s = entry.search.snapshot;
  if (!s.query) {
    entry.searchAddon.clearDecorations();
    entry.search.snapshot = { ...s, resultIndex: -1, resultCount: 0, invalidRegex: false };
    notifySearch(entry);
    return;
  }
  if (s.regex && !isRegexValid(s.query)) {
    entry.searchAddon.clearDecorations();
    entry.search.snapshot = { ...s, resultIndex: -1, resultCount: 0, invalidRegex: true };
    notifySearch(entry);
    return;
  }
  if (s.invalidRegex) {
    entry.search.snapshot = { ...s, invalidRegex: false };
  }
  const opts: ISearchOptions = {
    regex: s.regex,
    caseSensitive: s.caseSensitive,
    wholeWord: s.wholeWord,
    incremental,
    decorations: searchDecorations(),
  };
  if (direction === "next") entry.searchAddon.findNext(s.query, opts);
  else entry.searchAddon.findPrevious(s.query, opts);
}

export interface TerminalSearchController {
  subscribe: (fn: () => void) => () => void;
  getSnapshot: () => TerminalSearchSnapshot;
  open: () => void;
  close: () => void;
  setQuery: (q: string) => void;
  next: () => void;
  prev: () => void;
  toggleCaseSensitive: () => void;
  toggleWholeWord: () => void;
  toggleRegex: () => void;
}

/** Live terminal dimensions, so request_pty starts at the real window size
 * (screen/tmux pin their layout to the size at creation). */
export function getTerminalDims(sessionId: string): { cols: number; rows: number } | null {
  const entry = terminalCache.get(sessionId);
  if (!entry) return null;
  const { cols, rows } = entry.terminal;
  if (!cols || !rows) return null;
  return { cols, rows };
}

/** Re-fit a session's xterm to its current container (call on viewport/keyboard resize).
 *  Fast-path complement to the per-container ResizeObserver: fires immediately on the
 *  caller's frame rather than after the observer's debounce, for snappier keyboard reflow. */
export function refitSession(sessionId: string): void {
  fitSession(sessionId, fitOrDefer);
}

/** Freeze a session's grid size across a viewport resize (e.g. the keyboard closing under a long-press). */
export function holdSessionFit(sessionId: string, held: boolean): void {
  fitSession(sessionId, (entry) => holdTerminalFit(entry, held));
}

function fitSession(sessionId: string, fit: (entry: CachedTerminal) => void): void {
  const entry = anyTerminal(sessionId);
  if (!entry) return;
  try { fit(entry); } catch { /* container not laid out yet */ }
}

/** Programmatically send input to a session's PTY (used by the mobile extra-keys row).
 *  Mirrors the onData path: honors the multiplayer input gate, respects connected state,
 *  records history, encodes + sends. Does not replicate the split-pane broadcast branch
 *  (mobile sends to the active session only). */
/** Whether typed input would reach the session now: connected, and not held by a multiplayer gate. */
export function sessionAcceptsInput(sessionId: string): boolean {
  const relayed = relayedTerminals.get(sessionId);
  if (relayed) return relayed.acceptsInput();
  const entry = terminalCache.get(sessionId);
  if (!entry) return false;
  if (entry.inputGateRef.current && !entry.inputGateRef.current()) return false;
  return entry.connectedRef.current;
}

function feedHistory(sessionId: string, probe: EchoProbe, kind: "addInput" | "addShellMark", data: string): void {
  const sess = useSessionStore.getState().sessions.find((s) => s.id === sessionId);
  if (sess) useCommandHistoryStore.getState()[kind](sessionId, sess.connectionName, sess.connectionId, data, probe);
}

export function writeToSession(sessionId: string, data: string): void {
  if (!sessionAcceptsInput(sessionId)) return;
  const entry = terminalCache.get(sessionId);
  const relayed = relayedTerminals.get(sessionId);
  if (entry) {
    feedHistory(sessionId, entry.echoProbe, "addInput", data);
    sendSessionInput(sessionId, entry.sessionType, encodeTerminalInput(data, entry.encoding));
  } else relayed?.send(data);
  const term = (entry ?? relayed)?.terminal;
  // Bypasses xterm's onData, so its scrollOnUserInput never fires; a live selection stays put.
  if (term && !term.hasSelection() && term.element?.ownerDocument.getSelection()?.isCollapsed !== false) term.scrollToBottom();
}

/** Whether the session's xterm is in application-cursor-keys mode (DECCKM).
 *  Arrows must send ESC O x instead of ESC [ x when set. */
export function getAppCursorMode(sessionId: string): boolean {
  const entry = anyTerminal(sessionId);
  return entry?.terminal.modes.applicationCursorKeysMode ?? false;
}

export interface TerminalApi {
  scrollLines(delta: number): void;
  cols(): number;
  rows(): number;
  /** Absolute buffer line at the top of the viewport. */
  viewportTop(): number;
  /** The live `.xterm-screen` element (for cell-metric measurement), or null. */
  screenEl(): HTMLElement | null;
  bufferLength(): number;
  line(i: number): IBufferLine | undefined;
  font(): { family: string; size: number };
  scrollToLine(line: number): void;
  scrollToBottom(): void;
  mouseMode(): boolean;
  /** Full-screen apps (vim, less, htop, tmux) run in the alternate buffer, which has no scrollback. */
  alternateScreen(): boolean;
  paste(text: string): void;
}

/** Give the keyboard back to a session's terminal — after an inline rename, a
 * modal, anything that borrowed focus. No-op when nothing is cached. */
export function focusSession(sessionId: string): void {
  anyTerminal(sessionId)?.terminal.focus();
}

/** Narrow facade over a cached terminal for the mobile gesture layer. Null when no
 *  terminal is cached for the session yet. */
export function getTerminalApi(sessionId: string): TerminalApi | null {
  const entry = anyTerminal(sessionId);
  if (!entry) return null;
  const term = entry.terminal;
  return {
    scrollLines: (delta) => term.scrollLines(delta),
    cols: () => term.cols,
    rows: () => term.rows,
    viewportTop: () => term.buffer.active.viewportY,
    screenEl: () => term.element?.querySelector<HTMLElement>(".xterm-screen") ?? null,
    bufferLength: () => term.buffer.active.length,
    line: (i) => term.buffer.active.getLine(i),
    font: () => ({ family: term.options.fontFamily ?? "monospace", size: term.options.fontSize ?? 14 }),
    scrollToLine: (line) => term.scrollToLine(line),
    scrollToBottom: () => term.scrollToBottom(),
    mouseMode: () => term.modes.mouseTrackingMode !== "none",
    alternateScreen: () => term.buffer.active.type === "alternate",
    paste: (text) => term.paste(text),
  };
}

/**
 * Snapshot of the last `maxLines` buffer lines of a session as text (trailing
 * blank lines trimmed). "" when no terminal is cached. Backs the gated
 * `terminal:read` plugin verb. Reads the xterm buffer directly — no Rust.
 */
export function readTerminalSnapshot(sessionId: string, maxLines = 200): string {
  const entry = terminalCache.get(sessionId);
  if (!entry) return "";
  const buffer = entry.terminal.buffer.active;
  let end = buffer.length;
  while (end > 0 && !buffer.getLine(end - 1)?.translateToString(true)) {
    end -= 1;
  }
  const start = Math.max(0, end - maxLines);
  const lines: string[] = [];
  for (let i = start; i < end; i += 1) {
    lines.push(buffer.getLine(i)?.translateToString(true) ?? "");
  }
  return lines.join("\n");
}

const serializers = new WeakMap<Terminal, SerializeAddon>();
// Keeps one snapshot frame far below the server's 16 MiB WebSocket frame limit.
export const SNAPSHOT_SCROLLBACK_LINES = 1_000;

/** The session's screen, recent scrollback and modes as escape sequences that redraw it, or null when no terminal is cached. */
export async function serializeTerminal(sessionId: string): Promise<string | null> {
  const terminal = terminalCache.get(sessionId)?.terminal;
  if (!terminal) return null;
  // Output guests already received may still be queued in the parser.
  await new Promise<void>((resolve) => terminal.write("", resolve));
  let addon = serializers.get(terminal);
  if (!addon) {
    addon = new SerializeAddon();
    terminal.loadAddon(addon);
    serializers.set(terminal, addon);
  }
  return addon.serialize({ scrollback: SNAPSHOT_SCROLLBACK_LINES });
}

/**
 * The session's current selection as text, or "" when nothing is selected or
 * no terminal is cached. Backs the gated `terminal:read` plugin verb.
 */
export function readTerminalSelection(sessionId: string): string {
  const entry = terminalCache.get(sessionId);
  return entry ? selectionOf(entry) : "";
}

/** Wipes the screen and scrollback locally; the running program is not told. */
export function clearTerminal(sessionId: string): void {
  anyTerminal(sessionId)?.terminal.clear();
}

/** "Password" as sudo, su, ssh and login ask for it in the languages they are translated to. */
const PASSWORD_WORD = new RegExp(
  "password|passphrase|passwort|passord|kennwort|mot de passe|contraseña|senha|palavra-passe|parola|şifre|парол|heslo|hasło"
  + "|wachtwoord|lösenord|adgangskode|salasana|jelsz|密码|密碼|口令|パスワード|암호|비밀번호", "iu");
/** Questions for something else, which may still contain the word: `Username for 'https://passwords.example.com': `. */
const OTHER_QUESTION = /^\s*username\b|\blogin\s*:\s*$|\by\/n\b/i;

/** Whether the cursor follows a question for a password. The colon alone proves nothing: git's pager shows one, and
 *  so does a question for the username. False in full-screen programs. */
export function cursorAtPasswordPrompt(sessionId: string): boolean {
  const buffer = terminalCache.get(sessionId)?.terminal.buffer.active;
  if (buffer?.type !== "normal") return false;
  let row = buffer.baseY + buffer.cursorY;
  let line = buffer.getLine(row)?.translateToString(false, 0, buffer.cursorX) ?? "";
  while (buffer.getLine(row)?.isWrapped) line = (buffer.getLine(--row)?.translateToString() ?? "") + line;
  return /[:：]\s*$/.test(line) && PASSWORD_WORD.test(line) && !OTHER_QUESTION.test(line);
}

export function selectAllTerminal(sessionId: string): void {
  anyTerminal(sessionId)?.terminal.selectAll();
}

const TERMINAL_ACTION_SHORTCUTS: readonly SessionShortcut[] = [
  ["terminal-clear", clearTerminal],
  ["terminal-select-all", selectAllTerminal],
  ["insert-password", openPasswordPicker],
];

export function handleTerminalActionShortcut(e: KeyboardEvent, sessionId: string | null): boolean {
  return runSessionShortcut(TERMINAL_ACTION_SHORTCUTS, e, sessionId);
}

/** App chords honoured whether or not a terminal has focus; true when one matched. */
export function handleAppShortcut(e: KeyboardEvent, sessionId: string | null, terminalId = sessionId): boolean {
  return handleNewWindowShortcut(e) || handleLocalTerminalShortcut(e) || handleDuplicateShortcut(e, sessionId) || handleTerminalActionShortcut(e, terminalId);
}

function selectionOf(entry: CacheEntry): string {
  return entry.clip?.selectionText() ?? entry.terminal.getSelection();
}

/** Test seam: replace the module-private terminal cache. Do not use in app code. */
/** The session's prompts and commands, oldest first, as reported by OSC 133. Empty
 *  for shells that send no marks. */
export function getCommandRegions(sessionId: string): CommandRegion[] {
  return terminalCache.get(sessionId)?.commands.regions() ?? [];
}

export function onFirstHost(sessionId: string): boolean {
  return terminalCache.get(sessionId)?.commands.onFirstHost() ?? false;
}

export function isTerminalShown(sessionId: string): boolean {
  const entry = terminalCache.get(sessionId);
  return !!entry && !entry.hidden;
}

export function __setTerminalCacheForTest(next: typeof terminalCache): void {
  terminalCache.clear();
  for (const [k, v] of next) terminalCache.set(k, v);
}

export function getTerminalSearchController(sessionId: string): TerminalSearchController | null {
  const entry = terminalCache.get(sessionId);
  if (!entry) return null;
  const sub = entry.search.subscribers;
  return {
    subscribe: (fn) => { sub.add(fn); return () => { sub.delete(fn); }; },
    getSnapshot: () => entry.search.snapshot,
    open: () => {
      const cur = entry.search.snapshot;
      const wasOpen = cur.open;
      // Only pre-fill from a single-line terminal selection on the first open.
      const selection = selectionOf(entry);
      const initialQuery =
        !wasOpen && selection && !selection.includes("\n") ? selection : cur.query;
      entry.search.snapshot = {
        ...cur,
        open: true,
        query: initialQuery,
        focusTick: cur.focusTick + 1,
      };
      notifySearch(entry);
      if (!wasOpen && initialQuery && initialQuery !== cur.query) runSearch(entry, "next", true);
    },
    close: () => {
      entry.searchAddon.clearDecorations();
      entry.search.snapshot = { ...entry.search.snapshot, open: false, resultIndex: -1, resultCount: 0, invalidRegex: false };
      notifySearch(entry);
      entry.terminal.focus();
    },
    setQuery: (q) => {
      entry.search.snapshot = { ...entry.search.snapshot, query: q };
      runSearch(entry, "next", true);
    },
    next: () => runSearch(entry, "next", false),
    prev: () => runSearch(entry, "prev", false),
    toggleCaseSensitive: () => {
      entry.search.snapshot = { ...entry.search.snapshot, caseSensitive: !entry.search.snapshot.caseSensitive };
      runSearch(entry, "next", true);
    },
    toggleWholeWord: () => {
      entry.search.snapshot = { ...entry.search.snapshot, wholeWord: !entry.search.snapshot.wholeWord };
      runSearch(entry, "next", true);
    },
    toggleRegex: () => {
      entry.search.snapshot = { ...entry.search.snapshot, regex: !entry.search.snapshot.regex };
      runSearch(entry, "next", true);
    },
  };
}

export function getTerminalMinimapController(sessionId: string): TerminalMinimapController | null {
  const entry = terminalCache.get(sessionId);
  if (!entry) return null;
  const subscribers = entry.minimap.subscribers;
  return {
    subscribe: (fn) => { subscribers.add(fn); return () => { subscribers.delete(fn); }; },
    getSnapshot: () => entry.minimap.snapshot,
    sample: (height) => sampleMinimap(entry, height),
    scrollToRatio: (ratio) => scrollMinimapToRatio(entry, ratio),
    focus: () => entry.terminal.focus(),
  };
}

/** Open the search widget for a given session (no-op if the session has no cached terminal yet). */
export function openTerminalSearch(sessionId: string): void {
  getTerminalSearchController(sessionId)?.open();
}

/**
 * Take a chord for the terminal canvas and return xterm's "skip this key" verdict.
 *
 * xterm returns early on a false verdict *without* calling its own cancel(), so
 * the event keeps propagating to useKeyboard's window listener. That listener
 * runs the Ctrl+F and Ctrl+G branches above its `isInput` guard — the canvas is
 * a textarea, so every other shortcut it owns is already unreachable from here —
 * and would run its copy of the shortcut on top of this one.
 */
export function claimChord(e: KeyboardEvent): false {
  e.preventDefault();
  e.stopPropagation();
  return false;
}

/** Ctrl+G / Shift+Ctrl+G — the search widget's find-next / find-previous chord. */
export function isTerminalSearchNavKey(e: KeyboardEvent): boolean {
  return primaryOnly(e) && !e.altKey && (e.key === "g" || e.key === "G");
}

/**
 * Move an open search widget to its next (or, with shift, previous) hit.
 *
 * Returns whether the chord was consumed. A closed widget consumes nothing:
 * Ctrl+G then still belongs to the shell as ^G, which is readline's `abort` and
 * the only way out of a Ctrl+R reverse-i-search (#208).
 */
export function handleTerminalSearchNav(sessionId: string, e: KeyboardEvent): boolean {
  const ctrl = getTerminalSearchController(sessionId);
  if (!ctrl?.getSnapshot().open) return false;
  // The chord is consumed for keyup/keypress too, but only keydown moves the hit.
  if (e.type === "keydown") {
    if (e.shiftKey) ctrl.prev();
    else ctrl.next();
  }
  return true;
}

// Never reset the scroll region or origin mode here: both home the cursor on the normal buffer.
export const TMUX_DISCONNECT_MODE_RESET =
  "\x1b[m\x1b(B\x1b[?7h\x1b[4l\x1b[?1l\x1b>\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1005l\x1b[?1006l\x1b[?2026l\x1b[?25h";
// tmux control mode can't always report these on reattach, so its sessions keep them.
export const FOCUS_AND_PASTE_RESET = "\x1b[?1004l\x1b[?2004l";
export const DISCONNECT_MODE_RESET = TMUX_DISCONNECT_MODE_RESET + FOCUS_AND_PASTE_RESET;
export const EXIT_ALTERNATE_SCREEN = "\x1b[?1049l";

useSessionStore.subscribe((state, prev) => {
  disposeClosedTerminals(terminalCache, state.sessions);

  // Local sessions ride the same transition as SSH: the terminal mounts while
  // the session is still "connecting", so treating it as connected before the
  // backend registered it sent resizes at a session id the backend answered
  // with "Session not found".
  for (const [id, entry] of terminalCache) {
    const session = state.sessions.find((s) => s.id === id);
    const nowConnected = session?.status === "connected";
    // A cut-off character or a dead TUI's modes must not carry into the reconnected shell.
    if (!nowConnected && prev.sessions.find((s) => s.id === id)?.status === "connected") {
      entry.outputDecoder.reset();
      const prefix = entry.terminal.buffer.active.type === "alternate" ? EXIT_ALTERNATE_SCREEN : "";
      entry.terminal.write(prefix + (entry.tmuxControl ? TMUX_DISCONNECT_MODE_RESET : DISCONNECT_MODE_RESET));
    }
    if (entry.sessionType === "serial") continue;
    if (nowConnected && !entry.connectedRef.current) {
      entry.connectedRef.current = true;
      entry.fitAddon.fit();
      sendResize(id, entry.sessionType, entry.terminal.cols, entry.terminal.rows);
    } else if (!nowConnected) {
      entry.connectedRef.current = false;
    }
  }
});

// ─── Hook ────────────────────────────────────────────────────────────────────

export function useTerminal({ sessionId, sessionType, onClosed, inputGate, encoding, onResize }: UseTerminalOptions) {
  // Keep the cached entry's callback refs current on every render
  useEffect(() => {
    const entry = terminalCache.get(sessionId);
    if (entry) {
      entry.inputGateRef.current = inputGate?.current;
      entry.onClosedRef.current = onClosed;
      entry.onResizeRef.current = onResize;
    }
  });

  const attach = useTerminalMount(
    (container): CacheEntry => {
      const existing = terminalCache.get(sessionId);

      // ── Reuse existing terminal ───────────────────────────────────────────
      if (existing) {
        existing.inputGateRef.current = inputGate?.current;
        existing.onClosedRef.current = onClosed;
        existing.onResizeRef.current = onResize;
        reattachTerminal(existing, container);
        return existing;
      }

      // ── Create new terminal ───────────────────────────────────────────────
      const activeTheme = useThemeStore.getState().getActiveTheme();
      const term = new Terminal({
        ...terminalOptionsFor(activeTheme),
        altClickMovesCursor: false,
        overviewRuler: { width: 4 },
        // Some remote prompts/programs (e.g. sudo password entry) don't
        // support bracketed paste and echo the \x1b[200~/201~ markers back
        // literally, corrupting the buffer. Let users opt out entirely.
        ignoreBracketedPasteMode: getToggle("ignore-bracketed-paste"),
      });

      const fitAddon = new PaneFitAddon();
      term.loadAddon(fitAddon);

      const searchAddon = new SearchAddon();
      term.loadAddon(searchAddon);

      let linkTooltip: HTMLDivElement | null = null;
      // The link under the cursor, mirrored out of the hover callbacks so the
      // alt+click capture below knows whether the click lands on one.
      let hoveredLink: string | null = null;
      const hideLinkTooltip = () => {
        hoveredLink = null;
        linkTooltip?.remove();
        linkTooltip = null;
      };
      const showLinkTooltip = (event: MouseEvent, uri: string) => {
        if (!isHttpUrl(uri)) return;
        hoveredLink = uri;
        if (!linkTooltip) {
          const doc = (event.target as Element | null)?.ownerDocument ?? document;
          linkTooltip = doc.createElement("div");
          linkTooltip.className = "xterm-hover";
          Object.assign(linkTooltip.style, {
            position: "fixed",
            zIndex: "10000",
            pointerEvents: "none",
            padding: "4px 8px",
            borderRadius: "6px",
            background: "var(--t-bg-card)",
            border: "1px solid var(--t-border)",
            color: "var(--t-text-primary)",
            fontFamily: terminalFontStack(activeTheme.terminalFontFamily),
            fontSize: "12px",
            boxShadow: "0 8px 24px rgba(0, 0, 0, 0.28)",
            opacity: "0",
            transform: "translateY(4px)",
            transition: "opacity 150ms ease-out, transform 150ms ease-out",
            willChange: "opacity, transform",
            whiteSpace: "nowrap",
          });
          doc.body.appendChild(linkTooltip);
          const tooltip = linkTooltip;
          requestAnimationFrame(() => {
            if (linkTooltip !== tooltip) return;
            tooltip.style.opacity = "1";
            tooltip.style.transform = "translateY(0)";
          });
        }
        linkTooltip.textContent = i18n.t("terminal.xterm.linkTooltip");
        linkTooltip.style.left = `${event.clientX + 12}px`;
        linkTooltip.style.top = `${event.clientY + 12}px`;
      };

      term.registerLinkProvider(createWrappedLinkProvider(term, openTerminalLink, {
        hover: showLinkTooltip,
        leave: hideLinkTooltip,
      }));

      // xterm always registers its own OSC 8 provider, which outranks the addon
      // above on hyperlinked text. Without a handler it falls back to xterm's
      // default: a confirm() that Tauri turns async (so its Promise always reads
      // truthy) followed by a window.open() the webview refuses — the click was
      // swallowed and nothing opened. Route it through the same policy instead.
      term.options.linkHandler = {
        activate: openTerminalLink,
        hover: showLinkTooltip,
        leave: hideLinkTooltip,
      };

      // Build the cache entry first so closures below can reference it
      const entry: CacheEntry = {
        terminal: term,
        fitAddon,
        searchAddon,
        search: { snapshot: { ...EMPTY_SNAPSHOT }, subscribers: new Set() },
        minimap: {
          snapshot: { bufferLength: 0, viewportY: 0, baseY: 0, rows: term.rows, cols: term.cols, version: 0, contentVersion: 0 },
          subscribers: new Set(),
          frame: null,
          contentDirty: true,
        },
        commands: createCommandTracker({
          mark: (line) => {
            const buf = term.buffer.active;
            if (buf.type !== "normal") return null;
            return term.registerMarker(line === undefined ? 0 : line - buf.baseY - buf.cursorY) ?? null;
          },
          col: () => term.buffer.active.cursorX,
          now: Date.now,
        }),
        highlighter: null,
        echoProbe: terminalEchoProbe(term),
        sessionType,
        // Serial is live the moment its port opens (the store marks it
        // connected before the terminal mounts); ssh and local flip in the
        // store subscription above, once the backend owns the session.
        connectedRef: { current: sessionType === "serial" },
        encoding,
        outputDecoder: createOutputDecoder(encoding),
        tmuxControl: false,
        clip: null,
        inputGateRef: { current: inputGate?.current },
        onClosedRef: { current: onClosed },
        onResizeRef: { current: onResize },
        dispose: () => {}, // filled in below
      };
      terminalCache.set(sessionId, entry);
      notifyMinimap(entry);

      const searchResultsDispose = searchAddon.onDidChangeResults(({ resultIndex, resultCount }) => {
        entry.search.snapshot = { ...entry.search.snapshot, resultIndex, resultCount };
        notifySearch(entry);
      });

      const scrollDispose = term.onScroll(() => {
        scheduleMinimapNotify(entry, false);
        notifyScrollListeners();
      });
      const bufferChangeDispose = term.buffer.onBufferChange(() => scheduleMinimapNotify(entry, true));

      // Intercept app shortcuts before xterm processes them
      term.attachCustomKeyEventHandler((e: KeyboardEvent) => {
        if (isStrayEscape(e)) return false;
        const layout = activeSplitForSession(sessionId);
        if (layout && primaryOnly(e) && e.shiftKey && e.key === "Enter") {
          if (e.type === "keydown") {
            const activePaneId = layout.activePaneId;
            if (activePaneId) layout.setMaximized(layout.maximizedPaneId === activePaneId ? null : activePaneId);
          }
          return false;
        }
        if (layout && primaryOnly(e) && e.shiftKey && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
          if (e.type === "keydown") {
            const direction = e.key === "ArrowLeft" ? "left" : e.key === "ArrowRight" ? "right" : e.key === "ArrowUp" ? "up" : "down";
            focusPaneInDirection(direction, sessionId);
          }
          return false;
        }
        if (matchOmniInTerminal(e)) {
          if (e.type === "keydown") useUIStore.getState().setOmniOpen(true);
          return claimChord(e);
        }
        const clipResult = entry.clip?.handleKeyEvent(e);
        if (clipResult != null) return clipResult;
        if (matchShortcut("terminal-search", e)) {
          if (e.type === "keydown") getTerminalSearchController(sessionId)?.open();
          return claimChord(e);
        }
        // Returning false makes xterm skip the key entirely — correct while the
        // search widget owns Ctrl+G, wrong once it is closed, when the shell needs
        // ^G. xterm marks ctrl+letter cancel:true and calls preventDefault itself,
        // so the webview's native find-next stays suppressed on the pass-through.
        // This pane owns its own widget; useKeyboard keys off activeSessionId.
        if (isTerminalSearchNavKey(e)) {
          if (!handleTerminalSearchNav(sessionId, e)) return true;
          return claimChord(e);
        }
        const panelSection = matchPanelShortcut(e);
        if (panelSection) {
          if (e.type === "keydown") useUIStore.getState().toggleRightPanel(panelSection);
          return false;
        }
        // xterm cancels Ctrl+Tab and stops it from reaching useKeyboard's window
        // listener, so tab chords are claimed here before that happens. An
        // unchanged Ctrl+W is left to the shell on Windows and Linux.
        if (claimTerminalTabChord(e, sessionId)) return claimChord(e);
        if (handleAppShortcut(e, sessionId)) return false;
        return true;
      });

      // Route input to the PTY, fanning out to every pane (each in its own encoding) under split-pane
      // broadcast. Shared by typed input and synthesized alt-screen scroll arrows.
      const routeInput = (data: string) => {
        if (broadcastActiveForSession(sessionId)) {
          for (const target of broadcastTargets(sessionId)) {
            sendSessionInput(target.id, target.type as TerminalTransport, encodeTerminalInput(data, target.encoding));
          }
          return;
        }
        sendSessionInput(sessionId, sessionType, encodeTerminalInput(data, encoding));
      };

      // Alternate-screen scroll: full-screen apps (nano/less/vim) run in the
      // alternate buffer, where xterm has no scrollback to move — so a wheel or
      // touchpad scroll would otherwise do nothing (#50). Translate it into Up/Down
      // arrow presses, unless the app is tracking the mouse itself (e.g. vim
      // `set mouse=a`), in which case xterm forwards the wheel as mouse events.
      let wheelCarry = 0;
      term.attachCustomWheelEventHandler((e: WheelEvent) => {
        if (term.buffer.active.type !== "alternate") return true;
        if (term.modes.mouseTrackingMode !== "none") return true;
        // We own this event now: stop the page/ancestor from also scrolling, and
        // return false so xterm skips its own (sub-pixel-dampened) translation.
        e.preventDefault();
        if (inputGate && !inputGate.current?.()) return false;
        if (!entry.connectedRef.current) return false;

        const screen = term.element?.querySelector<HTMLElement>(".xterm-screen");
        const cellHeight = screen && term.rows ? screen.clientHeight / term.rows : 0;
        const { rows, carry } = wheelToRows({
          deltaY: e.deltaY,
          deltaMode: e.deltaMode,
          cellHeight,
          viewportRows: term.rows,
          carry: wheelCarry,
          maxRows: term.rows, // one page per event caps runaway flings
        });
        wheelCarry = carry;
        if (rows !== 0) {
          const seq = keyToBytes(rows < 0 ? "Up" : "Down", {
            ctrl: false,
            alt: false,
            appCursor: term.modes.applicationCursorKeysMode,
          }).repeat(Math.abs(rows));
          routeInput(seq);
        }
        return false;
      });

      term.open(container);

      // While a TUI holds the mouse, xterm only keeps a click for itself when
      // Shift is down (Alt on macOS) — so on Windows/Linux our alt+click was
      // *both* reported to the app and matched locally, and an app that opens
      // URLs itself (Claude Code) opened a second copy. Claim alt+click over a
      // link before xterm's own listeners see it, and open it ourselves since
      // stopping propagation also stops xterm's link activation.
      if (term.element) {
        const claimAltClickOnLink = (e: MouseEvent) => {
          if (e.button !== 0 || !e.altKey || !hoveredLink) return;
          if (term.modes.mouseTrackingMode === "none") return;
          e.stopPropagation();
          if (e.type === "mouseup") openTerminalLink(e, hoveredLink);
        };
        for (const type of ["mousedown", "mouseup", "click"] as const) {
          term.element.addEventListener(type, claimAltClickOnLink, true);
        }
      }

      // Android: stop xterm's hidden textarea from summoning the WebView's own (broken) IME —
      // a native overlay owns the soft keyboard instead (see services/androidKeyboard.ts, #34).
      void getPlatform().then((os) => {
        if (os !== "android") return;
        const ta = term.element?.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea");
        if (!ta) return;
        // Keep xterm's textarea from ever becoming a live IME target: inputmode=none stops it
        // summoning the WebView's own (broken) keyboard, readOnly stops Chromium binding an
        // editable InputConnection to it. The native overlay is the sole editor; input is fed
        // back via window.__voltiusTermInput (see services/androidKeyboard.ts, #34).
        ta.readOnly = true;
        ta.setAttribute("inputmode", "none");
        ta.setAttribute("autocorrect", "off");
        ta.setAttribute("autocapitalize", "off");
        ta.setAttribute("autocomplete", "off");
        ta.spellcheck = false;
      });

      claimWebglRenderer(term);

      // OSC 7 — shell-reported cwd (file://host/path). Used by the right-panel
      // SFTP tab's "follow cwd" feature. Silently no-ops for shells that don't
      // emit it.
      const oscCwdDispose = term.parser.registerOscHandler(7, (data) => {
        try {
          if (!data.startsWith("file://")) return false;
          // Manual parse — URL constructor mangles Windows backslashes and
          // throws on unencoded characters that cmd's $P happily includes.
          const rest = data.slice("file://".length);
          const slashIdx = rest.indexOf("/");
          if (slashIdx === -1) return true;
          const host = rest.slice(0, slashIdx);
          entry.commands.hostReported(host);
          const raw = rest.slice(slashIdx);
          let path: string;
          try { path = decodeURIComponent(raw); } catch { path = raw; }
          // Windows drive paths arrive as `/C:\Users\foo` (from cmd's $P) —
          // strip the leading slash, normalize backslashes for display.
          if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1);
          path = path.replace(/\\/g, "/");
          // WSL sessions emit host=wsl.localhost with the distro embedded as
          // the first path segment. Convert to a UNC path that Windows' fs
          // API can actually read (`\\wsl.localhost\<distro>\…`).
          if (host === "wsl.localhost" || host === "wsl$") {
            path = `//${host}${path}`;
          }
          if (path) useTerminalCwdStore.getState().setCwd(sessionId, path);
        } catch { /* malformed OSC 7 payload */ }
        return true;
      });

      const oscMarkDispose = term.parser.registerOscHandler(133, (data) => {
        entry.commands.handle(data);
        feedHistory(sessionId, entry.echoProbe, "addShellMark", data);
        return true;
      });

      entry.highlighter = attachKeywordHighlighter({
        term,
        spans: (top, bottom, bufferEnd) => entry.commands.outputSpans(top, bottom, bufferEnd),
        isVisible: () => !entry.hidden,
      });

      // Erase in Display disposes the markers on the lines it wipes, so both mark holders hear of it first.
      const eraseDispose = term.parser.registerCsiHandler({ final: "J" }, (params) => {
        const buf = term.buffer.active;
        if (buf.type !== "normal") return false;
        const mode = Number(params[0] ?? 0);
        const cursor = buf.baseY + buf.cursorY;
        entry.commands.erased(mode === 3 ? buf.cursorY : cursor);
        entry.highlighter?.erasing(...eraseRange(mode, buf.baseY, cursor));
        return false;
      });

      const onDataDispose = term.onData((data) => {
        // ConPTY keeps a new shell blank until its queries are answered, often before the tab counts as connected.
        if (!entry.connectedRef.current && sessionType === "local" && QUERY_ANSWER.test(data)) {
          sendSessionInput(sessionId, sessionType, encodeTerminalInput(data, encoding));
          return;
        }
        if (inputGate && !inputGate.current?.()) return;
        if (!entry.connectedRef.current) return;

        // Mobile extra-keys row: apply a latched virtual Ctrl/Alt to this typed char
        // (e.g. latch Ctrl, type "c" → Ctrl-C). Inert on desktop (latch never armed).
        const latched = consumeLatchForChar(data);
        if (latched !== null) data = latched;

        feedHistory(sessionId, entry.echoProbe, "addInput", data);
        routeInput(data);
      });

      let queryGuard: IDisposable | null = null;
      const unlistenPromises: Promise<UnlistenFn>[] = [];
      const writeOutput = (data: Uint8Array, flow?: OutputFlow) => {
        const text = entry.outputDecoder.decode(data);
        flow?.written(text.length);
        term.write(text, () => {
          flow?.processed(text.length);
          scheduleMinimapNotify(entry, true);
        });
      };

      // A telnet session's output is gated like a local shell's, on the same kind of stream.
      if (sessionType === "local" || sessionType === "telnet") {
        const gatedListeners = [
          onLocalOutput(sessionId, writeOutput),
          onLocalClosed(sessionId, (cleanExit) => {
            term.write(closedBanner("terminal.xterm.sessionClosed"));
            entry.onClosedRef.current?.(cleanExit);
          }),
        ];
        unlistenPromises.push(...gatedListeners);
        if (sessionType === "local") {
          unlistenPromises.push(
            onLocalStartupSkipped(sessionId, () => {
              appToast("info", i18n.t("common.toast.localStartupSkipped"));
            }),
          );
        }
        // The backend holds the shell's (or telnet server's) banner and first prompt until this ack.
        void Promise.all(gatedListeners)
          .then(() => localReady(sessionId))
          .catch((err) => log.debug(`${sessionType} session ${sessionId} readiness ack failed`, err));
      } else if (sessionType === "serial") {
        unlistenPromises.push(
          onSerialOutput(sessionId, writeOutput),
        );
        unlistenPromises.push(
          onSerialClosed(sessionId, () => {
            term.write(closedBanner("terminal.xterm.serialClosed"));
            entry.onClosedRef.current?.(false);
          }),
        );
      } else {
        const sshFlow = createOutputFlow((paused) => {
          sshSetOutputPaused(sessionId, paused).catch(() => {});
        });
        unlistenPromises.push(
          onSshOutput(sessionId, (data) => {
            writeOutput(data, sshFlow);
            noteRestoreOutput(sessionId);
          }),
        );
        unlistenPromises.push(
          onSshClosed(sessionId, (remoteExit) => {
            entry.onClosedRef.current?.(remoteExit);
          }),
        );
        // Persistent sessions (tmux/screen) hide the shell's OSC 7 from the
        // terminal, so the backend polls the multiplexer for the cwd instead.
        unlistenPromises.push(
          onSshCwd(sessionId, (cwd) => {
            if (cwd) useTerminalCwdStore.getState().setCwd(sessionId, cwd);
          }),
        );
        unlistenPromises.push(
          onSshMuxMode(sessionId, (mode) => {
            if (entry.tmuxControl && !mode.control) term.write(FOCUS_AND_PASTE_RESET);
            entry.tmuxControl = mode.control;
            if (!mode.control) {
              queryGuard?.dispose();
              queryGuard = null;
            } else if (!queryGuard) queryGuard = suppressTerminalQueries(term);
            const session = useSessionStore.getState().sessions.find((s) => s.id === sessionId);
            if (isPlainSsh(session)) tmuxOnConnect(sessionId, session.connectionId, session.connectionName, mode);
          }),
        );
      }

      const onResizeDispose = term.onResize(({ cols, rows }) => {
        entry.onResizeRef.current?.(cols, rows);
        scheduleMinimapNotify(entry, true);
        if (!entry.connectedRef.current) return;
        sendResize(sessionId, sessionType, cols, rows);
      });

      fitAddon.fit();

      // Full teardown — only called when the session is deleted from the store
      entry.dispose = () => {
        onDataDispose.dispose();
        onResizeDispose.dispose();
        oscCwdDispose.dispose();
        oscMarkDispose.dispose();
        forgetSession(sessionId);
        eraseDispose.dispose();
        searchResultsDispose.dispose();
        scrollDispose.dispose();
        bufferChangeDispose.dispose();
        if (entry.minimap.frame !== null) cancelAnimationFrame(entry.minimap.frame);
        entry.search.subscribers.clear();
        entry.minimap.subscribers.clear();
        hideLinkTooltip();
        Promise.all(unlistenPromises).then((fns) => fns.forEach((fn) => fn()));
        queryGuard?.dispose();
        entry.highlighter?.dispose();
        term.dispose();
      };

      return entry;
    },
    { osc52: true, pasteImage: sessionType === "ssh" ? () => pasteClipboardImage(sessionId) : undefined },
    [sessionId, sessionType, encoding],
  );

  // Live bracketed-paste toggle updates
  useEffect(() => {
    return useToggleSettingsStore.subscribe(() => {
      const entry = terminalCache.get(sessionId);
      if (!entry) return;
      entry.terminal.options.ignoreBracketedPasteMode = getToggle("ignore-bracketed-paste");
    });
  }, [sessionId]);

  // Live theme updates
  useEffect(() => {
    return subscribeTerminalTheme(() => {
      const entry = terminalCache.get(sessionId);
      return { term: entry?.terminal, fit: entry?.fitAddon };
    });
  }, [sessionId]);

  useEffect(() => {
    if (sessionType !== "ssh") return;
    let last = JSON.stringify(currentTerminalColors());
    return useThemeStore.subscribe(() => {
      const colors = currentTerminalColors();
      const next = JSON.stringify(colors);
      if (!colors || next === last) return;
      last = next;
      sshSetTerminalColors(sessionId, colors).catch(() => {});
    });
  }, [sessionId, sessionType]);

  // Live cursor style/blink updates
  useEffect(() => {
    return subscribeTerminalCursor(() => terminalCache.get(sessionId)?.terminal);
  }, [sessionId]);

  // Live theme preview
  useEffect(() => {
    const handler = (e: Event) => {
      const entry = terminalCache.get(sessionId);
      if (!entry) return;
      const { terminal: term, fitAddon } = entry;
      applyTerminalTheme(term, fitAddon, (e as CustomEvent).detail);
    };
    window.addEventListener("theme-preview", handler);
    return () => window.removeEventListener("theme-preview", handler);
  }, [sessionId]);

  const activate = useCallback(() => {
    const entry = terminalCache.get(sessionId);
    if (entry) activateTerminal(entry);
  }, [sessionId]);

  const fit = useCallback(() => {
    const entry = terminalCache.get(sessionId);
    if (!entry) return;
    const { terminal: term, fitAddon } = entry;
    fitAddon.fit();
    // Force-send current dimensions — xterm suppresses onResize when cols/rows
    // haven't changed, which causes the PTY to stay at its initial 80x24 when
    // the session becomes active after connecting.
    if (!entry.connectedRef.current) return;
    sendResize(sessionId, sessionType, term.cols, term.rows);
  }, [sessionId, sessionType]);

  const setVisible = useCallback((visible: boolean) => {
    const entry = terminalCache.get(sessionId);
    if (!entry) return;
    setTerminalVisible(entry, visible);
    if (visible) entry.highlighter?.refresh();
  }, [sessionId]);

  return { attach, activate, fit, setVisible };
}
