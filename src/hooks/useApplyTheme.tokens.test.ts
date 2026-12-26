import { test, expect } from "vitest";

import { readSource } from "../test/readSource";

const sources = Object.fromEntries(
  Object.keys(import.meta.glob(["/src/**/*.{ts,tsx,css}", "!/src/**/*.test.{ts,tsx}"])).map((file) => [
    file,
    readSource(file),
  ]),
);

const tokens = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[1]);

test("every --t-* token the UI reads is one something defines", () => {
  const texts = Object.values(sources);
  const defined = new Set(texts.flatMap((text) => tokens(text, /["'\s{;](--t-[a-z0-9-]*[a-z0-9])["']?\s*[:,]/g)));
  expect(defined.has("--t-status-error")).toBe(true);
  const undefinedUses = Object.entries(sources).flatMap(([file, text]) =>
    tokens(text, /(?:var|\w)\((--t-[a-z0-9-]*[a-z0-9])[,)]/g)
      .filter((token) => !defined.has(token))
      .map((token) => `${file}: ${token}`),
  );
  expect([...new Set(undefinedUses)]).toEqual([]);
});
