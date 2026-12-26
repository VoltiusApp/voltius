import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const css = readFileSync(path.join(import.meta.dirname, "../src/styles/globals.css"), "utf8");

test("the global reduced-motion rule leaves animations to the blocks that already handle them", () => {
  // Spinners and progress indicators must keep running, and the blocks that swap a moving animation for a calm
  // one must not be overridden. A global rule here therefore covers transitions and scrolling only.
  const blocks = css.split("@media (prefers-reduced-motion: reduce)").slice(1);
  const global = blocks.find((b) => /^\s*\{\s*(\/\*[\s\S]*?\*\/\s*)?\*\s*,/.test(b));
  expect(global, "global reduced-motion rule").toBeTruthy();
  const rule = global!.slice(0, global!.indexOf("\n}\n"));
  expect(rule).toContain("transition-duration");
  expect(rule).not.toMatch(/animation-(duration|iteration-count)/);
});
