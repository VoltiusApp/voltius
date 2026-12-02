import { useWindowDocument } from "@/stores/workspaceWindowScope";
import { useEffect, useRef } from "react";
import { usePopoverFade } from "./useDelayedUnmount";
import { isInMenuPortal } from "@/components/shared/ContextMenu";
import { onDocumentMouseDown } from "@/lib/documentPress";

type AnchorRef = { readonly current: HTMLElement | null };

function isTextField(el: HTMLElement) {
  return el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
}

export function useAnchoredPopover(
  open: boolean,
  onClose: () => void,
  anchorRef: AnchorRef,
) {
  const ownerDocument = useWindowDocument();
  const view = ownerDocument.defaultView ?? window;
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // React delivers presses from the panel's portalled children (a confirm dialog) here; DOM contains() misses them.
  const pressedInside = useRef(false);

  useEffect(() => {
    if (!open) return;
    const owns = (target: Node) => !!(anchorRef.current?.contains(target) || panelRef.current?.contains(target));
    // The anchor is excluded so its onClick toggle is the only thing that closes on it.
    const onMouseDown = (e: MouseEvent) => {
      const inside = pressedInside.current;
      pressedInside.current = false;
      if (inside || owns(e.target as Node) || isInMenuPortal(e.target)) return;
      onCloseRef.current();
    };
    // Capture phase: the open popover claims Escape before a modal or page behind it does.
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
      if (e.key !== "Escape" || (target instanceof view.HTMLElement && owns(target) && isTextField(target))) return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    const offMouseDown = onDocumentMouseDown(onMouseDown, ownerDocument);
    view.addEventListener("keydown", onKeyDown, true);
    return () => {
      offMouseDown();
      view.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, anchorRef]);

  const onMouseDownCapture = () => {
    pressedInside.current = true;
  };

  return { panelRef, onMouseDownCapture, ...usePopoverFade(open) };
}
