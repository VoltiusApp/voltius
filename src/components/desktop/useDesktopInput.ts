import { useEffect, useMemo, type RefObject } from "react";
import type { DesktopInput, DesktopSession } from "@/services/remoteDesktop";
import { windowOf } from "@/stores/workspaceWindowScope";
import { InputBatcher, KeyTracker, LockSync, WheelAccumulator, rfbButtons, toRemotePoint } from "./input";

export function useDesktopInput(canvasRef: RefObject<HTMLCanvasElement | null>, desk: DesktopSession): InputBatcher {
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
    const keys = new KeyTracker();
    const wheel = new WheelAccumulator();
    const locks = new LockSync();
    const syncLocks = (e: MouseEvent | KeyboardEvent) => (desk.state.viewOnly ? [] : locks.take(e));
    const pointer = (e: MouseEvent) => {
      const { x, y } = toRemotePoint(e.clientX, e.clientY, canvas.getBoundingClientRect(), canvas.width, canvas.height);
      return { t: "pointer" as const, x, y, buttons: rfbButtons(e.buttons) };
    };
    const claim = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const releaseKeys = () => {
      batcher.push(...keys.releaseAll());
      batcher.flush();
    };

    const onKey = (track: (code: string, key: string) => DesktopInput[]) => (e: KeyboardEvent) => {
      claim(e);
      if (e.isComposing || e.key === "Process") return;
      batcher.push(...syncLocks(e), ...track(e.code, e.key));
    };
    const onPointerDown = (e: PointerEvent) => {
      canvas.focus({ preventScroll: true });
      canvas.setPointerCapture(e.pointerId);
      claim(e);
      batcher.push(...syncLocks(e), pointer(e));
    };
    const onPointerMove = (e: PointerEvent) => batcher.push(pointer(e));
    const onPointerUp = (e: PointerEvent) => {
      claim(e);
      batcher.push(pointer(e));
    };
    const onWheel = (e: WheelEvent) => {
      claim(e);
      const notches = wheel.add(e.deltaX, e.deltaY, e.deltaMode);
      if (notches) batcher.push(pointer(e), { t: "wheel", ...notches });
    };
    const onFocus = () => {
      locks.arm();
      void desk.syncClipboard();
    };

    const listeners: [string, EventListener, AddEventListenerOptions?][] = [
      ["keydown", onKey((code, key) => keys.down(code, key)) as EventListener],
      ["keyup", onKey((code, key) => keys.up(code, key)) as EventListener],
      ["pointerdown", onPointerDown as EventListener],
      ["pointermove", onPointerMove as EventListener],
      ["pointerup", onPointerUp as EventListener],
      ["wheel", onWheel as EventListener, { passive: false }],
      ["contextmenu", claim],
      ["focus", onFocus],
      ["blur", releaseKeys],
    ];
    for (const [type, fn, options] of listeners) canvas.addEventListener(type, fn, options);
    return () => {
      for (const [type, fn, options] of listeners) canvas.removeEventListener(type, fn, options);
      releaseKeys();
    };
  }, [canvasRef, desk, batcher]);

  return batcher;
}
