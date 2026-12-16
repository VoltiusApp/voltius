import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const css = readFileSync(path.join(import.meta.dirname, "../src/styles/globals.css"), "utf8");
const applier = readFileSync(path.join(import.meta.dirname, "../src/hooks/useApplyTheme.ts"), "utf8");

/** The whole `@theme { ... }` block, up to its matching closing brace (it also holds keyframes). */
function themeBlock(): string {
  const start = css.indexOf("@theme {");
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(start, i + 1);
  }
  throw new Error("unterminated @theme block");
}

const block = themeBlock();

test("the static @theme palette is made of aliases of the runtime theme tokens, with a first-paint fallback", () => {
  const colours = [...block.matchAll(/(--color-[a-z0-9-]+):\s*([^;]+);/g)];
  expect(colours.length).toBeGreaterThan(0);
  for (const [, name, value] of colours) {
    // A bare literal would stay on one palette whatever theme is active; a bare var() would paint nothing
    // before the first theme is applied.
    expect(value, `${name} must follow the theme and carry a fallback`).toMatch(/^var\(--t-[a-z0-9-]+, #[0-9a-f]{3,8}\)$/i);
  }
});

test("every token the palette aliases is set when a theme is applied", () => {
  const tokens = new Set([...block.matchAll(/var\((--t-[a-z0-9-]+)/g)].map((m) => m[1]));
  expect(tokens.size).toBeGreaterThan(0);
  for (const token of tokens) expect(applier, `${token} is not set by useApplyTheme`).toContain(`"${token}"`);
});

test("scrollbars and the selection colour read the theme directly", () => {
  expect(css).not.toMatch(/::selection\s*\{[^}]*var\(--color-/);
  expect(css).not.toMatch(/::-webkit-scrollbar[^{]*\{[^}]*var\(--color-border/);
});

test("the page paints a background before any theme has been applied", () => {
  // index.html styles <body> with utilities from this palette. Each colour utility on the body must resolve to a
  // colour without any --t-* token being set, i.e. its alias has a fallback.
  const html = readFileSync(path.join(import.meta.dirname, "../index.html"), "utf8");
  const bodyClasses = /<body[^>]*class="([^"]*)"/.exec(html)?.[1].split(/\s+/) ?? [];
  const palette = bodyClasses.filter((c) => /^(bg|text|border)-(surface-\d|accent|text-(primary|secondary|muted)|border|status-(online|error))$/.test(c));
  expect(palette.length, "body classes from the static palette").toBeGreaterThan(0);
  for (const cls of palette) {
    const token = "--color-" + cls.replace(/^(bg|text|border)-/, "");
    expect(block, `${cls} needs ${token} with a fallback`).toMatch(new RegExp(`${token}:\\s*var\\(--t-[a-z0-9-]+,\\s*#[0-9a-f]{3,8}\\)`, "i"));
  }
});
