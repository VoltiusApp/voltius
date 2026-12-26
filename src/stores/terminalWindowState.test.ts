import { expect, test } from "vitest";
import { readWindowView } from "./terminalWindowState.ts";
import { PAGE_NAV_ITEMS } from "./navItems.ts";

test("a saved window view restores on every page and rejects anything else", () => {
  for (const nav of PAGE_NAV_ITEMS) {
    expect(readWindowView({ activeNav: nav, lastPageNav: nav })).toMatchObject({ activeNav: nav, lastPageNav: nav });
  }
  expect(readWindowView({ activeNav: "terminal", lastPageNav: "logs" })).toMatchObject({ activeNav: "terminal", lastPageNav: "logs" });
  expect(readWindowView({ activeNav: "settings", lastPageNav: "hosts" })).toBeUndefined();
  expect(readWindowView({ activeNav: "terminal", lastPageNav: "terminal" })).toBeUndefined();
});
