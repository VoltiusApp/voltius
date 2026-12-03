import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "..");
const SCANNED = /\.(tsx?|css)$/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    return SCANNED.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

const collect = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[1]);

describe("theme tokens", () => {
  it("only reads --t-* tokens that something defines", () => {
    const files = sources(SRC).map((file) => ({ file, text: readFileSync(file, "utf8") }));
    const defined = new Set(files.flatMap(({ text }) => collect(text, /["'\s{;](--t-[a-z0-9-]*[a-z0-9])["']?\s*[:,]/g)));
    const missing = files.flatMap(({ file, text }) =>
      collect(text, /(?:var|\w)\((--t-[a-z0-9-]*[a-z0-9])[,)]/g)
        .filter((token) => !defined.has(token))
        .map((token) => `${path.relative(SRC, file)}: ${token}`));
    expect([...new Set(missing)]).toEqual([]);
  });
});
