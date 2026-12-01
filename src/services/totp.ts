// Time-based one-time passwords (RFC 6238) for servers that ask for a
// verification code at SSH sign-in. Computed with Web Crypto: no dependency.

export interface TotpParams {
  secret: Uint8Array;
  algorithm: "SHA-1" | "SHA-256" | "SHA-512";
  digits: 6 | 7 | 8;
  period: number;
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 4648 Base32, forgiving about spaces, case and `=` padding. */
function base32Decode(input: string): Uint8Array | null {
  const clean = input.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();
  if (!clean || /[^A-Z2-7]/.test(clean)) return null;
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    value = (value << 5) | BASE32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

const ALGORITHMS: Record<string, TotpParams["algorithm"]> = { SHA1: "SHA-1", SHA256: "SHA-256", SHA512: "SHA-512" };

/** A Base32 secret or an `otpauth://totp/...` link; null for anything else. */
export function parseTotpSecret(input: string): TotpParams | null {
  const text = input.trim();
  if (!text) return null;
  if (!/^otpauth:/i.test(text)) {
    const secret = base32Decode(text);
    return secret && secret.length > 0 ? { secret, algorithm: "SHA-1", digits: 6, period: 30 } : null;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  // `otpauth://totp/...`: the type is the URL's host.
  if (url.host.toLowerCase() !== "totp") return null;
  const secret = base32Decode(url.searchParams.get("secret") ?? "");
  if (!secret || secret.length === 0) return null;
  const algorithm = ALGORITHMS[(url.searchParams.get("algorithm") ?? "SHA1").toUpperCase()];
  const digits = Number(url.searchParams.get("digits") ?? 6);
  const period = Number(url.searchParams.get("period") ?? 30);
  if (!algorithm || (digits !== 6 && digits !== 7 && digits !== 8)) return null;
  if (!Number.isInteger(period) || period < 1 || period > 3600) return null;
  return { secret, algorithm, digits, period };
}

/** The counter for `nowMs`: which period of `p.period` seconds since the epoch. */
export function totpWindow(p: TotpParams, nowMs: number): number {
  return Math.floor(nowMs / 1000 / p.period);
}

export async function totpCode(p: TotpParams, window: number): Promise<string> {
  const counter = new Uint8Array(8);
  new DataView(counter.buffer).setBigUint64(0, BigInt(window));
  const key = await crypto.subtle.importKey("raw", new Uint8Array(p.secret), { name: "HMAC", hash: p.algorithm }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, counter));
  // Dynamic truncation, RFC 4226 section 5.3.
  const offset = mac[mac.length - 1] & 0x0f;
  const binary =
    ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(binary % 10 ** p.digits).padStart(p.digits, "0");
}
