import { useCallback, useEffect, useRef, type DependencyList } from "react";
import type { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import {
  attachTerminalClipboard,
  type TerminalClipboardHandle,
  type TerminalClipboardOptions,
} from "@/components/terminal/terminalClipboard";
import { claimWebglRenderer } from "@/utils/webglAddon";
import { windowOf } from "@/stores/workspaceWindowScope";
import { installTerminalMouseScale } from "@/components/terminal/terminalMouseScale";
import { attachTerminalImeGuard } from "@/components/terminal/terminalImeGuard";
import { stripQuotes } from "@/utils/fontStack";
import { hasMissedFontRefresh, loadTerminalFont, scheduleTerminalFontRefresh, setTerminalRefit } from "@/utils/terminalTheme";

/** A terminal that outlives the views it is mounted in. */
export interface CachedTerminal {
  terminal: Terminal;
  fitAddon: FitAddon;
  /** The current mount's clipboard: a view-owned one would paste into whichever session the view shows next. */
  clip: TerminalClipboardHandle | null;
  hidden?: boolean;
  fitHeld?: boolean;
  fitPending?: boolean;
}

/** Leaves the grid alone while its pane is collapsed, as panes are in a minimized window. */
export class PaneFitAddon extends FitAddon {
  // The addon floors a collapsed box at 2x1; resizing the PTY there rewraps the shell's scrollback for good.
  override proposeDimensions() {
    const dims = super.proposeDimensions();
    return dims && dims.cols > 2 && dims.rows > 1 ? dims : undefined;
  }
}

/** Dispose and drop every cached terminal whose session tab is gone. */
export function disposeClosedTerminals(cache: Map<string, { dispose(): void }>, sessions: { id: string }[]): void {
  const open = new Set(sessions.map((s) => s.id));
  for (const [id, entry] of cache) {
    if (open.has(id)) continue;
    entry.dispose();
    cache.delete(id);
  }
}

/** Move a cached terminal's element into a new view's container. */
export function reattachTerminal(entry: CachedTerminal, container: HTMLDivElement): void {
  const element = entry.terminal.element;
  if (element) {
    const changedDocument = element.ownerDocument !== container.ownerDocument;
    container.appendChild(element);
    if (changedDocument) entry.terminal.open(container);
  }
  claimWebglRenderer(entry.terminal);
  entry.fitAddon.fit();
}

const fitDeferred = (entry: CachedTerminal) => entry.hidden || entry.fitHeld;

function flushPendingFit(entry: CachedTerminal): void {
  if (fitDeferred(entry) || !entry.fitPending) return;
  entry.fitPending = false;
  entry.fitAddon.fit();
}

/** Hidden terminals skip resize fits (each one reflows its whole buffer) and catch up when shown. */
export function setTerminalVisible(entry: CachedTerminal, visible: boolean): void {
  entry.hidden = !visible;
  flushPendingFit(entry);
}

/** Keeps the grid where it is (rows stay put on screen) until released, then catches up once. */
export function holdTerminalFit(entry: CachedTerminal, held: boolean): void {
  entry.fitHeld = held;
  flushPendingFit(entry);
}

export function fitOrDefer(entry: CachedTerminal): void {
  if (fitDeferred(entry)) entry.fitPending = true;
  else entry.fitAddon.fit();
}

/** Bring a cached terminal to the front: keyboard focus and a WebGL renderer. */
export function activateTerminal(entry: CachedTerminal): void {
  claimWebglRenderer(entry.terminal);
  entry.terminal.focus();
}

const normalizeFamily = (name: string) => stripQuotes(name.trim()).toLowerCase();

function watchTerminalFonts(entry: CachedTerminal, container: HTMLElement): () => void {
  const { terminal } = entry;
  const doc = container.ownerDocument;
  const fonts = doc.fonts;
  const refit = () => fitOrDefer(entry);
  let alive = true;
  const schedule = () => scheduleTerminalFontRefresh(terminal, refit, () => alive);
  const onLoadingDone = (e: Event) => {
    const names = new Set((terminal.options?.fontFamily ?? "").split(",").map(normalizeFamily).filter(Boolean));
    const faces = (e as FontFaceSetLoadEvent).fontfaces;
    if (faces?.some((f) => names.has(normalizeFamily(f.family)))) schedule();
  };
  const disposeRefit = setTerminalRefit(terminal, refit);
  fonts?.addEventListener("loadingdone", onLoadingDone);
  loadTerminalFont(doc, terminal.options?.fontFamily, terminal.options?.fontSize, schedule);
  if (hasMissedFontRefresh(terminal)) schedule();
  return () => {
    alive = false;
    disposeRefit();
    fonts?.removeEventListener("loadingdone", onLoadingDone);
  };
}

function bindTerminalContainer(entry: CachedTerminal, container: HTMLDivElement, clipOptions?: TerminalClipboardOptions): () => void {
  const { terminal } = entry;
  installTerminalMouseScale(terminal);
  const disposeFonts = watchTerminalFonts(entry, container);
  const disposeImeGuard = attachTerminalImeGuard(terminal, container);
  const clip = attachTerminalClipboard(terminal, container, clipOptions);
  entry.clip = clip;

  const handleWindowResize = () => fitOrDefer(entry);
  const view = windowOf(container);
  view.addEventListener("resize", handleWindowResize);

  let fitTimer: ReturnType<typeof setTimeout> | null = null;
  const resizeObserver = new ResizeObserver(() => {
    if (fitTimer !== null) clearTimeout(fitTimer);
    fitTimer = setTimeout(() => { fitTimer = null; fitOrDefer(entry); }, 50);
  });
  resizeObserver.observe(container);

  return () => {
    disposeFonts();
    disposeImeGuard();
    clip.dispose();
    if (entry.clip === clip) entry.clip = null;
    view.removeEventListener("resize", handleWindowResize);
    resizeObserver.disconnect();
    if (fitTimer !== null) clearTimeout(fitTimer);
    // A pane that switches session keeps its container, which must not keep showing this buffer.
    if (terminal.element?.parentElement === container) terminal.element.remove();
  };
}

/** Ref callback that mounts a cached terminal into its container and detaches it again,
 *  leaving the terminal alive for the next view. `mount` returns the entry, already in the container. */
export function useTerminalMount(
  mount: (container: HTMLDivElement) => CachedTerminal,
  clipOptions: TerminalClipboardOptions | undefined,
  deps: DependencyList,
): (container: HTMLDivElement | null) => void {
  const unbindRef = useRef<(() => void) | null>(null);
  const detach = () => {
    unbindRef.current?.();
    unbindRef.current = null;
  };
  useEffect(() => detach, []);
  return useCallback((container: HTMLDivElement | null) => {
    // React passes null on unmount and when this callback changes, as on a live pane switching session.
    if (!container) return detach();
    if (unbindRef.current) return;
    unbindRef.current = bindTerminalContainer(mount(container), container, clipOptions);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
