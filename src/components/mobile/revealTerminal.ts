import { toLayoutPx } from "@/utils/layoutPx";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { isSplitTab } from "./splitCore";
import { windowClass } from "./windowClassCore";

/**
 * Bring the terminal tab forward for an action that opened a shell. On an expanded
 * screen the split already shows the terminal beside the hosts/snippets list, so
 * switching tabs there would throw the list away.
 */
export function revealTerminal(): void {
  const nav = useMobileNavStore.getState();
  if (isSplitTab(nav.tab, windowClass(toLayoutPx(window.innerWidth)))) return;
  nav.setTab("terminal");
}
