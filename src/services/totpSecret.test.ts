import { expect, test } from "vitest";
import { decodeStoredTotp, editedTotp, encodeStoredTotp } from "./totpSecret";

test("a stored TOTP secret keeps its autofill choice", () => {
  const value = encodeStoredTotp({ secret: "JBSWY3DPEHPK3PXP", autofill: true });
  expect(decodeStoredTotp(value)).toEqual({ secret: "JBSWY3DPEHPK3PXP", autofill: true });
});

test("autofill is off unless the stored value says otherwise", () => {
  expect(decodeStoredTotp('{"v":1,"secret":"JBSWY3DPEHPK3PXP"}')).toEqual({ secret: "JBSWY3DPEHPK3PXP", autofill: false });
  expect(decodeStoredTotp('{"v":1,"secret":"JBSWY3DPEHPK3PXP","autofill":"yes"}')?.autofill).toBe(false);
});

test("nothing usable decodes to null", () => {
  for (const value of [null, "", "not json", "{}", '{"v":1,"secret":""}', '{"v":2,"secret":"JBSWY3DPEHPK3PXP"}']) {
    expect(decodeStoredTotp(value), String(value)).toBeNull();
  }
});

test("a form saves nothing unless the field changed, and nothing for a team vault", () => {
  expect(editedTotp(false, false, "JBSWY3DPEHPK3PXP", true)).toBeNull();
  expect(editedTotp(true, true, "JBSWY3DPEHPK3PXP", true)).toBeNull();
});

test("a form removes a cleared secret and keeps an unusable one out", () => {
  expect(editedTotp(true, false, "  ", false)).toBe("");
  expect(editedTotp(true, false, "1!", false)).toBeNull();
  expect(decodeStoredTotp(editedTotp(true, false, " JBSWY3DPEHPK3PXP ", true))).toEqual({ secret: "JBSWY3DPEHPK3PXP", autofill: true });
});
