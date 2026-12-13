import { appToast } from "@/services/appToast";
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";
import type { WindowScope } from "@/stores/workspaceWindowScope";
import { GREYED_REASON_ATTR } from "@/components/shared/greyed";

const TAP_SLOP_PX = 10;
const GREYED = ':disabled, [aria-disabled="true"]';
const INTERACTIVE = 'button, a[href], input, select, textarea, [role="button"], [role="switch"], [role="checkbox"], [role="radio"], [role="menuitem"], [role="tab"], [role="option"]';

export function explainGreyed(reason: string, windowId?: string | null) {
  const shown = useNotificationStore.getState().toasts.some((t) => t.source.kind === APP_SOURCE.kind && t.message === reason);
  if (!shown) appToast("info", reason, { archive: false, ...(windowId !== undefined && { windowId }) });
}

export function greyedReason(target: EventTarget | null): string | null {
  const el = target as Element | null;
  const marked = el?.closest?.(`[${GREYED_REASON_ATTR}]`);
  if (!el || !marked) return null;
  const control = el.closest(INTERACTIVE);
  const inner = control && control !== marked && marked.contains(control) ? control : null;
  if (inner ? !inner.matches(GREYED) : !marked.matches(GREYED)) return null;
  return marked.getAttribute("title")?.trim() || null;
}

// Native disabled controls get no click, but both engines still deliver touch events to them.
export function installGreyedTapReasons(doc: Document, scope?: WindowScope): () => void {
  let pending: { x: number; y: number; reason: string } | null = null;
  const onStart = (e: TouchEvent) => {
    const point = e.changedTouches?.[0];
    const reason = (e.touches?.length ?? 1) > 1 ? null : greyedReason(e.target);
    pending = reason ? { x: point?.clientX ?? 0, y: point?.clientY ?? 0, reason } : null;
  };
  const onEnd = (e: TouchEvent) => {
    const tap = pending;
    pending = null;
    const point = e.changedTouches?.[0];
    if (!tap || (point && Math.hypot(point.clientX - tap.x, point.clientY - tap.y) > TAP_SLOP_PX)) return;
    explainGreyed(tap.reason, scope?.id ?? null);
  };
  const onCancel = () => { pending = null; };
  const options = { capture: true, passive: true };
  const listeners = [["touchstart", onStart], ["touchend", onEnd], ["touchcancel", onCancel]] as const;
  for (const [type, listener] of listeners) doc.addEventListener(type, listener, options);
  return () => { for (const [type, listener] of listeners) doc.removeEventListener(type, listener, options); };
}
