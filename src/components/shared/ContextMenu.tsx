import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@iconify/react";
import { useWindowDocument, windowOf } from "@/stores/workspaceWindowScope";
import { useUIStore } from "@/stores/uiStore";
import { useMountFade } from "@/hooks/useDelayedUnmount";
import { reasonTitle } from "@/components/shared/greyed";

export const isInMenuPortal = (target: EventTarget | null): boolean =>
  !!(target as Element | null)?.closest?.("[data-menu-portal]");

export interface ContextMenuItem {
  label: string;
  icon?: string;
  /** Required when no children. Ignored when children are present. */
  onClick?: () => void;
  danger?: boolean;
  /** Renders a thin divider line above this item */
  divider?: boolean;
  /** Submenu items — renders a chevron-right and opens on hover */
  children?: ContextMenuItem[];
  /** Keyboard shortcut hint displayed on the right (e.g. "Delete", "Ctrl+K") */
  shortcut?: string;
  /** Dim text after the label, e.g. "yours" */
  hint?: string;
  /** Greys the item out and shows this as its tooltip. */
  disabledReason?: string;
}

// ── Shared item-list renderer (no positioning) ────────────────────────────────

export function MenuItemList({
  items,
  onClose,
  onMouseEnter,
  onMouseLeave,
  ownerDocument: requestedDocument,
}: {
  items: ContextMenuItem[];
  onClose: () => void;
  ownerDocument?: Document;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}) {
  const windowDocument = useWindowDocument();
  const ownerDocument = requestedDocument ?? windowDocument;
  const [activeSub, setActiveSub] = useState<{ idx: number; row: SubmenuRow } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = () => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
  };

  const scheduleClose = () => {
    clearTimer();
    timerRef.current = setTimeout(() => setActiveSub(null), 120);
  };

  const openSub = (idx: number, rowEl: HTMLButtonElement) => {
    clearTimer();
    const { left, right } = (rowEl.closest("[data-menu-portal]") ?? rowEl).getBoundingClientRect();
    setActiveSub({ idx, row: { left, right, top: rowEl.getBoundingClientRect().top } });
  };

  return (
    <div onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave}>
      {items.map((item, i) => {
        const isSubActive = activeSub?.idx === i;
        return (
          <div key={i}>
            {item.divider && i > 0 && (
              <div className="my-1 mx-1 h-px bg-(--t-border)" />
            )}
            <button
              disabled={!!item.disabledReason}
              {...reasonTitle(item.disabledReason)}
              onClick={(e) => {
                if (item.children) return openSub(i, e.currentTarget);
                item.onClick?.();
                onClose();
              }}
              className="flex items-center gap-2.5 p-3 rounded-lg transition-colors w-full"
              style={{
                background: isSubActive ? "var(--t-bg-card-hover)" : "transparent",
                opacity: item.disabledReason ? 0.4 : 1,
                color: item.danger ? "var(--t-status-error)" : "var(--t-text-secondary)",
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = "var(--t-bg-card-hover)";
                if (!item.danger) e.currentTarget.style.color = "var(--t-text-primary)";
                if (item.children) openSub(i, e.currentTarget);
                else scheduleClose();
              }}
              onMouseLeave={(e) => {
                if (!isSubActive) e.currentTarget.style.background = "transparent";
                e.currentTarget.style.color = item.danger ? "var(--t-status-error)" : "var(--t-text-secondary)";
                if (item.children) scheduleClose();
              }}
            >
              {item.icon && <Icon icon={item.icon} width={16} className="shrink-0" />}
              <span className="flex-1 text-left text-sm font-medium whitespace-nowrap" style={{ color: item.danger ? "var(--t-status-error)" : "var(--t-text-primary)" }}>
                {item.label}
              </span>
              {item.hint && <span className="text-xs shrink-0 max-w-64 overflow-hidden text-ellipsis whitespace-nowrap text-(--t-text-dim)">{item.hint}</span>}
              {item.shortcut && !item.children && <MenuShortcut>{item.shortcut}</MenuShortcut>}
              {item.children && (
                <Icon icon="lucide:chevron-right" width={14} className="shrink-0 text-(--t-text-dim)" />
              )}
            </button>
          </div>
        );
      })}

      {activeSub !== null && items[activeSub.idx]?.children &&
        createPortal(
          <SubmenuPanel row={activeSub.row} onMouseEnter={clearTimer} onMouseLeave={scheduleClose}>
            <MenuItemList
              items={items[activeSub.idx].children!}
              onClose={onClose}
              ownerDocument={ownerDocument}
            />
          </SubmenuPanel>,
          ownerDocument.body,
        )
      }
    </div>
  );
}

