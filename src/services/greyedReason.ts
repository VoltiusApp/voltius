import { appToast } from "@/services/appToast";
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";
import { TITLE_IS_NAME_ATTR } from "@/components/shared/greyed";

const TAP_SLOP_PX = 10;
const GREYED = ':disabled, [aria-disabled="true"]';
const TEXT_FIELD = 'input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="reset"]), textarea, select';

export function explainGreyed(reason: string) {
  const shown = useNotificationStore.getState().toasts.some((t) => t.source.kind === APP_SOURCE.kind && t.message === reason);
  if (!shown) appToast("info", reason);
}

/** Icon buttons often mirror a greyed reason into aria-label, so only a title that repeats visible text or is marked as the name is no reason. */
export function greyedReason(target: EventTarget | null): string | null {
  const control = (target as Element | null)?.closest?.(GREYED);
  if (!control || control.matches(TEXT_FIELD) || control.hasAttribute(TITLE_IS_NAME_ATTR)) return null;
  const title = control.getAttribute("title")?.trim();
  return title && title !== control.textContent?.trim() ? title : null;
}

/** Touch shows no tooltip, so a tap on a greyed control toasts its reason; mouse and keyboard are left alone. */
export function installGreyedTapReasons(doc: Document): () => void {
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
    explainGreyed(tap.reason);
  };
  const onCancel = () => { pending = null; };
  const options = { capture: true, passive: true };
  const listeners = [["touchstart", onStart], ["touchend", onEnd], ["touchcancel", onCancel]] as const;
  for (const [type, listener] of listeners) doc.addEventListener(type, listener, options);
  return () => { for (const [type, listener] of listeners) doc.removeEventListener(type, listener, options); };
}
