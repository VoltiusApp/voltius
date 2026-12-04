import { invoke } from "@/lib/invoke";
import { settleWithin } from "@/lib/settleWithin";

type QuitHook = () => void | Promise<void>;
/** Returns true to keep the app open: it asks the user, who quits through `quitApp`. */
type QuitHold = () => boolean;

const hooks = new Set<QuitHook>();
const holds = new Set<QuitHold>();
let closeHandlerRegistered = false;

// win.destroy() deadlocks on Windows (the message pump waits on the handler); exit from Rust instead.
const forceQuit = (): void => { invoke("force_quit").catch(() => {}); };

/** Runs the quit hooks behind a hidden window, then exits unless the user reopened it meanwhile. */
export async function quitApp(): Promise<void> {
  const callbacks = [...hooks];
  if (callbacks.length === 0) {
    forceQuit();
    return;
  }
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const win = getCurrentWindow();
  // Armed first: a hidden window over a live process is worse than a slow close.
  const fallback = setTimeout(forceQuit, 6000);
  // Awaited: a reopened window is only told apart from a failed hide once the hide has landed.
  const hidden = await settleWithin(win.hide().then(() => true), 1000, false);
  try {
    await Promise.race([
      Promise.allSettled(callbacks.map(async (cb) => cb())),
      new Promise<void>((r) => setTimeout(r, 5000)),
    ]);
  } finally {
    clearTimeout(fallback);
    // Single-instance raises the window on a relaunch mid-wait: exiting would close an app just reopened.
    const reopened = hidden && (await settleWithin(win.isVisible(), 1000, false));
    if (!reopened) forceQuit();
  }
}

async function ensureCloseHandler(): Promise<void> {
  if (closeHandlerRegistered) return;
  closeHandlerRegistered = true;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().onCloseRequested(async (event) => {
    event.preventDefault();
    if ([...holds].map((hold) => hold()).includes(true)) return;
    await quitApp();
  });
}

const register = <T>(set: Set<T>, entry: T): (() => void) => {
  void ensureCloseHandler();
  set.add(entry);
  return () => { set.delete(entry); };
};

export const addQuitHook = (hook: QuitHook): (() => void) => register(hooks, hook);

export const addQuitHold = (hold: QuitHold): (() => void) => register(holds, hold);
