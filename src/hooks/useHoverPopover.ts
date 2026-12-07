import { useCallback, useEffect, useRef, useState } from "react";
import { useWindowView } from "@/stores/workspaceWindowScope";

export function useHoverPopover<T extends HTMLElement = HTMLElement>() {
  const triggerRef = useRef<T>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const view = useWindowView();
  const open = rect !== null;

  const show = useCallback(() => {
    const el = triggerRef.current;
    if (el) setRect(el.getBoundingClientRect());
  }, []);
  const close = useCallback(() => setRect(null), []);

  // mouseleave alone gets lost when the trigger is hidden or the pointer leaves the webview.
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: Event) => {
      if (!triggerRef.current?.contains(e.target as Node)) close();
    };
    const root = view.document.documentElement;
    view.addEventListener("pointermove", onPointer, true);
    view.addEventListener("pointerdown", onPointer, true);
    view.addEventListener("keydown", close, true);
    view.addEventListener("blur", close);
    root.addEventListener("mouseleave", close);
    return () => {
      view.removeEventListener("pointermove", onPointer, true);
      view.removeEventListener("pointerdown", onPointer, true);
      view.removeEventListener("keydown", close, true);
      view.removeEventListener("blur", close);
      root.removeEventListener("mouseleave", close);
    };
  }, [open, view, close]);

  return { open, rect, triggerRef, show, close, bind: { onMouseEnter: show, onMouseLeave: close } };
}
