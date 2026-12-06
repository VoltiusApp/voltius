import { expect, test } from "vitest";
import type { TFunction } from "i18next";
import { findCounter } from "./findCounter";

const t = ((key: string, options?: object) => (options ? `${key}:${JSON.stringify(options)}` : key)) as unknown as TFunction;
const counter = (over: Partial<Parameters<typeof findCounter>[1]>) => findCounter(t, { query: "a", invalid: false, index: 0, count: 5, ...over });

test("says nothing without a query", () => {
  expect(counter({ query: "" })).toBe("");
});

test("says the regex is invalid before counting", () => {
  expect(counter({ invalid: true, count: 0 })).toBe("terminal.search.invalid");
});

test("says no results when nothing matches", () => {
  expect(counter({ count: 0 })).toBe("terminal.search.noResults");
});

test("gives the bare count when no match is current", () => {
  expect(counter({ index: -1 })).toBe("5");
});

test("gives the current match out of the count, counting from one", () => {
  expect(counter({ index: 1 })).toBe('terminal.search.resultCounter:{"index":2,"count":5}');
});
