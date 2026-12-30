import { useEffect, useState } from "react";
import { useUIStore } from "@/stores/uiStore";
import { toLayoutPx } from "@/utils/layoutPx";
import { windowClass, type WindowClass } from "@/components/mobile/windowClassCore";

export type { WindowClass };

const layoutWidth = () => (typeof window === "undefined" ? 0 : toLayoutPx(window.innerWidth));

const classOf = (width: number): WindowClass =>
  typeof window === "undefined" ? "compact" : windowClass(width, Math.min(window.screen.width, window.screen.height));

/** The class of the window right now, for callers outside React. */
export const currentWindowClass = (): WindowClass => classOf(layoutWidth());

/** `wide`: not a phone, so the rail and centered dialogs stand in for the bottom bar and sheets. */
export function useWindowClass(): { windowClass: WindowClass; wide: boolean; width: number } {
  // UI scale is a transform on #root, so re-read the width when it changes too.
  const uiScale = useUIStore((s) => s.uiScale);
  const [width, setWidth] = useState(layoutWidth);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let frame: number | null = null;
    const read = () => {
      frame = null;
      setWidth(layoutWidth());
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(read);
    };
    read();
    window.addEventListener("resize", schedule);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
    };
  }, [uiScale]);

  const current = classOf(width);
  return { windowClass: current, wide: current !== "compact", width };
}
