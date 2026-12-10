import { useEffect, useMemo, type RefObject } from "react";
import type { DesktopInput, DesktopSession } from "@/services/remoteDesktop";
import { windowOf } from "@/stores/workspaceWindowScope";
import { takeLatchMods } from "@/stores/modifierLatchStore";
import { InputBatcher, KeyTracker, LockSync, WheelAccumulator, eventCode, latchedKey, rfbButtons, toRemotePoint, typedBySoftKeyboard } from "./input";

export const claim = (e: Event) => {
  e.preventDefault();
  e.stopPropagation();
};

export type Listener = [type: string, fn: EventListener, options?: AddEventListenerOptions];

export function listen(target: EventTarget, listeners: Listener[]): () => void {
  for (const [type, fn, options] of listeners) target.addEventListener(type, fn, options);
  return () => {
    for (const [type, fn, options] of listeners) target.removeEventListener(type, fn, options);
  };
}

export function remotePointer(canvas: HTMLCanvasElement, clientX: number, clientY: number, buttons: number): DesktopInput {
  const { x, y } = toRemotePoint(clientX, clientY, canvas.getBoundingClientRect(), canvas.width, canvas.height);
  return { t: "pointer", x, y, buttons };
}

export function useDesktopInput(
  canvasRef: RefObject<HTMLCanvasElement | null>,
  keyboardRef: RefObject<HTMLTextAreaElement | null>,
  desk: DesktopSession,
): InputBatcher {
  const batcher = useMemo(
    () => new InputBatcher(
      (events) => desk.input(events),
      (flush) => windowOf(canvasRef.current).requestAnimationFrame(flush),
    ),
    [desk, canvasRef],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const keyboard = keyboardRef.current;
    const keys = new KeyTracker();
    const wheel = new WheelAccumulator();
    const locks = new LockSync();
    const syncLocks = (e: MouseEvent | KeyboardEvent) => (desk.state.viewOnly ? [] : locks.take(e));
    const pointer = (e: MouseEvent) => remotePointer(canvas, e.clientX, e.clientY, rfbButtons(e.buttons));
    const releaseKeys = () => {
      batcher.push(...keys.releaseAll());
      batcher.flush();
    };

    const latchedUps = new Set<string>();
    const onKey = (track: (code: string, key: string) => DesktopInput[]) => (e: KeyboardEvent) => {
      if (e.currentTarget === keyboard && typedBySoftKeyboard(e)) return;
      claim(e);
      if (e.isComposing || e.key === "Process") return;
      const code = eventCode(e.code, e.key);
      if (e.currentTarget === keyboard) {
        if (e.type === "keyup" && latchedUps.delete(code)) return;
        const latched = e.type === "keydown" && !e.repeat ? latchedKey(code, e.key, takeLatchMods()) : null;
        if (latched) {
          latchedUps.add(code);
          batcher.push(...latched);
          return;
        }
      }
      batcher.push(...syncLocks(e), ...track(code, e.key));
    };
    const mouse = (run: (e: PointerEvent) => void) => (e: PointerEvent) => {
      if (e.pointerType !== "touch") run(e);
    };
    const onPointerDown = mouse((e) => {
      canvas.focus({ preventScroll: true });
      canvas.setPointerCapture(e.pointerId);
      claim(e);
      batcher.push(...syncLocks(e), pointer(e));
    });
    const onPointerMove = mouse((e) => batcher.push(pointer(e)));
    const onPointerUp = mouse((e) => {
      claim(e);
      batcher.push(pointer(e));
    });
    const onWheel = (e: WheelEvent) => {
      claim(e);
      const notches = wheel.add(e.deltaX, e.deltaY, e.deltaMode);
      if (notches) batcher.push(pointer(e), { t: "wheel", ...notches });
    };
    const onFocus = () => {
      locks.arm();
      void desk.syncClipboard();
    };

    const keyListeners: Listener[] = [
      ["keydown", onKey((code, key) => keys.down(code, key)) as EventListener],
      ["keyup", onKey((code, key) => keys.up(code, key)) as EventListener],
      ["focus", onFocus],
      ["blur", releaseKeys],
    ];
    const unbind = [
      listen(canvas, [
        ...keyListeners,
        ["pointerdown", onPointerDown as EventListener],
        ["pointermove", onPointerMove as EventListener],
        ["pointerup", onPointerUp as EventListener],
        ["wheel", onWheel as EventListener, { passive: false }],
        ["contextmenu", claim],
      ]),
      keyboard && listen(keyboard, keyListeners),
    ];
    return () => {
      for (const off of unbind) off?.();
      releaseKeys();
    };
  }, [canvasRef, keyboardRef, desk, batcher]);

  return batcher;
}
