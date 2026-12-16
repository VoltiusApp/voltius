import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
// @ts-expect-error plain .mjs script
import { isOlder, pluginsAheadOfApp } from "../scripts/check-plugin-min-app.mjs";

describe("check-plugin-min-app", () => {
  test("compares versions numerically", () => {
    expect(isOlder("0.95.0", "0.96.0")).toBe(true);
    expect(isOlder("0.96.0", "0.96.0")).toBe(false);
    expect(isOlder("0.100.0", "0.96.0")).toBe(false);
    expect(isOlder("0.95.1", "0.96.0")).toBe(true);
  });

  test("lists the plugins that need a newer app than the release", () => {
    const manifests = [{ id: "a", minAppVersion: "0.96.0" }, { id: "b", minAppVersion: "0.90.0" }, { id: "c" }];
    expect(pluginsAheadOfApp("0.95.1", manifests).map((m: { id: string }) => m.id)).toEqual(["a"]);
    expect(pluginsAheadOfApp("0.96.0", manifests)).toEqual([]);
  });
});

describe("small text sizes for plugin bundles", () => {
  test("globals.css keeps text-[9px], text-[10px] and text-[11px] generated", () => {
    const css = readFileSync(path.join(import.meta.dirname, "../src/styles/globals.css"), "utf8");
    const safelist = /@source inline\("([^"]*)"\)/.exec(css)?.[1].split(/\s+/) ?? [];
    for (const cls of ["text-[9px]", "text-[10px]", "text-[11px]"]) expect(safelist).toContain(cls);
  });
});
