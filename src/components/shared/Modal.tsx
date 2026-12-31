import { useWindowDocument } from "@/stores/workspaceWindowScope";
import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { createWindowPortal } from "@/components/shared/WindowPortal";
import { answersEnter } from "@/utils/answersEnter";

interface Props {
  onClose: () => void;
  onEnter?: () => void;
  children: React.ReactNode;
  /** Backdrop blur strength. `true` (default) blurs the scrim; `false` keeps it flat. */
  blur?: boolean;
  /** Accessible name. Omit when the dialog contains a heading: the first one names it. */
  label?: string;
}

const open: { doc: Document }[] = [];

export const hasOpenModal = (doc: Document) => open.some((m) => m.doc === doc);

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),summary,iframe,[contenteditable]:not([contenteditable="false"]),[tabindex]:not([tabindex="-1"])';

// A contenteditable without a tabindex attribute reports tabIndex -1, yet Tab reaches it.
function inTabOrder(el: HTMLElement): boolean {
  if (el.tabIndex >= 0) return true;
  return el.hasAttribute("contenteditable") && el.getAttribute("contenteditable") !== "false" && !el.hasAttribute("tabindex");
}

export function Modal({ onClose, onEnter, children, blur = true, label }: Props) {
  const doc = useWindowDocument();
  const dialogRef = useRef<HTMLDivElement>(null);
  const self = useRef({ doc });
  const headingId = useId();

  useEffect(() => {
    const me = self.current;
    open.push(me);
    return () => { open.splice(open.indexOf(me), 1); };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    const previous = doc.activeElement;
    if (dialog && !dialog.contains(previous)) dialog.focus();
    return () => {
      if (previous && "focus" in previous && previous.isConnected) (previous as HTMLElement).focus();
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || label) return;
    const titleId = `${headingId}-title`;
    const name = () => {
      const heading = dialog.querySelector<HTMLElement>("h1,h2,h3");
      // The id we generate belongs to one heading at a time: take it off a heading that is no longer the first.
      const stale = dialog.querySelector<HTMLElement>(`[id="${titleId}"]`);
      if (stale && stale !== heading) stale.removeAttribute("id");
      if (!heading) { dialog.removeAttribute("aria-labelledby"); return; }
      heading.id ||= titleId;
      dialog.setAttribute("aria-labelledby", heading.id);
    };
    name();
    const observer = new MutationObserver(name);
    observer.observe(dialog, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      // An explicit `label` that arrives later must not be outranked by a leftover aria-labelledby.
      dialog.removeAttribute("aria-labelledby");
    };
  }, [label, headingId]);

  // A passive effect can run after the new content is on screen: a key pressed in between would reach the old handlers.
  useLayoutEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (open[open.length - 1] !== self.current) return;
      if (e.key === "Escape") onClose();
      if (e.key === "Tab") {
        if (e.defaultPrevented) return;
        const dialog = dialogRef.current;
        if (!dialog || !dialog.contains(doc.activeElement)) return;
        const items = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => inTabOrder(el) && el.offsetParent !== null);
        if (items.length === 0) { e.preventDefault(); return; }
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && (doc.activeElement === first || doc.activeElement === dialog)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
      }
      if (e.key === "Enter" && onEnter) {
        e.stopPropagation();
        if (answersEnter(doc.activeElement)) return;
        // Closing gives focus back to the opener, which this same key press would click.
        e.preventDefault();
        onEnter();
      }
    };
    doc.addEventListener("keydown", handler);
    return () => doc.removeEventListener("keydown", handler);
  }, [onClose, onEnter]);

  return createWindowPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{
        background: "rgba(0,0,0,0.5)",
        backdropFilter: blur ? "blur(10px) saturate(1.2)" : undefined,
        WebkitBackdropFilter: blur ? "blur(10px) saturate(1.2)" : undefined,
      }}
      onClick={onClose}
    >
      <div role="dialog" aria-label={label} ref={dialogRef} tabIndex={-1} className="outline-hidden" onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/**
 * Shared dialog shell. Both variants carry the same ring + top-edge highlight
 * and modal-level elevation tokens, so they read as one family; only the fill
 * differs by surface role (see docs/design-surfaces.md):
 *  - default (glass): translucent + blurred, for lightweight transient dialogs
 *    (confirm, small prompts).
 *  - `solid`: opaque, no blur, for dense content/reading surfaces (changelog,
 *    settings) where legibility comes first.
 * Use instead of hand-rolling `bg-(--t-bg-card) border ... boxShadow`.
 */
export function ModalCard({
  children,
  className = "",
  style,
  solid = false,
}: {
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  solid?: boolean;
}) {
  return (
    <div
      className={`${solid ? "surface-modal-solid" : "surface-glass-modal"} rounded-[var(--r-lg)] mx-4 ${className}`}
      style={style}
    >
      {children}
    </div>
  );
}
