import { useTranslation } from "react-i18next";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { useMobileSessionCount } from "./useMobileSessions";
import { getTabs, selectTab } from "./mobileTabs";
import { MobileTabIcon } from "./MobileTabIcon";
import { useSlideAway } from "@/hooks/pageTransition";

/**
 * Material 3 navigation bar: 80 dp + the bottom safe area, labels always on, a pill
 * indicator behind the active icon. `visible` false slides it off the bottom edge
 * (pushed page, immersive terminal) instead of dropping it in one frame.
 */
export default function BottomTabBar({ visible = true }: { visible?: boolean }) {
  const { t } = useTranslation();
  const TABS = getTabs(t);
  const tab = useMobileNavStore((s) => s.tab);
  const setTab = useMobileNavStore((s) => s.setTab);
  const sessionCount = useMobileSessionCount();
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
      {TABS.map((t) => {
        const active = tab === t.id;
        return (
          <button
            key={t.id}
            data-mobile-tab={t.id}
            data-active={active || undefined}
            aria-current={active ? "page" : undefined}
            onClick={() => selectTab(t.id, active, setTab)}
            className="flex-1 min-w-0 flex flex-col items-center justify-center gap-1 relative"
            style={{ color: active ? "var(--t-text-bright)" : "var(--t-text-dim)" }}
          >
            {/* M3: the press ripple and state layer live in the pill, the whole item takes the tap. */}
            <MobileTabIcon icon={t.icon} active={active} badge={t.id === "terminal" ? sessionCount : undefined} />
            <span className={`text-[12px] leading-4 truncate max-w-full px-1 ${active ? "font-semibold" : "font-medium"}`}>{t.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
