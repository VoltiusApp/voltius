import type { ITerminalOptions, Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import type { AppTheme } from "@/themes/types";
import { terminalFontStack } from "@/utils/fontStack";
import { cursorStyleSetting, useTerminalSettingsStore } from "@/stores/terminalSettingsStore";
import { getToggle, useToggleSettingsStore } from "@/stores/toggleSettingsStore";
import { useThemeStore } from "@/stores/themeStore";
import { useUIStore } from "@/stores/uiStore";
import { onEffectiveChange } from "@/services/policy/effectiveCore";
import { webglTerminals } from "@/utils/webglAddon";

export const MIN_TERMINAL_LINE_HEIGHT = 1;
export const MAX_TERMINAL_LINE_HEIGHT = 2;
export const DEFAULT_TERMINAL_LINE_HEIGHT = 1;

/** A half-typed number input yields 0 or NaN; xterm turns that into zero-height
 *  rows and an unusable grid, so no raw value reaches `options.lineHeight`. */
export function clampTerminalLineHeight(value: number | undefined | null): number {
  if (value == null || !Number.isFinite(value)) return DEFAULT_TERMINAL_LINE_HEIGHT;
  return Math.max(MIN_TERMINAL_LINE_HEIGHT, Math.min(MAX_TERMINAL_LINE_HEIGHT, value));
}

export function terminalOptionsFor(theme: AppTheme): ITerminalOptions {
  return {
    // macOS has no Shift bypass for mouse-reporting apps; Alt+click is the only one.
    macOptionClickForcesSelection: true,
    cursorBlink: getToggle("cursor-blink"),
    cursorStyle: cursorStyleSetting.get(),
    fontSize: theme.terminalFontSize,
    lineHeight: clampTerminalLineHeight(theme.terminalLineHeight),
    fontFamily: terminalFontStack(theme.terminalFontFamily),
    scrollback: useTerminalSettingsStore.getState().scrollbackLines,
    theme: theme.terminal,
    allowProposedApi: true,
  };
}

const pendingFontRefresh = new Map<Terminal, { refit: () => void; isAlive: () => boolean }>();
const terminalRefitters = new WeakMap<Terminal, () => void>();
// Unbound when their font loaded; on the next bind fonts.check() already passes, so nothing else re-measures them.
const missedFontRefreshes = new WeakSet<Terminal>();

export const hasMissedFontRefresh = (term: Terminal): boolean => missedFontRefreshes.has(term);

export function setTerminalRefit(term: Terminal, refit: () => void): () => void {
  terminalRefitters.set(term, refit);
  return () => {
    if (terminalRefitters.get(term) === refit) terminalRefitters.delete(term);
  };
}

function isFontPending(fonts: FontFaceSet, spec: string): boolean {
  try {
    return !fonts.check?.(spec);
  } catch {
    // check() throws on a family that isn't valid CSS, such as an unquoted "3270 Nerd Font".
    return false;
  }
}

// Canvas/WebGL draws do not trigger lazy @font-face downloads on WebKit, and
// FontFaceSet.load() resolves without firing loadingdone in WebKitGTK (default text loads the latin subset).
export function loadTerminalFont(
  doc: Document | null | undefined,
  fontFamily: string | undefined,
  fontSize: number | undefined,
  onLoaded?: () => void,
): void {
  const fonts = doc?.fonts;
  if (!fonts?.load || !fontFamily) return;
  const size = fontSize ?? 14;
  const pending = ["", "bold "]
    .map((prefix) => `${prefix}${size}px ${fontFamily}`)
    .filter((spec) => isFontPending(fonts, spec));
  if (pending.length === 0) return;
  void Promise.all(pending.map((spec) => fonts.load(spec).catch(() => []))).then((results) => {
    if (results.some((faces) => faces.length > 0)) onLoaded?.();
  });
}

// A clear only resets the caller's glyph model, so every pooled atlas clears in one tick after the toggles:
// up to 14 re-rasters per load, and loadingdone also fires for each later unicode-range subset.
function flushFontRefresh(): void {
  const batch: [Terminal, () => void][] = [];
  for (const [term, { refit, isAlive }] of pendingFontRefresh) {
    if (!term.options?.fontFamily) continue;
    // A refitter means some binding holds the terminal now, even if the queued entry's is gone.
    if (isAlive() || terminalRefitters.has(term)) batch.push([term, refit]);
    else missedFontRefreshes.add(term);
  }
  pendingFontRefresh.clear();
  if (batch.length === 0) return;
  for (const [term] of batch) {
    missedFontRefreshes.delete(term);
    const family = term.options.fontFamily!;
    term.options.fontFamily = family === "monospace" ? "sans-serif" : "monospace";
    term.options.fontFamily = family;
  }
  for (const term of new Set([...batch.map(([term]) => term), ...webglTerminals()])) term.clearTextureAtlas?.();
  for (const [term, refit] of batch) (terminalRefitters.get(term) ?? refit)();
}

export function scheduleTerminalFontRefresh(
  term: Terminal,
  fallbackRefit: () => void,
  isAlive: () => boolean = () => !!term.element?.isConnected,
): void {
  if (pendingFontRefresh.size === 0) queueMicrotask(flushFontRefresh);
  if (!pendingFontRefresh.has(term)) pendingFontRefresh.set(term, { refit: fallbackRefit, isAlive });
}

/** Applies a theme to a live terminal, refitting only when cell metrics change. */
export function applyTerminalTheme(term: Terminal, fit: FitAddon | null | undefined, theme: AppTheme): void {
  term.options.theme = theme.terminal;
  const fontFamily = terminalFontStack(theme.terminalFontFamily);
  const lineHeight = clampTerminalLineHeight(theme.terminalLineHeight);
  const metricsChanged =
    term.options.fontFamily !== fontFamily ||
    term.options.fontSize !== theme.terminalFontSize ||
    term.options.lineHeight !== lineHeight;
  term.options.fontFamily = fontFamily;
  if (metricsChanged) {
    term.options.fontSize = theme.terminalFontSize;
    term.options.lineHeight = lineHeight;
    fit?.fit();
  }
  loadTerminalFont(term.element?.ownerDocument, fontFamily, theme.terminalFontSize, () => {
    if (term.options.fontFamily === fontFamily) scheduleTerminalFontRefresh(term, () => fit?.fit());
  });
}

/** Keeps a live terminal's theme in sync. Two stores feed it: the theme itself,
 *  and the terminal font size override that `getActiveTheme` folds in (#159). */
export function subscribeTerminalTheme(
  getTarget: () => { term: Terminal | null | undefined; fit?: FitAddon | null },
): () => void {
  const apply = () => {
    const { term, fit } = getTarget();
    if (term) applyTerminalTheme(term, fit, useThemeStore.getState().getActiveTheme());
  };
  const unsubTheme = useThemeStore.subscribe(apply);
  const unsubFontSize = useUIStore.subscribe(apply);
  return () => {
    unsubTheme();
    unsubFontSize();
  };
}

/** Keeps a live terminal's cursor options in sync with the settings stores.
 *  The two call sites reach their terminal differently (cache lookup vs ref),
 *  hence the getter. */
export function subscribeTerminalCursor(getTerm: () => Terminal | null | undefined): () => void {
  const unsubStyle = cursorStyleSetting.subscribe((style) => {
    const term = getTerm();
    if (term) term.options.cursorStyle = style;
  });
  const unsubBlink = onEffectiveChange(() => getToggle("cursor-blink"), [useToggleSettingsStore], (blink) => {
    const term = getTerm();
    if (term) term.options.cursorBlink = blink;
  });
  return () => {
    unsubStyle();
    unsubBlink();
  };
}
