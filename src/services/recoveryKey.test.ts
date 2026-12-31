import { expect, test } from "vitest";
import { generateRecoveryKey, parseRecoveryKey } from "./recoveryKey";

test("a generated key has eight groups of four and is different every time", () => {
  const key = generateRecoveryKey();
  expect(key).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
  expect(generateRecoveryKey()).not.toBe(key);
  expect(parseRecoveryKey(key)).toBe(key);
});

test("a key typed by hand is read back to its exact form", () => {
  const key = "01AB-CDEF-GHJK-MNPQ-RSTV-WXYZ-2345-6789";
  expect(parseRecoveryKey(` ${key.toLowerCase().replace(/-/g, " ")}\n`)).toBe(key);
  expect(parseRecoveryKey(key.replace("01", "oL"))).toBe(key);
});

test("anything else is not a key", () => {
  for (const typed of ["", "correct horse battery staple", "01AB-CDEF", "U".repeat(32), "0".repeat(33)]) {
    expect(parseRecoveryKey(typed)).toBeNull();
  }
});
