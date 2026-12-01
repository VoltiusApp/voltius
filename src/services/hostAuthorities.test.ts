import { expect, test } from "vitest";
import { displayPatterns, parseAuthorityPort } from "./hostAuthorities";

test("a blank port means 22 as in OpenSSH, a number in range is kept, anything else is refused", () => {
  expect(parseAuthorityPort("  ")).toBe(22);
  expect(parseAuthorityPort(" 2222 ")).toBe(2222);
  expect(parseAuthorityPort("65535")).toBe(65535);
  for (const bad of ["0", "65536", "22a", "-1", "2.5"]) expect(parseAuthorityPort(bad), bad).toBeNull();
});

test("host patterns read with a space after each comma", () => {
  expect(displayPatterns("*.prod.example.com,!bastion.prod.example.com")).toBe("*.prod.example.com, !bastion.prod.example.com");
  expect(displayPatterns("git.example.com")).toBe("git.example.com");
});
