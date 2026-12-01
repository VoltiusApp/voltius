// How a host's or identity's TOTP secret sits in the secret store: the secret as
// the user entered it (Base32 or an otpauth link) and whether Voltius may fill
// codes from it. Kept together so the choice travels with the secret.

export interface StoredTotp {
  secret: string;
  autofill: boolean;
}

export function encodeStoredTotp(t: StoredTotp): string {
  return JSON.stringify({ v: 1, secret: t.secret, autofill: t.autofill });
}

export function decodeStoredTotp(value: string | null | undefined): StoredTotp | null {
  if (!value) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const { v, secret, autofill } = raw as { v?: unknown; secret?: unknown; autofill?: unknown };
  if (v !== 1 || typeof secret !== "string" || !secret.trim()) return null;
  return { secret, autofill: autofill === true };
}
