// How a host's or identity's TOTP secret sits in the secret store: the secret as
// the user entered it (Base32 or an otpauth link) and whether Voltius may fill
// codes from it. Kept together so the choice travels with the secret.

import { parseTotpSecret } from "./totp";

const isUsableTotpSecret = (secret: string): boolean => parseTotpSecret(secret) !== null;

/** `totp` when Voltius can compute codes from it (Base32 or an otpauth://totp link), else null. */
export const usableTotp = (totp: string | null | undefined): string | null => (totp && isUsableTotpSecret(totp) ? totp : null);

export interface StoredTotp {
  secret: string;
  autofill: boolean;
}

export function encodeStoredTotp(t: StoredTotp): string {
  return JSON.stringify({ v: 1, secret: t.secret, autofill: t.autofill });
}

/** What a form's TOTP field saves: null leaves the stored value alone, "" removes it. */
export function editedTotp(dirty: boolean, teamVault: boolean, secret: string, autofill: boolean): string | null {
  if (!dirty || teamVault) return null;
  const trimmed = secret.trim();
  if (!trimmed) return "";
  return isUsableTotpSecret(trimmed) ? encodeStoredTotp({ secret: trimmed, autofill }) : null;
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
