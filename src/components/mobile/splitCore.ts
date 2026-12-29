import type { MobileScreen, MobileTab } from "@/stores/mobileNavCore";
import type { WindowClass } from "./windowClassCore";

/** Tabs whose list stays on the left while the detail (terminal) column sits on the right. */
export function isSplitTab(tab: MobileTab, windowClass: WindowClass): boolean {
  return windowClass === "expanded" && (tab === "hosts" || tab === "snippets");
}

/** The page the detail column shows: the top of the push stack, or undefined. */
export function detailScreen(stack: readonly MobileScreen[]): MobileScreen | undefined {
  return stack[stack.length - 1];
}
