export const IN_WEBVIEW2 = typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent);

// Chromium matches its own shortcuts by key code, so Ctrl+R reloads on a Cyrillic layout too.
const F5 = 116;
const REFRESH = 168;
const R = 82;
const P = 80;

/** Stops the browser's reload and print keys. The app and the terminal still receive them. */
export function blockBrowserKeys(doc: Document): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey) return;
    if (e.keyCode === F5 || e.keyCode === REFRESH || (e.ctrlKey && (e.keyCode === R || e.keyCode === P))) e.preventDefault();
  };
  // The lock screen keeps keys from the document, so this listens on the window.
  const view = doc.defaultView;
  view?.addEventListener("keydown", onKeyDown, true);
  return () => view?.removeEventListener("keydown", onKeyDown, true);
}
