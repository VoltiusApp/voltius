import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const css = readFileSync(path.join(import.meta.dirname, "../src/styles/globals.css"), "utf8");
const applier = readFileSync(path.join(import.meta.dirname, "../src/hooks/useApplyTheme.ts"), "utf8");

const themeBlock = css.slice(css.indexOf("@theme {"), css.indexOf("--font-weight-medium-bold"));

test("the static @theme palette is made of aliases of the runtime theme tokens", () => {
  const colours = [...themeBlock.matchAll(/(--color-[a-z0-9-]+):\s*([^;]+);/g)];
  expect(colours.length).toBeGreaterThan(0);
  for (const [, name, value] of colours) {
    // A literal here would stay on one palette whatever theme is active.
    expect(value, `${name} must follow the theme`).toMatch(/^var\(--t-[a-z0-9-]+\)$/);
  }
});

test("every token the palette aliases is set when a theme is applied", () => {
  const tokens = new Set([...themeBlock.matchAll(/var\((--t-[a-z0-9-]+)\)/g)].map((m) => m[1]));
  for (const token of tokens) expect(applier, `${token} is not set by useApplyTheme`).toContain(`"${token}"`);
});

test("scrollbars and the selection colour read the theme directly", () => {
  expect(css).not.toMatch(/::selection\s*\{[^}]*var\(--color-/);
  expect(css).not.toMatch(/::-webkit-scrollbar[^{]*\{[^}]*var\(--color-border/);
});