// ── Right-click context menu (fixed, portal) ──────────────────────────────────

const VIEWPORT_MARGIN = 8;

export function fitWithin(start: number, size: number, limit: number): number {
  return Math.min(start, Math.max(VIEWPORT_MARGIN, limit - size - VIEWPORT_MARGIN));
}

function useMeasuredSize(
  ref: React.RefObject<HTMLElement | null>,
  axis: "width" | "height",
  deps: unknown[],
): number | null {
  const [size, setSize] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize(el.getBoundingClientRect()[axis]);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [axis, ref, ...deps]);
  return size;
}

function viewportMaxHeight(view: Window, scale = 1): number {
  return (view.innerHeight - 2 * VIEWPORT_MARGIN) / scale;
}

function useFittedStart(
  ref: React.RefObject<HTMLElement | null>,
  anchor: number,
  axis: "width" | "height",
  deps: unknown[],
  endsAtAnchor = false,
): number {
  const size = useMeasuredSize(ref, axis, deps);
  if (size === null) return anchor;
  const start = endsAtAnchor ? Math.max(VIEWPORT_MARGIN, anchor - size) : anchor;
  const view = windowOf(ref.current);
  return fitWithin(start, size, axis === "width" ? view.innerWidth : view.innerHeight);
}

type SubmenuRow = { left: number; right: number; top: number };
const SUBMENU_GAP = 4;

/** Right of the parent row when the submenu fits there, else left of it, never overlapping the row. */
export function submenuLeft(row: SubmenuRow, width: number, viewport: number): number {
  const right = row.right + SUBMENU_GAP;
  if (right + width <= viewport - VIEWPORT_MARGIN) return right;
  return Math.max(VIEWPORT_MARGIN, row.left - SUBMENU_GAP - width);
}

