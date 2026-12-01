import { expect, test } from "vitest";
import { parseAuthorityPort } from "./hostAuthorities";

test("a blank port means every port, a number in range is kept, anything else is refused", () => {
  expect(parseAuthorityPort("  ")).toBeUndefined();
  expect(parseAuthorityPort(" 2222 ")).toBe(2222);
  expect(parseAuthorityPort("65535")).toBe(65535);
  for (const bad of ["0", "65536", "22a", "-1", "2.5"]) expect(parseAuthorityPort(bad), bad).toBeNull();
});
