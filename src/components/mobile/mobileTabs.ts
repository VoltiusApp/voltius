import type { TFunction } from "i18next";
import { transition } from "@/lib/motion";
import { haptic } from "@/lib/haptics";
import { SFTP_TAB_ICON } from "@/lib/conceptIcons";
import type { MobileTab } from "@/stores/mobileNavCore";

export interface MobileTabItem {
  id: MobileTab;
  label: string;
  icon: string;
}

/** The shell's tabs, shared by the bottom bar (compact) and the navigation rail (wide). */
export function getTabs(t: TFunction): MobileTabItem[] {
  return [
    { id: "hosts",    label: t("common.entity.hosts"),  icon: "lucide:server" },
    { id: "terminal", label: t("mobile.tabBar.terminal"), icon: "lucide:square-terminal" },
    { id: "snippets", label: t("common.entity.snippets"), icon: "lucide:braces" },
    { id: "sftp",     label: t("mobile.tabBar.sftp"),    icon: SFTP_TAB_ICON },
    { id: "more",     label: t("mobile.tabBar.more"),    icon: "lucide:layout-grid" },
  ];
}

/** M3 active indicator: tinted from the theme accent, grows from the centre. */
export const INDICATOR_BG = "color-mix(in srgb, var(--t-accent) 24%, transparent)";
export const INDICATOR_TRANSITION = [transition("transform", "medium1", "emphasized"), transition("opacity", "short3", "standard")].join(", ");

/** A tab tap, shared by the bottom bar and the rail: tick haptic, then switch. */
export function selectTab(id: MobileTab, active: boolean, setTab: (tab: MobileTab) => void) {
  if (!active) haptic("tick");
  setTab(id);
}
