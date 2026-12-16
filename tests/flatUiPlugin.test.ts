import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { manifest, register } from "../src/plugins/flat-ui/index";

const css = readFileSync(path.join(import.meta.dirname, "../src/plugins/flat-ui/voltius.css"), "utf8");
const globals = readFileSync(path.join(import.meta.dirname, "../src/styles/globals.css"), "utf8");

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (/\.(tsx|ts)$/.test(name) && !/\.test\./.test(name)) out.push(readFileSync(full, "utf8"));
  }
  return out;
}

describe("Flat UI plugin", () => {
  test("is a stylesheet-only plugin that is off until the user turns it on", () => {
    expect(manifest.id).toBe("plugin-flat-ui");
    expect(manifest.permissions).toEqual([]);
    expect(manifest.defaultEnabled).toBe(false);
    expect(() => register({} as never)).not.toThrow();
  });

  test("only overrides tokens the app defines, or Tailwind's own weight token", () => {
    const tailwind = new Set(["--font-weight-bold"]);
    const tokens = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
    expect(tokens.size).toBeGreaterThan(0);
    for (const token of tokens) {
      if (tailwind.has(token)) continue;
      expect(globals, `${token} is not defined in globals.css`).toContain(`${token}:`);
    }
  });

  test("only targets classes that exist", () => {
    const everything = globals + sources(path.join(import.meta.dirname, "../src")).join("\n");
    const classes = new Set([...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/\.([a-z][a-z0-9-]*)/g)].map((m) => m[1]));
    for (const cls of classes) {
      // Whole class names only: `surface-glass` must not be satisfied by `surface-glass-modal`.
      const whole = new RegExp(`(?<![a-z0-9-])${cls}(?![a-z0-9-])`);
      expect(everything, `.${cls} is not used by the app`).toMatch(whole);
    }
  });

  test("never puts `none` in a shadow token (they are used inside shadow lists)", () => {
    expect(css).not.toMatch(/--t-(elev|card-shadow|chrome-shadow)[a-z0-9-]*:\s*none/);
  });
});
