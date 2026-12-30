import { expect, test } from "vitest";
import { installBlock } from "./installBlock";

test("a desktop-only plugin is blocked on a phone and allowed on desktop", () => {
  expect(installBlock({ desktopOnly: true }, "1.0.0", true)).toEqual({ key: "settings.appearance.marketplace.desktopOnly" });
  expect(installBlock({ desktopOnly: true }, "1.0.0", false)).toBeNull();
  expect(installBlock({}, "1.0.0", true)).toBeNull();
});

test("a plugin that needs a newer app is blocked with the version it needs", () => {
  expect(installBlock({ minAppVersion: "2.0.0" }, "1.0.0", false)).toEqual({
    key: "settings.plugins.browse.requiresVersion",
    params: { version: "2.0.0" },
  });
  expect(installBlock({ minAppVersion: "2.0.0" }, "2.0.0", false)).toBeNull();
  expect(installBlock({ minAppVersion: "2.0.0" }, null, false)).toBeNull();
});

test("on a phone, needing a desktop is the reason shown, since updating the app would not help", () => {
  expect(installBlock({ desktopOnly: true, minAppVersion: "2.0.0" }, "1.0.0", true)?.key)
    .toBe("settings.appearance.marketplace.desktopOnly");
});
