import { Icon } from "@iconify/react";
import { INDICATOR_BG, INDICATOR_TRANSITION } from "./mobileTabs";

/** The pill + icon + session badge of one tab, shared by the bottom bar and the wide rail. */
export function MobileTabIcon({ icon, active, badge }: { icon: string; active: boolean; badge?: number }) {
  return (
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
        {badge ? (
          <span
            className="absolute -top-1.5 -right-2.5 min-w-4 h-4 px-1 rounded-full text-3xs font-semibold flex items-center justify-center"
            style={{ background: "var(--t-accent)", color: "var(--t-on-accent)" }}
          >
            {badge}
          </span>
        ) : null}
      </span>
    </span>
  );
}