function SubmenuPanel({ row, onMouseEnter, onMouseLeave, children }: {
  row: SubmenuRow;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const top = useFittedStart(ref, row.top, "height", []);
  const width = useMeasuredSize(ref, "width", []);
  const view = windowOf(ref.current);
  const left = width === null ? row.right + SUBMENU_GAP : submenuLeft(row, width, view.innerWidth);
  const fade = useMountFade(ref);
  return (
    <div
      ref={ref}
      // PickerSurface treats this marker as inside-click; z-index keeps a flipped submenu above its parent.
      data-menu-portal=""
      className={`surface-float fixed z-10000 p-1.5 flex flex-col min-w-[12.667rem] overflow-y-auto ${fade.className}`}
      style={{ ...fade.style, left, top, maxHeight: viewportMaxHeight(view) }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {children}
    </div>
  );
}

/** `fromKeyboard`: the menu takes focus, arrows move through it and Escape hands focus back. */
export interface MenuPos { x: number; y: number; fromKeyboard?: boolean }

const enabledItems = (menu: HTMLElement | null): HTMLButtonElement[] =>
  [...(menu?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];

interface ContextMenuProps {
  ownerDocument?: Document;
  items: ContextMenuItem[];
  pos: MenuPos;
  onClose: () => void;
  direction?: "up" | "down";
  /** Names what the menu acts on when the trigger alone doesn't, e.g. a small avatar. */
  header?: { title: string; subtitle?: string; note?: string };
}

export function ContextMenu({ items, pos, onClose, direction = "down", header, ownerDocument: requestedDocument }: ContextMenuProps) {
  const windowDocument = useWindowDocument();
  const ownerDocument = requestedDocument ?? windowDocument;
  const uiScale = useUIStore((s) => s.uiScale);
  const view = windowOf(ownerDocument);
  const menuRef = useRef<HTMLDivElement>(null);
  const left = useFittedStart(menuRef, pos.x, "width", [uiScale, items]);
  const top = useFittedStart(menuRef, pos.y, "height", [uiScale, items], direction === "up");
  const fade = useMountFade(menuRef);

  // Closing from window capture rather than behind a full-screen backdrop: the
  // backdrop swallowed the next right-click, so with one menu open, right-
  // clicking another target did nothing at all. Capture runs before React's own
  // handlers and does not preventDefault, so the event still reaches whatever
  // is under the pointer and that target opens its own menu in the same event.
  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (isInMenuPortal(e.target)) return;
      onClose();
    };
    view.addEventListener("mousedown", onOutside, true);
    view.addEventListener("contextmenu", onOutside, true);
    return () => {
      view.removeEventListener("mousedown", onOutside, true);
      view.removeEventListener("contextmenu", onOutside, true);
    };
  }, [onClose, view]);

  useEffect(() => {
    if (!pos.fromKeyboard) return;
    const trigger = ownerDocument.activeElement as HTMLElement | null;
    enabledItems(menuRef.current)[0]?.focus({ preventScroll: true });
    return () => { if (ownerDocument.activeElement === ownerDocument.body) trigger?.focus({ preventScroll: true }); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const buttons = enabledItems(menuRef.current);
    const at = buttons.indexOf(ownerDocument.activeElement as HTMLButtonElement);
    const next = at < 0 ? (step > 0 ? 0 : buttons.length - 1) : (at + step + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  return createPortal(
    <div
      ref={menuRef}
      data-menu-portal=""
      onKeyDown={onKeyDown}
      className={`surface-float focus-ring-scope fixed z-100 p-1.5 flex flex-col min-w-[12.667rem] overflow-y-auto ${fade.className}`}
      style={{
        ...fade.style,
        left,
        top,
        maxHeight: viewportMaxHeight(view, uiScale),
        // The measured size is the scaled one, so the fitted top only holds from this origin.
        transform: `scale(${uiScale})`,
        transformOrigin: "top left",
      }}
    >
      {header && (
        <div data-menu-header="" className="flex flex-col min-w-0 px-3 pt-2 pb-2 mb-1 border-b border-(--t-border)">
          <span className="text-sm font-semibold truncate text-(--t-text-primary)">{header.title}</span>
          {header.subtitle && <span className="text-xs truncate text-(--t-text-dim)">{header.subtitle}</span>}
          {header.note && <span className="mt-1 max-w-64 text-xs text-(--t-text-secondary)">{header.note}</span>}
        </div>
      )}
      <MenuItemList items={items} onClose={onClose} ownerDocument={ownerDocument} />
    </div>,
    ownerDocument.body,
  );
}

const ANCHOR_GAP = 4;

const below = (rect: { left: number; bottom: number }): MenuPos => ({ x: rect.left, y: rect.bottom + ANCHOR_GAP });

const isMenuKey = (e: React.KeyboardEvent) => e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey);

// A contextmenu event raised from the keyboard has no pointer, so its coordinates mean nothing.
const raisedByKeyboard = (e: React.MouseEvent) => (e.nativeEvent as Partial<PointerEvent>).pointerType === "";

/** Right-click opens the menu at the pointer; the ContextMenu key and Shift+F10 open it under the focused element. */
export function menuTriggers(open: (pos: MenuPos) => void) {
  const underFocus = (el: Element): MenuPos => ({ ...below(el.getBoundingClientRect()), fromKeyboard: true });
  return {
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
      e.preventDefault();
      open(raisedByKeyboard(e) ? underFocus(e.currentTarget) : { x: e.clientX, y: e.clientY });
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (!isMenuKey(e)) return;
      e.preventDefault();
      open(underFocus(e.currentTarget));
    },
  };
}

export function useContextMenu() {
  const [pos, setPos] = useState<MenuPos | null>(null);
  const open = (e: React.MouseEvent) => { e.preventDefault(); setPos({ x: e.clientX, y: e.clientY }); };
  /**
   * Anchor under an element instead of under the pointer. A left-click trigger is
   * usually wide (a vault name), so pointer coordinates place the menu arbitrarily.
   */
  const openAt = (rect: { left: number; bottom: number }) => setPos(below(rect));
  const close = () => setPos(null);
  return { pos, open, openAt, close };
}

export function MenuShortcut({ children }: { children: React.ReactNode }) {
  return <span className="text-3xs px-1.5 py-0.5 rounded-sm font-mono shrink-0 bg-(--t-bg-elevated) text-(--t-text-dim) border border-(--t-border)">{children}</span>;
}
