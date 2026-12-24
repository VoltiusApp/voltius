import { expect, test } from "vitest";
import { normalizePortList, parsePortList } from "./detectedPorts";

test("reads ports and ranges, however they are spaced", () => {
  expect(parsePortList("3000, 5173 ,8000 - 8999")).toEqual([[3000, 3000], [5173, 5173], [8000, 8999]]);
  expect(parsePortList("")).toEqual([]);
});

test.each(["0", "65536", "80a", "9000-8000", "8000-", "-80", "1-2-3"])("refuses %s", (text) => {
  expect(parsePortList(`3000, ${text}`)).toBeNull();
});

test("saves one spelling of a list", () => {
  expect(normalizePortList("3000,8000 -8999, 22-22,")).toBe("3000, 8000-8999, 22");
  expect(normalizePortList("nope")).toBeNull();
  expect(normalizePortList(3000)).toBeNull();
});
