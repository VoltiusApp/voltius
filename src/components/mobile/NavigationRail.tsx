import { useTranslation } from "react-i18next";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { useMobileSessionCount } from "./useMobileSessions";
import { getTabs, selectTab } from "./mobileTabs";
import { MobileTabIcon } from "./MobileTabIcon";

/**
 * Wide (iPad) navigation: the bottom tab bar stood up as a Material 3 rail, always
 * visible — the terminal does not hide it the way it hides the bottom bar. Tab buttons
 * keep `data-mobile-tab` so the existing tests and e2e selectors work on both bars.
 */
export default function NavigationRail() {
  const { t } = useTranslation();
  const TABS = getTabs(t);
  const tab = useMobileNavStore((s) => s.tab);
  const setTab = useMobileNavStore((s) => s.setTab);
  const sessionCount = useMobileSessionCount();

  return (
    <nav
      data-mobile-rail
      className="shrink-0 flex flex-col py-3 gap-1"
      style={{
        width: 88,
        background: "var(--t-bg-chrome)",
        borderRight: "1px solid var(--t-border)",
      }}
    >
      {TABS.map((item) => {
        const active = tab === item.id;
        return (
          <button
            key={item.id}
            data-mobile-tab={item.id}
            data-active={active || undefined}
            aria-current={active ? "page" : undefined}
            onClick={() => selectTab(item.id, active, setTab)}
            className="w-full flex flex-col items-center gap-1 py-2"
            style={{ color: active ? "var(--t-text-bright)" : "var(--t-text-dim)" }}
          >
            <MobileTabIcon icon={item.icon} active={active} badge={item.id === "terminal" ? sessionCount : undefined} />
            <span className={`text-[12px] leading-4 truncate max-w-full px-1 ${active ? "font-semibold" : "font-medium"}`}>{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
