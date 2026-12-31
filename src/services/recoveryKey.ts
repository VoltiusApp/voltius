import { TwoFactorRequiredError } from "@/services/twoFactorProof";

// Crockford's base32: no I, L, O or U, so a key copied by hand has one reading.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const LENGTH = 32;

const grouped = (chars: string): string => chars.match(/.{4}/g)!.join("-");

/** 160 random bits. It is the account's password, so this exact form is what every device must derive from. */
export function generateRecoveryKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(LENGTH));
  return grouped(Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join(""));
}

/** Runs `submit` with what was typed, then once more with the key it spells. */
export async function tryAsTyped<T>(typed: string, submit: (password: string) => Promise<T>): Promise<T> {
  try {
    return await submit(typed);
  } catch (e) {
    // Tried second: a chosen password can look like a badly typed key.
    const key = parseRecoveryKey(typed);
    if (e instanceof TwoFactorRequiredError || !key || key === typed) throw e;
    return submit(key);
  }
}

/** The key as generated, from what someone typed or pasted; null when it cannot be one. */
export function parseRecoveryKey(typed: string): string | null {
  const chars = typed.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return chars.length === LENGTH && [...chars].every((c) => ALPHABET.includes(c)) ? grouped(chars) : null;
}
