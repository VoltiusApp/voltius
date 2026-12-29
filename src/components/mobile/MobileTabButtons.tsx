import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { useMobileSessionCount } from "./useMobileSessions";
import { getTabs, INDICATOR_BG, INDICATOR_TRANSITION, selectTab } from "./mobileTabs";

/** The shell's tab buttons, shared by the bottom bar (compact) and the rail (wide), which only lay them out. */
export function MobileTabButtons({ className }: { className: string }) {
  const { t } = useTranslation();
  const tab = useMobileNavStore((s) => s.tab);
  const setTab = useMobileNavStore((s) => s.setTab);
  const sessionCount = useMobileSessionCount();

  return getTabs(t).map(({ id, icon, label }) => {
    const active = tab === id;
    return (
      <button
        key={id}
        data-mobile-tab={id}
        data-active={active || undefined}
        aria-current={active ? "page" : undefined}
        onClick={() => selectTab(id, active, setTab)}
        className={`flex flex-col items-center gap-1 ${className}`}
        style={{ color: active ? "var(--t-text-bright)" : "var(--t-text-dim)" }}
      >
        {/* M3: the press ripple and state layer live in the pill, the whole item takes the tap. */}
        <span className="relative w-16 h-8 rounded-full flex items-center justify-center" data-ripple-target>
          <span
            aria-hidden
            className="absolute inset-0 rounded-full"
            data-mobile-tab-indicator
            style={{
              background: INDICATOR_BG,
              transform: active ? "none" : "scaleX(0)",
              opacity: active ? 1 : 0,
              transition: INDICATOR_TRANSITION,
            }}
          />
          <span className="relative" style={{ color: active ? "var(--t-accent)" : undefined }}>
            <Icon icon={icon} width={24} />
            {id === "terminal" && sessionCount > 0 && (
              <span
                className="absolute -top-1.5 -right-2.5 min-w-4 h-4 px-1 rounded-full text-3xs font-semibold flex items-center justify-center"
                style={{ background: "var(--t-accent)", color: "var(--t-on-accent)" }}
              >
                {sessionCount}
              </span>
            )}
          </span>
        </span>
        <span className={`text-[12px] leading-4 truncate max-w-full px-1 ${active ? "font-semibold" : "font-medium"}`}>{label}</span>
      </button>
    );
  });
}
