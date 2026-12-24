import { invoke } from "@/lib/invoke";
import { settleWithin } from "@/lib/settleWithin";

type QuitHook = () => void | Promise<void>;
/** Returns true to keep the app open: it asks the user, who quits through `quitApp`. */
type QuitHold = () => boolean;

const hooks = new Set<QuitHook>();
const holds = new Set<QuitHold>();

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

const held = (): boolean => [...holds].map((hold) => {
  try {
    return hold();
  } catch (e) {
    console.warn("[quit] hold failed", e);
    return false;
  }
}).includes(true);

const LISTENED_KEY = "voltius.close-listened";

async function listen(): Promise<() => void> {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const unlisten = await getCurrentWindow().onCloseRequested(async (event) => {
    event.preventDefault();
    if (held()) return;
    await quitApp().catch(forceQuit);
  });
  sessionStorage.setItem(LISTENED_KEY, "1");
  return unlisten;
}

// Listening makes Rust leave every close to the webview, so only while a hook or a hold needs it.
let listening: Promise<(() => void) | null> | null = null;

function syncCloseHandler(): void {
  const wanted = hooks.size > 0 || holds.size > 0;
  if (wanted && !listening) {
    const attempt: Promise<(() => void) | null> = listen().catch((e: unknown) => {
      console.warn("[quit] close listener failed", e);
      if (listening === attempt) listening = null;
      return null;
    });
    listening = attempt;
  } else if (!wanted && listening) {
    const stop = listening;
    listening = null;
    void stop.then((unlisten) => unlisten?.());
  }
}

const register = <T>(set: Set<T>, entry: T): (() => void) => {
  set.add(entry);
  syncCloseHandler();
  return () => {
    set.delete(entry);
    syncCloseHandler();
  };
};

export const addQuitHook = (hook: QuitHook): (() => void) => register(hooks, hook);

export const addQuitHold = (hold: QuitHold): (() => void) => register(holds, hold);

/** Tauri keeps a reloaded page's close listener and goes on blocking the close for it, so the new page must answer. */
export function answerCloseAfterReload(): void {
  if (sessionStorage.getItem(LISTENED_KEY)) addQuitHold(() => false);
}
