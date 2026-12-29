import type { MobileScreen, MobileTab } from "@/stores/mobileNavCore";
import type { WindowClass } from "./windowClassCore";

/** Tabs whose list stays on the left while the detail (terminal) column sits on the right. */
export function isSplitTab(tab: MobileTab, windowClass: WindowClass): boolean {
  return windowClass === "expanded" && (tab === "hosts" || tab === "snippets");
}

const pageKeys = new WeakMap<MobileScreen, number>();
let nextPageKey = 1;

/** A React key per pushed page. Position and kind are not enough: a page that takes the place of one of the same
 *  kind while that one slides out would inherit its form state. */
export function pageKey(screen: MobileScreen): number {
  let key = pageKeys.get(screen);
  if (key === undefined) pageKeys.set(screen, (key = nextPageKey++));
  return key;
}

/** The page the detail column shows: the top of the push stack, or undefined. */
export function detailScreen(stack: readonly MobileScreen[]): MobileScreen | undefined {
  return stack[stack.length - 1];
}
