import { currentWindowClass } from "@/hooks/useWindowClass";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { isSplitTab } from "./splitCore";

/**
 * Bring the terminal forward for an action that opened a shell. The split shows it beside
 * the hosts/snippets list, so there the tab stays and only the pages over it close.
 */
export function revealTerminal(): void {
  const { tab, setTab } = useMobileNavStore.getState();
  setTab(isSplitTab(tab, currentWindowClass()) ? tab : "terminal");
}
