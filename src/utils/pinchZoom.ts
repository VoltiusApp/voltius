/** WebView2 only delivers a trackpad pinch while it may zoom the page, see webview2_pinch.rs. */
export const PINCH_ZOOMS_PAGE = typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent);

/** Spread on a view that zooms its content with a pinch. */
export const pinchTarget = { "data-pinch-zoom": "" };

/** Keeps a pinch from zooming the page, and from every view that isn't a `pinchTarget`: a terminal would type arrow keys. */
export function blockPageZoom(doc: Document): () => void {
  const view = doc.defaultView;
  const { style } = doc.documentElement;
  // A pinch arrives as ctrl+wheel, so only the key itself tells it from a real one.
  let ctrlHeld = false;
  const trackCtrl = (e: KeyboardEvent | PointerEvent) => { ctrlHeld = e.ctrlKey; };
  const releaseCtrl = () => { ctrlHeld = false; };
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey || ctrlHeld) return;
    e.preventDefault();
    if (!(e.target as Element).closest("[data-pinch-zoom]")) e.stopPropagation();
  };
  // With Ctrl held it can be a pinch or a wheel. Views get it first, as xterm skips an event that is already
  // prevented. A page zoomed this way would stay zoomed, since the pinch back is blocked above.
  const stopZoom = (e: WheelEvent) => { if (e.ctrlKey) e.preventDefault(); };
  const tracked = ["keydown", "keyup", "pointermove"] as const;
  for (const type of tracked) doc.addEventListener(type, trackCtrl, true);
  view?.addEventListener("blur", releaseCtrl);
  doc.addEventListener("wheel", onWheel, { capture: true, passive: false });
  view?.addEventListener("wheel", stopZoom, { passive: false });
  // A pinch on a touchscreen sends no wheel events.
  style.setProperty("touch-action", "pan-x pan-y");
  return () => {
    for (const type of tracked) doc.removeEventListener(type, trackCtrl, true);
    view?.removeEventListener("blur", releaseCtrl);
    doc.removeEventListener("wheel", onWheel, true);
    view?.removeEventListener("wheel", stopZoom);
    style.removeProperty("touch-action");
  };
}

const NOTCH_PX = 100;

/** How much one ctrl+wheel event zooms. A pinch sends dozens of small ones. */
export function pinchRatio({ deltaY, deltaMode }: Pick<WheelEvent, "deltaY" | "deltaMode">): number {
  const px = deltaMode === 0 ? deltaY : Math.sign(deltaY) * NOTCH_PX;
  return Math.exp(-px * 0.01);
}
