import { useWindowView } from "@/stores/workspaceWindowScope";
import { useEffect, useState, type ReactNode } from "react";
import { createWindowPortal } from "@/components/shared/WindowPortal";
import BottomSheet from "@/components/mobile/sheets/BottomSheet";
import { useIsMobile } from "@/utils/platform";
import { useAnchoredPopover } from "@/hooks/useAnchoredPopover";

interface Pos { top?: number; bottom?: number; left?: number; right?: number; width?: number; maxWidth?: number; maxHeight: number }

/** A ref to any element used only for reading (positioning). `readonly current` makes it
 *  covariant, so a `RefObject<HTMLButtonElement | null>` etc. assigns without a cast. */
type AnchorRef = { readonly current: HTMLElement | null };

/** Responsive dropdown surface. Desktop: anchored floating portal positioned from
 *  `anchorRef` (with below/above flip). Mobile: a BottomSheet. Open state + the trigger
 *  stay owned by the caller; this owns only the open surface + its dismiss. */
export function PickerSurface({
  open, onClose, anchorRef, title, children, width, minWidth, maxHeight = 320, align = "left", gap = 4, glass = false, placement = "below",
}: {
  open: boolean;
  onClose: () => void;
  anchorRef: AnchorRef;
  title?: string;
  children: ReactNode;
  /** Lifted "surface-glass-solid" sheen + elevation instead of the flat default —
   *  for a surface that needs to read as floating above busy content, not just listy. */
  glass?: boolean;
  /** A pixel width, or `"content"` to let the surface size to its rows. Defaults to
   *  the anchor's width, which is what a field-shaped trigger wants. */
  width?: number | "content";
  /** Floor for a `"content"`-width surface, so a narrow trigger still opens a
   *  readable menu. A CSS length: prefer `rem`, which tracks the UI scale the way
   *  a Tailwind `min-w-*` on the surface used to. */
  minWidth?: number | string;
  /** Cap on the surface's own height, before the space around the anchor is applied. */
  maxHeight?: number;
  /** Which anchor edge the surface lines up with. Right-align keeps a surface wider
   *  than its anchor on screen when the anchor sits near the right edge. */
  align?: "left" | "right";
  /** Vertical distance between anchor and surface. 0 keeps them touching, so a
   *  hover-opened surface has no gap for the pointer to fall through. */
  gap?: number;
  /** `"right"` opens beside the anchor (a vertical tab rail) instead of below it. */
  placement?: "below" | "right";
}) {
  const view = useWindowView();
  const isMobile = useIsMobile();
  const popover = useAnchoredPopover(open && !isMobile, onClose, anchorRef);
  const [pos, setPos] = useState<Pos>({ left: 0, width: 0, maxHeight });

  // Desktop: measure the anchor on open, and keep the float pinned to it while open as the
  // form panel scrolls or the window resizes (the fixed-position float doesn't move on its own).
  useEffect(() => {
    if (!open || isMobile) return;
    const measure = () => {
      const el = anchorRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      // A content-width surface has no width to subtract from the anchor's right
      // edge, so it is pinned by `right` instead of a computed `left`.
      const w = width === "content" ? undefined : (width ?? r.width);
      if (placement === "right") {
        const maxWidth = Math.max(0, view.innerWidth - (r.right + gap) - 8);
        const spaceDown = view.innerHeight - r.top - 8;
        const spaceUp = r.bottom - 8;
        const goUp = spaceDown < 150 && spaceUp > spaceDown;
        setPos(goUp
          ? { bottom: view.innerHeight - r.bottom, left: r.right + gap, width: w, maxWidth, maxHeight: Math.min(spaceUp, maxHeight) }
          : { top: Math.max(8, r.top), left: r.right + gap, width: w, maxWidth, maxHeight: Math.min(spaceDown, maxHeight) });
        return;
      }
      const edge = w === undefined
        ? (align === "right" ? { right: Math.max(8, view.innerWidth - r.right) } : { left: r.left })
        : { left: align === "right" ? Math.max(8, r.right - w) : r.left };
      const spaceBelow = view.innerHeight - r.bottom - 8;
      const spaceAbove = r.top - 8;
      const goUp = spaceBelow < 150 && spaceAbove > spaceBelow;
      setPos(goUp
        ? { bottom: view.innerHeight - r.top + gap, ...edge, width: w, maxHeight: Math.min(spaceAbove, maxHeight) }
        : { top: r.bottom + gap, ...edge, width: w, maxHeight: Math.min(spaceBelow, maxHeight) });
    };
    measure();
    view.addEventListener("scroll", measure, true); // capture: catch scrolls in any ancestor
    view.addEventListener("resize", measure);
    return () => {
      view.removeEventListener("scroll", measure, true);
      view.removeEventListener("resize", measure);
    };
  }, [open, isMobile, anchorRef, width, maxHeight, align, gap, placement]);

  if (isMobile) {
    return open ? <BottomSheet title={title} onClose={onClose}>{children}</BottomSheet> : null;
  }

  if (!popover.mounted) return null;

  const effectiveMinWidth = placement === "right" && pos.maxWidth !== undefined && minWidth !== undefined
    ? typeof minWidth === "number" ? Math.min(minWidth, pos.maxWidth) : `min(${minWidth}, ${pos.maxWidth}px)`
    : minWidth;

  return createWindowPortal(
    <div
      ref={popover.panelRef}
      onMouseDownCapture={popover.onMouseDownCapture}
      className={`${glass ? "surface-glass-solid rounded-[var(--r-md)]" : "surface-float"} ${popover.className} fixed p-1.5 z-9999 flex flex-col overflow-y-auto`}
      style={{
        ...popover.style,
        top: pos.top, bottom: pos.bottom, left: pos.left, right: pos.right,
        width: pos.width, minWidth: effectiveMinWidth, maxWidth: pos.maxWidth, maxHeight: pos.maxHeight,
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
