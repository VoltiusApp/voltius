import { useEffect, type RefObject } from "react";
import type { DesktopInput, DesktopSession } from "@/services/remoteDesktop";
import { windowOf } from "@/stores/workspaceWindowScope";
import { haptic } from "@/lib/haptics";
import { WheelAccumulator, rfbButtons, type InputBatcher } from "./input";
import { HOLD_MS, IDENTITY, TouchGestures, clampView, panBy, viewBounds, zoomAt, type Gesture, type View } from "./touch";
import { claim, listen, remotePointer } from "./useDesktopInput";

const RIGHT = rfbButtons(2);

export function useDesktopTouch(
  canvasRef: RefObject<HTMLCanvasElement | null>,
  areaRef: RefObject<HTMLDivElement | null>,
  keyboardRef: RefObject<HTMLTextAreaElement | null>,
  desk: DesktopSession,
  batcher: InputBatcher,
  fit: boolean,
  remoteWidth: number,
  remoteHeight: number,
) {
  useEffect(() => {
    const canvas = canvasRef.current;
    const area = areaRef.current;
    if (!canvas || !area) return;
    const gestures = new TouchGestures();
    const wheel = new WheelAccumulator();
    let view: View = IDENTITY;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const bounds = () => viewBounds(area.clientWidth, area.clientHeight, remoteWidth, remoteHeight);
    const apply = (next: View) => {
      view = next;
      canvas.style.transformOrigin = "0 0";
      canvas.style.transform = view === IDENTITY ? "" : `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;
    };
    const at = (x: number, y: number, buttons: number) => remotePointer(canvas, x, y, buttons);
    const remote = (g: Gesture): DesktopInput[] => {
      if (g.t === "click") {
        const button = g.button === "right" ? RIGHT : 1;
        return [at(g.x, g.y, 0), at(g.x, g.y, button), at(g.x, g.y, 0)];
      }
      if (g.t === "drag") {
        if (g.phase === "start") return [at(g.x, g.y, 0), at(g.x, g.y, 1)];
        return [at(g.x, g.y, g.phase === "move" ? 1 : 0)];
      }
      if (g.t === "scroll") {
        const notches = wheel.add(g.dx, g.dy);
        return notches ? [at(g.x, g.y, 0), { t: "wheel", ...notches }] : [];
      }
      return [];
    };
    const run = (gs: Gesture[]) => {
      for (const g of gs) {
        if (g.t === "held") haptic("press");
        else if (g.t === "pan") {
          if (fit) apply(panBy(view, g.dx, g.dy, bounds()));
          else area.scrollBy(-g.dx, -g.dy);
        } else if (g.t === "zoom") {
          if (!fit) continue;
          const box = area.getBoundingClientRect();
          apply(zoomAt(view, g.factor, g.x - box.left, g.y - box.top, bounds()));
        } else if (!desk.state.viewOnly) {
          batcher.push(...remote(g));
        }
      }
    };
    const stopHold = () => clearTimeout(timer);
    const touch = (handle: (e: PointerEvent) => Gesture[]) => (e: PointerEvent) => {
      if (e.pointerType === "touch") run(handle(e));
    };

    const onDown = touch((e) => {
      claim(e);
      canvas.setPointerCapture(e.pointerId);
      if (canvas.ownerDocument.activeElement !== keyboardRef.current) canvas.focus({ preventScroll: true });
      stopHold();
      timer = setTimeout(() => run(gestures.hold()), HOLD_MS);
      return gestures.down(e.pointerId, e.clientX, e.clientY, e.timeStamp);
    });
    const onMove = touch((e) => gestures.move(e.pointerId, e.clientX, e.clientY));
    const onUp = touch((e) => {
      claim(e);
      stopHold();
      return gestures.up(e.pointerId, e.clientX, e.clientY, e.timeStamp);
    });
    const onCancel = touch(() => {
      stopHold();
      return gestures.cancel();
    });

    apply(IDENTITY);
    const observer = new (windowOf(area).ResizeObserver)(() => {
      if (view !== IDENTITY) apply(clampView(view, bounds()));
    });
    observer.observe(area);
    const unbind = listen(canvas, [
      ["pointerdown", onDown as EventListener],
      ["pointermove", onMove as EventListener],
      ["pointerup", onUp as EventListener],
      ["pointercancel", onCancel as EventListener],
    ]);
    return () => {
      unbind();
      observer.disconnect();
      stopHold();
      batcher.push(...gestures.cancel().flatMap(remote));
      batcher.flush();
      apply(IDENTITY);
    };
  }, [canvasRef, areaRef, keyboardRef, desk, batcher, fit, remoteWidth, remoteHeight]);
}
