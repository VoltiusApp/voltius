import { useEffect, useState } from "react";
import { useUIStore } from "@/stores/uiStore";
import { toLayoutPx } from "@/utils/layoutPx";
import { windowClass, type WindowClass } from "@/components/mobile/windowClassCore";

export type { WindowClass };

export function useWindowClass(): { windowClass: WindowClass; width: number } {
  // UI scale is a transform on #root, so re-read the width when it changes too.
  const uiScale = useUIStore((s) => s.uiScale);
  const [width, setWidth] = useState(() =>
    typeof window === "undefined" ? 0 : toLayoutPx(window.innerWidth),
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    let frame: number | null = null;
    const read = () => {
      frame = null;
      setWidth(toLayoutPx(window.innerWidth));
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

  return { windowClass: windowClass(width), width };
}
