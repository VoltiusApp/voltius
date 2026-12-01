import { describe, expect, it } from "vitest";
import { parseTotpSecret, totpCode, totpWindow, type TotpParams } from "./totp";

const ascii = (s: string) => new TextEncoder().encode(s);

// RFC 6238, Appendix B: 8 digits, period 30.
const vectors: [TotpParams["algorithm"], string, [number, string][]][] = [
  ["SHA-1", "12345678901234567890", [[59, "94287082"], [1111111109, "07081804"], [2000000000, "69279037"]]],
  ["SHA-256", "12345678901234567890123456789012", [[59, "46119246"], [1111111109, "68084774"], [2000000000, "90698825"]]],
  [
    "SHA-512",
    "1234567890123456789012345678901234567890123456789012345678901234",
    [[59, "90693936"], [1111111109, "25091201"], [2000000000, "38618901"]],
  ],
];

describe("totpCode", () => {
  for (const [algorithm, secret, cases] of vectors) {
    for (const [seconds, expected] of cases) {
      it(`${algorithm} at ${seconds}s is ${expected}`, async () => {
        const p: TotpParams = { secret: ascii(secret), algorithm, digits: 8, period: 30 };
        expect(await totpCode(p, totpWindow(p, seconds * 1000))).toBe(expected);
      });
    }
  }

  it("pads six-digit codes with leading zeros", async () => {
    const p: TotpParams = { secret: ascii("12345678901234567890"), algorithm: "SHA-1", digits: 6, period: 30 };
    expect(await totpCode(p, totpWindow(p, 1111111109 * 1000))).toBe("081804");
  });
});

describe("parseTotpSecret", () => {
  it("accepts Base32 the way people copy it: spaces, lowercase, padding", () => {
    const loose = parseTotpSecret("jbsw y3dp ehpk 3pxp==");
    const strict = parseTotpSecret("JBSWY3DPEHPK3PXP");
    expect(loose).not.toBeNull();
    expect(loose).toEqual(strict);
    expect(strict).toMatchObject({ algorithm: "SHA-1", digits: 6, period: 30 });
    expect(Array.from(strict!.secret)).toEqual(Array.from(ascii("Hello!\xde\xad\xbe\xef").slice(0, 6)).concat([0xde, 0xad, 0xbe, 0xef]));
  });

  it("reads an otpauth link with its parameters", () => {
    const p = parseTotpSecret("otpauth://totp/Example:alice?secret=JBSWY3DPEHPK3PXP&issuer=Example&algorithm=SHA256&digits=8&period=60");
    expect(p).toMatchObject({ algorithm: "SHA-256", digits: 8, period: 60 });
  });

  it("refuses counter-based links, bad Base32 and empty input", () => {
    expect(parseTotpSecret("otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP&counter=1")).toBeNull();
    expect(parseTotpSecret("1!")).toBeNull();
    expect(parseTotpSecret("   ")).toBeNull();
    expect(parseTotpSecret("otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&digits=5")).toBeNull();
  });
});
