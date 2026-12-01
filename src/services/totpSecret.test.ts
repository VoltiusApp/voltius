import { expect, test } from "vitest";
import { decodeStoredTotp, encodeStoredTotp } from "./totpSecret";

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
