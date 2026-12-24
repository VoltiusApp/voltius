import { useEffect, useState } from "react";
import { nativeWindowOf } from "@/services/focusWorkspaceWindow";
import type { WindowScope } from "@/stores/workspaceWindowScope";
import { usePlatform } from "@/utils/platform";

/** macOS draws its own window buttons over the title bar, and hides them in fullscreen. */
export function useTitleBarChrome(scope?: WindowScope | null) {
  const mac = usePlatform() === "macos";
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    if (!mac) return;
    let alive = true;
    let unlisten: (() => void) | undefined;
    void nativeWindowOf(scope).then(async (w) => {
      if (!w || !alive) return;
      const read = () => void w.isFullscreen().then((on) => { if (alive) setFullscreen(on); }).catch(() => {});
      read();
      const off = await w.onResized(read);
      if (alive) unlisten = off;
      else off();
    }).catch(() => {});
    return () => { alive = false; unlisten?.(); };
  }, [mac, scope]);

  return {
    trafficLights: mac && !fullscreen,
    // The native lights ignore the UI scale, so on macOS the bar does too and stays centred on them.
    height: mac ? "h-[calc(62px/var(--t-ui-scale,1))]" : "h-[4.133rem]",
  };
}
