import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";

export type TabStripOrientation = "horizontal" | "vertical";

const FADE_PX = 24;
const EDGE_PX = 48;
const MAX_AUTO_SCROLL_PX = 14;
const LINE_PX = 16;

type Overflow = { start: boolean; end: boolean };

export function wheelToHorizontal(e: Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode">, pageWidth: number): number {
  const delta = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : 0;
  if (e.deltaMode === 1) return delta * LINE_PX;
  if (e.deltaMode === 2) return delta * pageWidth;
  return delta;
}

export function wheelToVertical(e: Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode">, pageHeight: number): number {
  const delta = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : 0;
  if (e.deltaMode === 1) return delta * LINE_PX;
  if (e.deltaMode === 2) return delta * pageHeight;
  return delta;
}

export function fadeMask({ start, end }: Overflow, orientation: TabStripOrientation = "horizontal"): CSSProperties | undefined {
  if (!start && !end) return undefined;
  if (orientation === "vertical") {
    const mask = `linear-gradient(to bottom, ${start ? "transparent" : "black"} 0, black ${FADE_PX}px, black calc(100% - ${FADE_PX}px), ${end ? "transparent" : "black"} 100%)`;
    return { maskImage: mask, WebkitMaskImage: mask };
  }
  const mask = `linear-gradient(to right, ${start ? "transparent" : "black"} 0, black ${FADE_PX}px, black calc(100% - ${FADE_PX}px), ${end ? "transparent" : "black"} 100%)`;
  return { maskImage: mask, WebkitMaskImage: mask };
}

export function useTabStripScroll(activeKey: string | null, orientation: TabStripOrientation = "horizontal") {
  const ref = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState<Overflow>({ start: false, end: false });
  const autoScrollSpeed = useRef(0);
  const autoScrollFrame = useRef<number | null>(null);
  const vertical = orientation === "vertical";

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const scroll = vertical ? el.scrollTop : el.scrollLeft;
    const client = vertical ? el.clientHeight : el.clientWidth;
    const total = vertical ? el.scrollHeight : el.scrollWidth;
    const start = scroll > 1;
    const end = scroll + client < total - 1;
    setOverflow((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, [vertical]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return;
      const fits = vertical ? el.scrollHeight <= el.clientHeight : el.scrollWidth <= el.clientWidth;
      if (fits) return;
      const delta = vertical ? wheelToVertical(e, el.clientHeight) : wheelToHorizontal(e, el.clientWidth);
      if (delta === 0) return;
      e.preventDefault();
      if (vertical) el.scrollTop += delta;
      else el.scrollLeft += delta;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("scroll", measure, { passive: true });
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    resize?.observe(el);
    const mutation = new MutationObserver(measure);
    mutation.observe(el, { childList: true, subtree: true });
    measure();
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("scroll", measure);
      resize?.disconnect();
      mutation.disconnect();
    };
  }, [measure, vertical]);

  useEffect(() => {
    const el = ref.current;
    const tab = el?.querySelector<HTMLElement>('[data-strip-active="true"]');
    if (!el || !tab) return;
    const strip = el.getBoundingClientRect();
    const box = tab.getBoundingClientRect();
    if (vertical) {
      if (box.top < strip.top + FADE_PX) el.scrollTop -= strip.top + FADE_PX - box.top;
      else if (box.bottom > strip.bottom - FADE_PX) el.scrollTop += box.bottom - (strip.bottom - FADE_PX);
      return;
    }
    if (box.left < strip.left + FADE_PX) el.scrollLeft -= strip.left + FADE_PX - box.left;
    else if (box.right > strip.right - FADE_PX) el.scrollLeft += box.right - (strip.right - FADE_PX);
  }, [activeKey, vertical]);

  const stopAutoScroll = useCallback(() => {
    autoScrollSpeed.current = 0;
    if (autoScrollFrame.current !== null) cancelAnimationFrame(autoScrollFrame.current);
    autoScrollFrame.current = null;
  }, []);

  const autoScrollNear = useCallback((coord: number) => {
    const el = ref.current;
    if (!el) return;
    const { start, end } = vertical
      ? { start: el.getBoundingClientRect().top, end: el.getBoundingClientRect().bottom }
      : { start: el.getBoundingClientRect().left, end: el.getBoundingClientRect().right };
    const intoStart = EDGE_PX - (coord - start);
    const intoEnd = EDGE_PX - (end - coord);
    const depth = intoStart > 0 ? -intoStart : intoEnd > 0 ? intoEnd : 0;
    autoScrollSpeed.current = Math.round((Math.max(-EDGE_PX, Math.min(EDGE_PX, depth)) / EDGE_PX) * MAX_AUTO_SCROLL_PX);
    if (autoScrollSpeed.current === 0) return stopAutoScroll();
    if (autoScrollFrame.current !== null) return;
    const step = () => {
      if (!ref.current || autoScrollSpeed.current === 0) return stopAutoScroll();
      if (vertical) ref.current.scrollTop += autoScrollSpeed.current;
      else ref.current.scrollLeft += autoScrollSpeed.current;
      autoScrollFrame.current = requestAnimationFrame(step);
    };
    autoScrollFrame.current = requestAnimationFrame(step);
  }, [stopAutoScroll, vertical]);

  useEffect(() => stopAutoScroll, [stopAutoScroll]);

  return { ref, overflow, autoScrollNear, stopAutoScroll };
}
