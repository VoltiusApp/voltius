import { invoke } from "@/lib/invoke";
import { getPlatformSync } from "@/utils/platform";

export interface DraggableWindow {
  startDragging(): Promise<void>;
  toggleMaximize(): Promise<void>;
  minimize(): Promise<void>;
}

const ATTR = "data-tauri-drag-region";
const CLICKABLE_TAGS = new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "LABEL", "SUMMARY"]);
const INTERACTIVE_ROLES = new Set(["button", "link", "menuitem", "tab", "checkbox", "radio", "switch", "option"]);

// Workspace window elements belong to the popup's realm, so `instanceof Element` is false here.
const isElement = (target: EventTarget): target is Element => (target as Node).nodeType === 1;

function isClickable(el: Element): boolean {
  const editable = el.getAttribute("contenteditable");
  const tabindex = el.getAttribute("tabindex");
  return CLICKABLE_TAGS.has(el.tagName)
    || (editable !== null && editable !== "false")
    || (tabindex !== null && tabindex !== "-1")
    || INTERACTIVE_ROLES.has(el.getAttribute("role") ?? "");
}

/** Tauri's drag-region rules: "deep" covers the subtree, a bare value only the element itself, "false" blocks. */
export function isDragRegion(path: EventTarget[]): boolean {
  for (const el of path) {
    if (!isElement(el)) continue;
    const attr = el.getAttribute(ATTR);
    if (attr === null) {
      if (isClickable(el)) return false;
      continue;
    }
    if (attr === "false") return false;
    if (attr === "deep") return true;
    return el === path[0];
  }
  return false;
}

export function bindWindowDragRegions(doc: Document, nativeWindow: () => Promise<DraggableWindow | null>): () => void {
  const view = doc.defaultView;
  if (!view) return () => {};
  const mac = getPlatformSync() === "macos";
  let pendingMaximize: { x: number; y: number } | null = null;
  const doubleClick = async (w: DraggableWindow | null) => {
    const action = mac ? await invoke<string | null>("title_bar_double_click_action") : null;
    if (action === "None") return;
    await (action === "Minimize" ? w?.minimize() : w?.toggleMaximize());
  };
  const run = (action: "drag" | "maximize") =>
    void nativeWindow().then((w) => (action === "drag" ? w?.startDragging() : doubleClick(w))).catch(() => {});

  const onDown = (e: MouseEvent) => {
    if (e.button !== 0 || (e.detail !== 1 && e.detail !== 2) || !isDragRegion(e.composedPath())) return;
    // Captured on the window so the webview's own drag script never acts on the same press.
    e.stopImmediatePropagation();
    if (mac && e.detail === 2) {
      pendingMaximize = { x: e.clientX, y: e.clientY };
      return;
    }
    e.preventDefault();
    run(e.detail === 2 ? "maximize" : "drag");
  };
  const onUp = (e: MouseEvent) => {
    const pressed = pendingMaximize;
    pendingMaximize = null;
    if (!pressed || e.button !== 0 || e.detail !== 2) return;
    if (e.clientX === pressed.x && e.clientY === pressed.y && isDragRegion(e.composedPath())) run("maximize");
  };

  view.addEventListener("mousedown", onDown, true);
  view.addEventListener("mouseup", onUp, true);
  return () => {
    view.removeEventListener("mousedown", onDown, true);
    view.removeEventListener("mouseup", onUp, true);
  };
}
