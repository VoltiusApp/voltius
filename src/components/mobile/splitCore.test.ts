import { describe, expect, it } from "vitest";
import type { MobileScreen, MobileTab } from "@/stores/mobileNavCore";
import { detailScreen, isSplitTab } from "./splitCore";

describe("isSplitTab", () => {
  it("splits hosts and snippets in the expanded window class", () => {
    expect(isSplitTab("hosts", "expanded")).toBe(true);
    expect(isSplitTab("snippets", "expanded")).toBe(true);
  });

  it("never splits the non-list tabs in expanded", () => {
    const tabs: MobileTab[] = ["terminal", "sftp", "more"];
    for (const tab of tabs) expect(isSplitTab(tab, "expanded")).toBe(false);
  });

  it("never splits in medium or compact", () => {
    expect(isSplitTab("hosts", "medium")).toBe(false);
    expect(isSplitTab("hosts", "compact")).toBe(false);
  });
});

describe("detailScreen", () => {
  const screens: MobileScreen[] = [{ kind: "account" }, { kind: "panel-sftp", connectionId: "c1" }];

  it("returns undefined for an empty stack", () => {
    expect(detailScreen([])).toBeUndefined();
  });

  it("returns the only screen for a single-entry stack", () => {
    expect(detailScreen([screens[0]])).toBe(screens[0]);
  });

  it("returns the top of the stack and leaves the array untouched", () => {
    const stack = [...screens];
    expect(detailScreen(stack)).toBe(screens[1]);
    expect(stack).toHaveLength(screens.length);
    expect(stack).toEqual(screens);
  });
});
