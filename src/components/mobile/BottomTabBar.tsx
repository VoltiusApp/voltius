import { MobileTabButtons } from "./MobileTabButtons";
import { useSlideAway } from "@/hooks/pageTransition";

/**
 * Material 3 navigation bar: 80 dp + the bottom safe area, labels always on, a pill
 * indicator behind the active icon. `visible` false slides it off the bottom edge
 * (pushed page, immersive terminal) instead of dropping it in one frame.
 */
export default function BottomTabBar({ visible = true }: { visible?: boolean }) {
  const { phase, ref } = useSlideAway<HTMLElement>(visible);
  if (phase === "hidden") return null;
  // While it slides it floats over the shell's bottom edge (above pushed pages, under
  // sheets), so the content resizes once instead of following the bar every frame.
  const sliding = phase === "hiding" || phase === "showing";

  return (
    <nav
      ref={ref}
      data-mobile-tab-bar={phase}
      className="shrink-0 flex"
      style={{
        background: "var(--t-bg-chrome)",
        height: "calc(80px + var(--vt-safe-bottom))",
        paddingBottom: "var(--vt-safe-bottom)",
        ...(sliding && { position: "absolute", left: "var(--vt-safe-left)", right: "var(--vt-safe-right)", bottom: 0, zIndex: 35 }),
        ...(phase === "hiding" && { pointerEvents: "none" }),
      }}
    >
      <MobileTabButtons className="flex-1 min-w-0 justify-center relative" />
    </nav>
  );
}
